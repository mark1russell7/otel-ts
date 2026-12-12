/**
 * The ratchet of the shape of the traces: each measure of each service can only get better. Each run of a check reads
 * the shape of a window and keeps its readings (`traceShapeReadings`). The ratchet of rigor-statistics reads the
 * record of the runs. The level of each measure moves only in the direction of its gain. A reading that is worse than
 * the level beyond the noise and the margin of the measure is a loss.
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
  /** The level, the band, the limit and the state of the readings. The state "loss" fails the gate. */
  readonly ratchet: Ratchet;
}

/** The options of the ratchet. The direction of the gain and the margin come from each measure. */
export type TraceShapeRatchetOptions = Pick<RatchetOptions, "window" | "recent" | "k">;

/** The readings of one measure of one service, from the oldest run */
interface Series {
  readonly values: number[];
  at: string;
}

/**
 * This function gives the ratchet of each measure of each service in a record of runs. The order is the names of the
 * services, and then the order of `measures`. It reads the runs in the order of their times. A service that has no reading in a
 * run has no value for that run. A reading of a measure that is not in `measures` has no ratchet. The function refuses
 * a run with a time that does not parse, and a run with two readings of one measure of one service.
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
  const known = new Map(measures.map((measure) => [measure.id, measure]));
  const series = new Map<string, Map<string, Series>>();
  for (const { run } of timed) {
    const seen = new Set<string>();
    for (const reading of run.readings) {
      if (!known.has(reading.measure)) continue;
      const key = JSON.stringify([reading.service, reading.measure]);
      if (seen.has(key)) throw new RangeError(`traceShapeRatchet: the run at ${run.at} has two readings of ${reading.measure} for ${reading.service}.`);
      seen.add(key);
      const byMeasure = series.get(reading.service) ?? new Map<string, Series>();
      series.set(reading.service, byMeasure);
      const one = byMeasure.get(reading.measure) ?? { values: [], at: run.at };
      byMeasure.set(reading.measure, one);
      one.values.push(reading.value);
      one.at = run.at;
    }
  }
  const services = [...series.keys()].sort();
  return services.flatMap((service) =>
    measures.flatMap((measure) => {
      const one = series.get(service)!.get(measure.id);
      if (one === undefined) return [];
      const verdict = ratchet(one.values, { ...options, better: measure.better, margin: measure.margin });
      return [{ service, measure: measure.id, unit: measure.unit, better: measure.better, at: one.at, ratchet: verdict }];
    }),
  );
};

/** This function gives the verdicts with the state "loss". The gate fails when the list is not empty. */
export const traceShapeLosses = (verdicts: readonly TraceShapeVerdict[]): TraceShapeVerdict[] => verdicts.filter((verdict) => verdict.ratchet.state === "loss");
