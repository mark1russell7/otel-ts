/**
 * The model of the coverage view of the traces. The route `coverage/floors` of the sink gives the floors of the context
 * keys, the budgets of the series, the limits of the telemetry and the newest check. The model gives the problems of the check first.
 */
import { arrayOf, booleanOf, numberOf, recordOf, textOf } from "@mark1russell7/optional/read";

/** The reading of one floor: the share of the records of a service that carry a context key */
export interface FloorReading {
  readonly service: string;
  /** The signal of the floor: `spans`, `logs` or `metrics` */
  readonly signal: string;
  /** The attribute key, or `trace_id` for the trace id of a record */
  readonly key: string;
  /** The limit of the share, from 0 to 1 */
  readonly floor: number;
  /** The good direction of the share */
  readonly better: "higher" | "lower";
  /** The count of the records in the window of the check */
  readonly records: number;
  /** The measured share, or null when the window has no record */
  readonly share: number | null;
  /** False when the reading breaks its floor */
  readonly holds: boolean;
}

/** A metric with more series than its budget */
export interface BudgetOverrun {
  readonly service: string;
  readonly metric: string;
  /** The count of the series of the metric in the window of the check */
  readonly series: number;
  /** The most series of the budget */
  readonly budget: number;
}

/** The reading of one limit of the telemetry: the traces, the lost records or the lag of the exports of a service */
export interface LimitReading {
  /** The id of the measure, for example `lost.spans` */
  readonly measure: string;
  /** The service, or null for a measure of all the traces */
  readonly service: string | null;
  /** The unit in UCUM, for example `s`, or `1` for a share */
  readonly unit: string;
  readonly better: "higher" | "lower";
  readonly limit: number;
  /** The value, or null when the window gives no reading */
  readonly value: number | null;
  /** False when the reading breaks its limit */
  readonly holds: boolean;
}

/** The answer of the route `coverage/floors`: the size of the gate and its newest check */
export interface CoverageRecord {
  /** The count of the floors of the gate */
  readonly floors: number;
  /** The count of the budgets of the gate */
  readonly budgets: number;
  /** The count of the limits of the gate */
  readonly limits: number;
  /** The time of the newest check, in milliseconds since the epoch, or null before the first check */
  readonly lastMs: number | null;
  /** The length of the window of the newest check, in milliseconds, or null before the first check */
  readonly windowMs: number | null;
  readonly readings: readonly FloorReading[];
  readonly overruns: readonly BudgetOverrun[];
  readonly limitReadings: readonly LimitReading[];
  /** The count of the rows of the newest check that the reader cannot read. One of them can be a problem. */
  readonly unread: number;
}

/** The age past which the check is stale. The worker runs each hour, so two checks did not run. */
export const COVERAGE_STALE_MS: number = 2 * 60 * 60 * 1000 + 5 * 60 * 1000;

/** This function counts the rows of a list of an answer, also the rows that no reader can read. An answer with no such list gives undefined. */
const rowCount = (answer: unknown, key: string): number | undefined => arrayOf(answer, key, (row) => ({ row }))?.length;

const readReading = (value: unknown): FloorReading | undefined => {
  const floor = recordOf(value, "floor");
  const service = textOf(floor, "service");
  const signal = textOf(floor, "signal");
  const key = textOf(floor, "key");
  const limit = numberOf(floor, "share");
  const holds = booleanOf(value, "holds");
  if (service === undefined || signal === undefined || key === undefined || limit === undefined || holds === undefined) return undefined;
  return {
    service,
    signal,
    key,
    floor: limit,
    better: textOf(floor, "better") === "lower" ? "lower" : "higher",
    records: numberOf(value, "records") ?? 0,
    share: numberOf(value, "share") ?? null,
    holds,
  };
};

const readOverrun = (value: unknown): BudgetOverrun | undefined => {
  const service = textOf(value, "service");
  const metric = textOf(value, "metric");
  const series = numberOf(value, "series");
  const budget = numberOf(recordOf(value, "budget"), "series");
  return service === undefined || metric === undefined || series === undefined || budget === undefined ? undefined : { service, metric, series, budget };
};

const readLimit = (value: unknown): LimitReading | undefined => {
  const given = recordOf(value, "limit");
  const measure = textOf(given, "measure");
  const limit = numberOf(given, "limit");
  const holds = booleanOf(value, "holds");
  if (measure === undefined || limit === undefined || holds === undefined) return undefined;
  return {
    measure,
    service: textOf(given, "service") ?? null,
    unit: textOf(value, "unit") ?? "",
    better: textOf(value, "better") === "lower" ? "lower" : "higher",
    limit,
    value: numberOf(value, "value") ?? null,
    holds,
  };
};

/**
 * This function decodes the answer of the route `coverage/floors`. It leaves out a reading with no floor or no result.
 * It leaves out an overrun with no metric or no budget, and a limit with no measure or no result. It counts these rows.
 *
 * A sink with no gate gives no floor, no budget and no limit. A sink of an earlier version gives no limit. An answer with
 * no list of floors gives undefined.
 */
export const readCoverageRecord = (answer: unknown): CoverageRecord | undefined => {
  const floors = rowCount(answer, "floors");
  if (floors === undefined) return undefined;
  const last = recordOf(answer, "last");
  const lastMs = numberOf(last, "atMs") ?? null;
  const sinceMs = numberOf(last, "sinceMs");
  const readings = arrayOf(last, "readings", readReading) ?? [];
  const overruns = arrayOf(last, "overruns", readOverrun) ?? [];
  const limitReadings = arrayOf(last, "limits", readLimit) ?? [];
  const rows = ["readings", "overruns", "limits"].reduce((sum, key) => sum + (rowCount(last, key) ?? 0), 0);
  return {
    floors,
    budgets: rowCount(answer, "budgets") ?? 0,
    limits: rowCount(answer, "limits") ?? 0,
    lastMs,
    windowMs: lastMs === null || sinceMs === undefined ? null : lastMs - sinceMs,
    readings,
    overruns,
    limitReadings,
    unread: rows - readings.length - overruns.length - limitReadings.length,
  };
};

/** This function gives the count of the problems of the newest check: the broken floors, the overruns and the broken limits. */
export const coverageProblems = (record: CoverageRecord): number =>
  [...record.readings, ...record.limitReadings].filter((reading) => !reading.holds).length + record.overruns.length;

/** This function gives the readings with the broken ones first. Each part keeps the order of the answer. */
export const brokenFirst = <T extends { readonly holds: boolean }>(readings: readonly T[]): T[] => [...readings.filter((one) => !one.holds), ...readings.filter((one) => one.holds)];
