/**
 * The ratchet of the shape of the traces: each measure of each service can only get better. Each run of a check reads
 * the shape of a window and keeps its readings (`traceShapeReadings`). The ratchet of rigor-statistics reads the
 * record of the runs. The level of each measure moves only in the direction of its gain. A reading that is worse than
 * the level beyond the noise and the margin of the measure is a loss.
 *
 * A service that stops its traces has no readings in the newer runs, so its ratchet sees no worse value. Thus the
 * ratchet also reads the silence of each series: the count of the runs after its newest reading. A series is quiet
 * when it has a level and its silence is longer than each gap of the record. A quiet series is a loss.
 *
 * A service that its owner stops on purpose has a retire record. The ratchet skips each series of that service with no
 * reading after the retire time. A newer reading brings the series back.
 */
import { type Ratchet, type RatchetOptions, ratchet } from "@mark1russell7/rigor-statistics";
import { type ShapeDirection, TRACE_SHAPE_MEASURES, type TraceShapeMeasure, type TraceShapeReading } from "./shape.ts";

/** One run of a check of the shape: the end of its window and its readings */
export interface TraceShapeRun {
  /** The end of the window of the run, as an ISO 8601 time */
  readonly at: string;
  readonly readings: readonly TraceShapeReading[];
}

/** The ratchet of one measure of one service over a record of runs */
export interface TraceShapeVerdict {
  readonly service: string;
  /** The `id` of a measure of `TRACE_SHAPE_MEASURES` */
  readonly measure: string;
  readonly unit: string;
  readonly better: ShapeDirection;
  /** The `at` of the newest run with a reading of this measure of this service */
  readonly at: string;
  /** The count of the runs after `at`: the newer runs of the record with no reading of this measure of this service */
  readonly silentRuns: number;
  /** The most runs in a row with no reading of this measure of this service, between two of its readings */
  readonly longestGap: number;
  /**
   * True when the service stopped its traces: the ratchet has a level, and `silentRuns` is more than `longestGap`. A
   * quiet verdict fails the gate, also when the state of its ratchet is not "loss".
   */
  readonly quiet: boolean;
  /** The level, the band, the limit and the state of the readings. The state "loss" fails the gate. */
  readonly ratchet: Ratchet;
}

/** A service that its owner stopped on purpose, and the time of that stop */
export interface TraceShapeRetirement {
  readonly service: string;
  /** The time of the retire, in milliseconds since the epoch */
  readonly atMs: number;
}

/** The options of the ratchet. The direction of the gain and the margin come from each measure. */
export type TraceShapeRatchetOptions = Pick<RatchetOptions, "window" | "recent" | "k"> & {
  /** The retire records. The default is none. */
  readonly retired?: readonly TraceShapeRetirement[] | undefined;
};

/** The readings of one measure of one service, from the oldest run */
interface Series {
  readonly values: number[];
  at: string;
  /** `at` in milliseconds since the epoch */
  ms: number;
  /** The place of the run of the newest reading in the list of the times of the runs */
  slot: number;
  /** The most runs in a row with no reading, between two readings */
  longestGap: number;
}

/**
 * This function gives the ratchet of each measure of each service in a record of runs. The order is the names of the
 * services, and then the order of `measures`. It reads the runs in the order of their times. A service that has no reading in a
 * run has no value for that run. That run counts in the silence of the service: `silentRuns`, `longestGap` and `quiet`.
 * Each run counts, also a run with no readings. Two runs with the same time count as one run.
 *
 * A series whose newest reading is at or before a retire time of its service has no verdict. A reading after the retire
 * time brings it back. The gap over a retire is not a gap of the record, so the next silence of the series still counts.
 *
 * A reading of a measure that is not in `measures` has no ratchet. The function refuses a run with a time that does not
 * parse, and a run with two readings of one measure of one service.
 */
export const traceShapeRatchet = (
  runs: readonly TraceShapeRun[],
  measures: readonly TraceShapeMeasure[] = TRACE_SHAPE_MEASURES,
  options: TraceShapeRatchetOptions = {},
): TraceShapeVerdict[] => {
  const timed = runs.map((run, index) => {
    const ms = Date.parse(run.at);
    if (Number.isNaN(ms)) throw new RangeError(`traceShapeRatchet: run ${index} has the time "${run.at}", which does not parse.`);
    return { run, ms };
  });
  timed.sort((a, b) => a.ms - b.ms);
  const { retired = [], ...tuning } = options;
  const retireTimes = new Map<string, number[]>();
  for (const { service, atMs } of retired) {
    if (!Number.isFinite(atMs)) throw new RangeError(`traceShapeRatchet: the retire time of ${service} is ${atMs}, which is not a time.`);
    retireTimes.set(service, [...(retireTimes.get(service) ?? []), atMs]);
  }
  /** True when `service` has a retire time from `fromMs` to before `toMs` */
  const retiredBetween = (service: string, fromMs: number, toMs: number): boolean => retireTimes.get(service)?.some((at) => at >= fromMs && at < toMs) ?? false;
  const known = new Map(measures.map((measure) => [measure.id, measure]));
  const series = new Map<string, Map<string, Series>>();
  // The place of each run in the list of the times of the runs, from 0
  let slot = -1;
  let lastMs: number | undefined;
  for (const { run, ms } of timed) {
    if (ms !== lastMs) slot++;
    lastMs = ms;
    const seen = new Set<string>();
    for (const reading of run.readings) {
      if (!known.has(reading.measure)) continue;
      const key = JSON.stringify([reading.service, reading.measure]);
      if (seen.has(key)) throw new RangeError(`traceShapeRatchet: the run at ${run.at} has two readings of ${reading.measure} for ${reading.service}.`);
      seen.add(key);
      const byMeasure = series.get(reading.service) ?? new Map<string, Series>();
      series.set(reading.service, byMeasure);
      const one = byMeasure.get(reading.measure) ?? { values: [], at: run.at, ms, slot, longestGap: 0 };
      byMeasure.set(reading.measure, one);
      if (!retiredBetween(reading.service, one.ms, ms)) one.longestGap = Math.max(one.longestGap, slot - one.slot - 1);
      one.values.push(reading.value);
      one.at = run.at;
      one.ms = ms;
      one.slot = slot;
    }
  }
  const services = [...series.keys()].sort();
  return services.flatMap((service) =>
    measures.flatMap((measure) => {
      const one = series.get(service)!.get(measure.id);
      if (one === undefined || retiredBetween(service, one.ms, Number.POSITIVE_INFINITY)) return [];
      const verdict = ratchet(one.values, { ...tuning, better: measure.better, margin: measure.margin });
      const silentRuns = slot - one.slot;
      const quiet = verdict.state !== "too-few" && silentRuns > one.longestGap;
      return [
        { service, measure: measure.id, unit: measure.unit, better: measure.better, at: one.at, silentRuns, longestGap: one.longestGap, quiet, ratchet: verdict },
      ];
    }),
  );
};

/**
 * This function gives the verdicts that fail the gate: the state "loss", and each quiet verdict. The gate fails when the
 * list is not empty.
 */
export const traceShapeLosses = (verdicts: readonly TraceShapeVerdict[]): TraceShapeVerdict[] =>
  verdicts.filter((verdict) => verdict.ratchet.state === "loss" || verdict.quiet);
