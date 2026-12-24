/**
 * The floors of the coverage of the context keys, as data. A floor names a service, a signal and a key, and it gives
 * the least share of the records that carry the key. A gate on a live store reads the coverage of a window against
 * them. This module is the rule only: it reads no store, and it has no clock.
 */
import { isRecord } from "@mark1russell7/optional/read";
import { type SeriesBudget, seriesBudgetProblems } from "./cardinality.ts";
import { COVERAGE_SIGNALS, type CoverageSignal, type CoverageView, coverageWindowProblems, MAX_COVERAGE_KEYS, TRACE_ID_KEY } from "./coverage.ts";
import type { ShapeDirection } from "./shape.ts";
import { type SignalLimit, signalLimitProblems } from "./signal-limits.ts";

/** The floor of the share of one key in the records of one service and one signal */
export interface CoverageFloor {
  /** The name of the service. A service with no record of the signal in the window breaks the floor. */
  readonly service: string;
  readonly signal: CoverageSignal;
  /** An attribute key, or `trace_id` for the trace id of a record */
  readonly key: string;
  /** The least share of the direction `higher`, or the most share of the direction `lower`, from 0 to 1 */
  readonly share: number;
  /**
   * The good direction of the share. The default is `higher`. Use `lower` with the share 0 for a key of high
   * cardinality on the metrics: no metric point must carry it.
   */
  readonly better?: ShapeDirection | undefined;
}

/** The gate of the coverage as data, for example the file of `SINK_COVERAGE` */
export interface CoverageGateConfig {
  readonly floors: readonly CoverageFloor[];
  /** The most series of the metrics. The default is no budget. A gate has one floor, one budget or one limit at least. */
  readonly budgets?: readonly SeriesBudget[] | undefined;
  /** The limits of the traces, of the lost records and of the lags of the exports. The default is no limit. */
  readonly limits?: readonly SignalLimit[] | undefined;
  /** The length of the window of a check, in milliseconds. The default is `COVERAGE_CHECK_WINDOW_MS`. */
  readonly windowMs?: number | undefined;
}

/** The reading of one floor in one window */
export interface CoverageFloorReading {
  readonly floor: CoverageFloor;
  /** The count of the records of the service and the signal in the window */
  readonly records: number;
  /** The share of the records that carry the key, or null when the window has no record of the service and the signal */
  readonly share: number | null;
  /** False when the share is worse than the floor, or when the window has no record */
  readonly holds: boolean;
}

/** This function gives the problems of one floor. */
const floorProblems = (floor: unknown, at: string): string[] => {
  if (!isRecord(floor)) return [`${at} must be an object`];
  const problems: string[] = [];
  const { service, signal, key, share, better } = floor;
  if (typeof service !== "string" || service === "") problems.push(`${at}: service must be a text`);
  if (!COVERAGE_SIGNALS.some((known) => known === signal)) problems.push(`${at}: signal must be one of ${COVERAGE_SIGNALS.join(", ")}`);
  if (typeof key !== "string") problems.push(`${at}: key must be a text`);
  else {
    problems.push(...coverageWindowProblems({ sinceMs: 0, limit: 1, keys: [key] }).map((problem) => `${at}: ${problem}`));
    if (signal === "metrics" && key === TRACE_ID_KEY) problems.push(`${at}: a metric point has no trace id of its own`);
  }
  if (typeof share !== "number" || !(share >= 0 && share <= 1)) problems.push(`${at}: share must be a number from 0 to 1`);
  if (better !== undefined && better !== "higher" && better !== "lower") problems.push(`${at}: better must be higher or lower`);
  return problems;
};

/**
 * This function gives the problems of a gate of the coverage. An empty list is a good gate. A gate with a typing error
 * in a floor must not pass, so the service of the sink does not start with a problem.
 */
export const coverageGateProblems = (gate: CoverageGateConfig): string[] => {
  const given: unknown = gate;
  if (!isRecord(given)) return ["the gate of the coverage must be an object with floors"];
  const { floors, budgets, limits, windowMs } = given;
  const problems: string[] = [];
  if (windowMs !== undefined && !(typeof windowMs === "number" && Number.isFinite(windowMs) && windowMs > 0)) problems.push("windowMs must be a positive finite number");
  if (!Array.isArray(floors)) return [...problems, "floors must be a list"];
  if (budgets !== undefined) problems.push(...seriesBudgetProblems(budgets));
  if (limits !== undefined) problems.push(...signalLimitProblems(limits));
  const isEmpty = (list: unknown): boolean => !Array.isArray(list) || list.length === 0;
  if (floors.length === 0 && isEmpty(budgets) && isEmpty(limits)) problems.push("floors, budgets or limits must have one entry or more");
  problems.push(...floors.flatMap((floor: unknown, index) => floorProblems(floor, `floor ${index}`)));
  if (problems.length > 0) return problems;
  const keys = new Map<string, Set<string>>();
  const seen = new Set<string>();
  for (const { service, signal, key, better } of gate.floors) {
    keys.set(service, (keys.get(service) ?? new Set<string>()).add(key));
    const id = JSON.stringify([service, signal, key, better ?? "higher"]);
    if (seen.has(id)) problems.push(`two floors name ${service}, ${signal} and ${key}`);
    seen.add(id);
  }
  for (const [service, named] of keys) if (named.size > MAX_COVERAGE_KEYS) problems.push(`the floors of ${service} name more than ${MAX_COVERAGE_KEYS} keys`);
  return problems;
};

/**
 * This function gives the gate of a JSON text, for example the file of `SINK_COVERAGE`. It throws a `RangeError` with
 * each problem of the gate.
 */
export const coverageGateOf = (json: string): CoverageGateConfig => {
  const gate = JSON.parse(json) as CoverageGateConfig;
  const problems = coverageGateProblems(gate);
  if (problems.length > 0) throw new RangeError(`the gate of the coverage has problems: ${problems.join("; ")}`);
  return gate;
};

/**
 * This function reads the rows of a coverage query against the floors: one reading for each floor, in their order. A
 * share equal to the floor holds. A service with no record of the signal does not hold: the gate does not read the
 * silence of a service as a pass.
 */
export const coverageFloorReadings = (rows: readonly CoverageView[], floors: readonly CoverageFloor[]): CoverageFloorReading[] =>
  floors.map((floor) => {
    const row = rows.find((candidate) => candidate.service === floor.service && candidate.signal === floor.signal);
    const measured = row?.keys[floor.key];
    if (row === undefined || measured === undefined) return { floor, records: row?.records ?? 0, share: null, holds: false };
    const holds = floor.better === "lower" ? measured.share <= floor.share : measured.share >= floor.share;
    return { floor, records: row.records, share: measured.share, holds };
  });
