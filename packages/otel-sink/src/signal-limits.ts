/**
 * The limits of the telemetry of the telemetry, as data. A limit reads the traces of a service with child spans, the
 * traces across services or the spans with a missing parent. It also reads the records that a sender lost and the lag
 * of its exports. The check of
 * the coverage (`coverage-check.ts`) reads each limit against the store, next to the floors of the context keys. Thus
 * one gate finds a service that sends less telemetry than before, also when no record tells it.
 */
import type { DatabaseSync } from "node:sqlite";
import { isRecord } from "@mark1russell7/optional/read";
import { ATTR_ERROR_TYPE } from "@mark1russell7/otel-ts/semconv";
import type { ExportLagReading } from "./export-lag.ts";
import { MAX_LIMIT } from "./query.ts";
import { type ShapeDirection, traceShape } from "./shape.ts";
import { SHAPE_CHECK_LAG_MS } from "./shape-check.ts";
import { CROSS_SERVICE_TRACES, TRACE_SHAPE_FLOOR_MEASURES } from "./shape-floor.ts";
import { jsonPathOf, nanosOf } from "./tables.ts";

/**
 * The counters of the batch processors of the SDK. Each one counts the records of a sender, and a record with the
 * attribute `error.type` is lost. A full queue dropped it, or its export failed.
 */
export const LOSS_METRICS = {
  "lost.spans": "otel.sdk.processor.span.processed",
  "lost.logs": "otel.sdk.processor.log.processed",
} as const;

/** The signal of `ExportLagReading` of each measure of a lag */
const LAG_SIGNALS = { "lag.spans": "spans", "lag.logs": "logs", "lag.metrics": "points" } as const;

/** One measure that a limit can name */
export interface SignalMeasure {
  readonly id: string;
  /** The unit in UCUM, for example `{span}`, `s`, or `1` for a share */
  readonly unit: string;
  /** The good direction of the value */
  readonly better: ShapeDirection;
}

/** The measures of the losses and of the lags */
const EXPORT_MEASURES: readonly SignalMeasure[] = [
  { id: "lost.spans", unit: "{span}", better: "lower" },
  { id: "lost.logs", unit: "{log_record}", better: "lower" },
  ...Object.keys(LAG_SIGNALS).map((id): SignalMeasure => ({ id, unit: "s", better: "lower" })),
];

/**
 * The measures that a limit can name:
 *
 * - `cross_service.traces`: the count of the traces with spans of 2 or more services. Its limit names no service.
 * - Each measure of `TRACE_SHAPE_FLOOR_MEASURES`, for example `deep.share` and `orphans.share`.
 * - `lost.spans` and `lost.logs`: the records that the sender lost in the window, from the counters of `LOSS_METRICS`.
 * - `lag.spans`, `lag.logs` and `lag.metrics`: the longest lag of the exports since the check before, in seconds.
 */
export const SIGNAL_MEASURES: readonly SignalMeasure[] = [
  { id: CROSS_SERVICE_TRACES, unit: "{trace}", better: "higher" },
  ...TRACE_SHAPE_FLOOR_MEASURES.map(({ id, unit, better }) => ({ id, unit, better })),
  ...EXPORT_MEASURES,
];

/** The limit of one measure, for one service */
export interface SignalLimit {
  /** The `id` of a measure of `SIGNAL_MEASURES` */
  readonly measure: string;
  /** The name of the service. Only `cross_service.traces` has none, because it reads all the traces. */
  readonly service?: string | undefined;
  /** The least value of a measure with the direction `higher`, or the most value of a measure with the direction `lower` */
  readonly limit: number;
}

/** The reading of one limit in one check */
export interface SignalLimitReading {
  readonly limit: SignalLimit;
  readonly unit: string;
  readonly better: ShapeDirection;
  /** The value, or null with no reading: a service with no spans in the window, or with no export since the check before */
  readonly value: number | null;
  /** False when the value is worse than the limit, or when a service has no spans for a limit of its traces */
  readonly holds: boolean;
}

/** The most limits of a gate */
export const MAX_SIGNAL_LIMITS = 200;

/** This function gives the problems of the limits of a gate. An empty list is a good list of limits. */
export const signalLimitProblems = (limits: unknown): string[] => {
  if (!Array.isArray(limits)) return ["limits must be a list"];
  if (limits.length > MAX_SIGNAL_LIMITS) return [`limits has more than ${MAX_SIGNAL_LIMITS} entries`];
  const seen = new Set<string>();
  return limits.flatMap((entry: unknown, index) => {
    const at = `limit ${index}`;
    if (!isRecord(entry)) return [`${at} must be an object`];
    const { measure, service, limit } = entry;
    const problems: string[] = [];
    if (!SIGNAL_MEASURES.some(({ id }) => id === measure)) problems.push(`${at}: measure must be one of ${SIGNAL_MEASURES.map(({ id }) => id).join(", ")}`);
    if (measure === CROSS_SERVICE_TRACES) {
      if (service !== undefined) problems.push(`${at}: ${CROSS_SERVICE_TRACES} reads all the traces, so it has no service`);
    } else if (typeof service !== "string" || service === "") problems.push(`${at}: service must be a text`);
    if (typeof limit !== "number" || !Number.isFinite(limit) || limit < 0) problems.push(`${at}: limit must be a number from 0`);
    const id = JSON.stringify([measure ?? null, service ?? null]);
    if (seen.has(id)) problems.push(`${at}: another limit names the same measure and service`);
    seen.add(id);
    return problems;
  });
};

/**
 * This function gives the records that a service lost in the window, from one counter of `LOSS_METRICS`. The increase of
 * a series is the sum of the steps between its points. A point with no point before it, with a new start or with a
 * smaller value counts from 0. The query looks for the point before the window in one more window. A sender that was
 * silent for that time counts its old losses one more time: the gate then finds too much, not too little.
 */
const lostIn = (db: DatabaseSync, metric: string, service: string, sinceMs: number, untilMs: number): number => {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN start_ns IS NULL OR before IS NULL OR value < before OR start_ns IS NOT start_before THEN value ELSE value - before END), 0) AS lost
       FROM (SELECT time_ns, value, start_ns, LAG(value) OVER series AS before, LAG(start_ns) OVER series AS start_before
             FROM points WHERE metric = ? AND service = ? AND time_ns >= ? AND time_ns < ? AND json_extract(attributes, ?) IS NOT NULL
             WINDOW series AS (PARTITION BY attributes, resource_id ORDER BY time_ns, rowid))
       WHERE time_ns >= ?`,
    )
    .get(metric, service, nanosOf(sinceMs - (untilMs - sinceMs)), nanosOf(untilMs), jsonPathOf(ATTR_ERROR_TYPE), nanosOf(sinceMs));
  return Number(row?.["lost"] ?? 0);
};

/** The window of a check, and the lags of the exports since the check before */
export interface SignalLimitWindow {
  readonly sinceMs: number;
  readonly untilMs: number;
  /** The default is no lag, thus a limit of a lag has no reading. */
  readonly lags?: readonly ExportLagReading[] | undefined;
}

/**
 * This function reads the limits against the store: one reading for each limit, in their order. A value equal to the
 * limit holds.
 *
 * - **The traces.** The window of the measures of the traces ends `SHAPE_CHECK_LAG_MS` before the window of the check,
 *   because a parent span arrives after its children. A service with no spans in that window breaks its limits.
 * - **The losses.** A service with no point of the counter lost no record, because a sender with no loss sends none.
 * - **The lags.** The sink keeps the lags in memory. A service with no export since the check before has no lag, and its
 *   limit holds. Use a floor or a limit of the traces to find a silent service.
 */
export const signalLimitReadings = (db: DatabaseSync, limits: readonly SignalLimit[], window: SignalLimitWindow): SignalLimitReading[] => {
  const { sinceMs, untilMs, lags = [] } = window;
  const ofTraces = limits.some(({ measure }) => !EXPORT_MEASURES.some(({ id }) => id === measure));
  const shape = ofTraces ? traceShape(db, { sinceMs: sinceMs - SHAPE_CHECK_LAG_MS, untilMs: untilMs - SHAPE_CHECK_LAG_MS, limit: MAX_LIMIT }) : undefined;
  const valueOf = ({ measure, service }: SignalLimit): number | null => {
    if (measure === CROSS_SERVICE_TRACES) return shape?.crossService ?? null;
    if (service === undefined) return null;
    if (measure in LOSS_METRICS) return lostIn(db, LOSS_METRICS[measure as keyof typeof LOSS_METRICS], service, sinceMs, untilMs);
    if (measure in LAG_SIGNALS) {
      const signal = LAG_SIGNALS[measure as keyof typeof LAG_SIGNALS];
      const lag = lags.find((candidate) => candidate.service === service && candidate.signal === signal);
      return lag === undefined ? null : lag.longestMs / 1000;
    }
    const view = shape?.services.find((candidate) => candidate.service === service);
    return view === undefined ? null : (TRACE_SHAPE_FLOOR_MEASURES.find(({ id }) => id === measure)?.read(view) ?? null);
  };
  return limits.map((limit) => {
    const measure = SIGNAL_MEASURES.find(({ id }) => id === limit.measure);
    if (measure === undefined) throw new RangeError(`the limit names the measure ${limit.measure}, which is not a measure of the telemetry`);
    const { unit, better } = measure;
    const value = valueOf(limit);
    const holds = value === null ? limit.measure in LAG_SIGNALS : better === "higher" ? value >= limit.limit : value <= limit.limit;
    return { limit, unit, better, value, holds };
  });
};
