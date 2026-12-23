/**
 * The model of the shape view of the traces. The route `trace-shape/ratchet` of the sink gives the record of the daily
 * checks of the shape. The model gives the state of each measure of each service, and the age of the record.
 */
import { arrayOf, booleanOf, numberOf, recordOf, textOf } from "@mark1russell7/optional/read";

/** The state of the ratchet of one measure. The state `loss` fails the gate of the shape. */
export type ShapeState = "gain" | "hold" | "loss" | "too-few";

const STATES: readonly ShapeState[] = ["gain", "hold", "loss", "too-few"];

/** The ratchet of one measure of one service, in the record of the daily checks */
export interface ShapeVerdict {
  readonly service: string;
  /** The id of the measure, for example `deep.share` */
  readonly measure: string;
  readonly unit: string;
  /** The direction of the gain */
  readonly better: "higher" | "lower";
  /** The end of the window of the newest run with a reading of this measure, in milliseconds since the epoch */
  readonly atMs: number;
  readonly state: ShapeState;
  /** The count of the readings */
  readonly n: number;
  /** The newest reading */
  readonly value: number;
  /** The level of the ratchet, or null when the readings are too few */
  readonly level: number | null;
  /** The worst value that is not a loss, or null when the readings are too few */
  readonly limit: number | null;
  /** The count of the newer runs with no reading of this measure of this service */
  readonly silentRuns: number;
  /** True when the service stopped its traces. A quiet measure fails the gate of the shape, as a loss does. */
  readonly quiet: boolean;
}

/** A service that its owner retired: the gate of the shape skips it */
export interface ShapeRetired {
  readonly service: string;
  /** The time of the retire, in milliseconds since the epoch */
  readonly atMs: number;
  readonly reason: string;
}

/** The record of the daily checks of the shape */
export interface ShapeRecord {
  /** The count of the runs that the ratchet read */
  readonly runs: number;
  /** The end of the window of the newest run, in milliseconds since the epoch, or null when the record has no run */
  readonly lastMs: number | null;
  readonly verdicts: readonly ShapeVerdict[];
  /** The services that are retired now */
  readonly retired: readonly ShapeRetired[];
}

/**
 * The age past which the record is stale: the daily window, the lag of 5 minutes and one sleep of the worker (1 hour).
 * A record of this age or older shows that the check did not run.
 */
export const SHAPE_STALE_MS: number = 25 * 60 * 60 * 1000 + 5 * 60 * 1000;

const nullable = (value: unknown, key: string): number | null => numberOf(value, key) ?? null;

const readVerdict = (value: unknown): ShapeVerdict | undefined => {
  const service = textOf(value, "service");
  const measure = textOf(value, "measure");
  const ratchet = recordOf(value, "ratchet");
  const state = textOf(ratchet, "state");
  const atMs = Date.parse(textOf(value, "at") ?? "");
  const reading = numberOf(ratchet, "value");
  if (service === undefined || measure === undefined || reading === undefined || !Number.isFinite(atMs)) return undefined;
  if (state === undefined || !(STATES as readonly string[]).includes(state)) return undefined;
  return {
    service,
    measure,
    unit: textOf(value, "unit") ?? "",
    better: textOf(value, "better") === "lower" ? "lower" : "higher",
    atMs,
    state: state as ShapeState,
    n: numberOf(ratchet, "n") ?? 0,
    value: reading,
    level: nullable(ratchet, "level"),
    limit: nullable(ratchet, "limit"),
    silentRuns: numberOf(value, "silentRuns") ?? 0,
    quiet: booleanOf(value, "quiet") ?? false,
  };
};

const readRetired = (value: unknown): ShapeRetired | undefined => {
  const service = textOf(value, "service");
  const atMs = numberOf(value, "atMs");
  return service === undefined || atMs === undefined ? undefined : { service, atMs, reason: textOf(value, "reason") ?? "" };
};

/**
 * This function decodes the answer of the route `trace-shape/ratchet`. It skips a verdict with no service, no measure,
 * no reading, no time or an unknown state. A sink before the retire records gives no retired service. A sink before the daily check answers 404: the view then shows the problem.
 */
export const readShapeRecord = (answer: unknown): ShapeRecord => ({
  runs: numberOf(answer, "runs") ?? 0,
  lastMs: numberOf(answer, "lastMs") ?? null,
  verdicts: arrayOf(answer, "verdicts", readVerdict) ?? [],
  retired: arrayOf(answer, "retired", readRetired) ?? [],
});

/** The test of a verdict that fails the gate: the state `loss`, or a quiet measure */
const fails = (verdict: ShapeVerdict): boolean => verdict.state === "loss" || verdict.quiet;

/** The losses of a record: the verdicts with the state `loss`, and the quiet verdicts */
export const shapeLosses = (record: ShapeRecord): readonly ShapeVerdict[] => record.verdicts.filter(fails);

/** The age of a record of checks at the time `nowMs` */
export interface ShapeAge {
  /** The age in milliseconds, or null when the record has no run */
  readonly ms: number | null;
  /** The age as a short text, for example `3 h ago`, or `no check yet` */
  readonly text: string;
  /** True when the record has no run or when its age is the stale limit or more */
  readonly stale: boolean;
}

/** This function gives the age of the record of the shape at the time `nowMs`. The stale limit is `SHAPE_STALE_MS`. */
export const shapeAge = (record: ShapeRecord, nowMs: number): ShapeAge => checkAge(record.lastMs, nowMs, SHAPE_STALE_MS);

/** This function gives the age of a check of the time `lastMs` at the time `nowMs`. Null is a record with no check. */
export const checkAge = (lastMs: number | null, nowMs: number, staleMs: number): ShapeAge => {
  if (lastMs === null) return { ms: null, text: "no check yet", stale: true };
  const ms = Math.max(0, nowMs - lastMs);
  const minutes = Math.floor(ms / 60_000);
  const text = minutes < 60 ? `${minutes} min ago` : minutes < 48 * 60 ? `${Math.floor(minutes / 60)} h ago` : `${Math.floor(minutes / (24 * 60))} d ago`;
  return { ms, text, stale: ms >= staleMs };
};

/** This function gives the text of a value of a measure: a share as a percent, and other units as a number. */
export const shapeValueText = (value: number | null, unit: string): string => {
  if (value === null) return "–";
  if (unit === "1") return `${(value * 100).toFixed(1)}%`;
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
};

/** The verdicts of one service */
export interface ShapeService {
  readonly service: string;
  readonly losses: number;
  readonly verdicts: readonly ShapeVerdict[];
}

/**
 * This function groups the verdicts by service. The services with the most losses come first, then in the order of
 * their names. In each service, the losses come first, then the measures in the order of the answer.
 */
export const shapeServices = (verdicts: readonly ShapeVerdict[]): ShapeService[] => {
  const byService = new Map<string, ShapeVerdict[]>();
  for (const verdict of verdicts) byService.set(verdict.service, [...(byService.get(verdict.service) ?? []), verdict]);
  return [...byService]
    .map(([service, list]) => ({
      service,
      losses: list.filter(fails).length,
      verdicts: list.map((verdict, i) => [verdict, i] as const).sort((a, b) => Number(!fails(a[0])) - Number(!fails(b[0])) || a[1] - b[1]).map(([verdict]) => verdict),
    }))
    .sort((a, b) => b.losses - a.losses || a.service.localeCompare(b.service));
};
