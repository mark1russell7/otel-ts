/**
 * The queries of the store: the slowest spans, the errors, one trace with its logs and the counts of each service.
 * Also the events, the logs and the points.
 * Each time in a result is in milliseconds since the epoch, and each duration is in milliseconds.
 */
import type { DatabaseSync } from "node:sqlite";
import { readTransaction } from "@mark1russell7/sqlite";
import type { Value } from "./otlp.ts";
import { ALL_LOGS } from "./tables.ts";

/** A span in a result */
export interface SpanView {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentId: string | null;
  readonly service: string;
  readonly name: string;
  readonly kind: number | null;
  readonly startMs: number;
  readonly durationMs: number;
  readonly status: number;
  readonly attributes: { readonly [key: string]: Value };
}

/** A log record in a result */
export interface LogView {
  readonly timeMs: number;
  readonly service: string;
  readonly severity: number | null;
  readonly body: string | null;
  readonly traceId: string | null;
  readonly spanId: string | null;
  readonly attributes: { readonly [key: string]: Value };
  /** The event name, or null for a plain log record */
  readonly eventName: string | null;
}

/** The counts of the spans of one service */
export interface ServiceView {
  readonly service: string;
  readonly spans: number;
  readonly failed: number;
  /** The fraction of the spans with the status error */
  readonly errorRate: number;
  readonly slowestMs: number;
}

/** The window and the size of a query */
export interface Window {
  /** The start of the window, in milliseconds since the epoch */
  readonly sinceMs: number;
  /** The most rows of a result, from 1 up to `MAX_LIMIT` */
  readonly limit: number;
  /** Only the rows of this service, when it is given */
  readonly service?: string | undefined;
  /** The end of the window (not in it), in milliseconds since the epoch. The default is no end. */
  readonly untilMs?: number | undefined;
}

/** The most rows of one result */
export const MAX_LIMIT = 1000;

/** The severity number of OTLP from which a log record is an error */
export const ERROR_SEVERITY = 17;

const SPAN_COLUMNS = `trace_id AS traceId, span_id AS spanId, parent_id AS parentId, service, name, kind,
  start_ns / 1000000 AS startMs, (end_ns - start_ns) / 1e6 AS durationMs, status, attributes`;
const LOG_COLUMNS = "time_ns / 1000000 AS timeMs, service, severity, body, trace_id AS traceId, span_id AS spanId, attributes, event_name AS eventName";

type Row = Record<string, unknown>;

const spanOf = (row: Row): SpanView => ({
  traceId: String(row["traceId"]),
  spanId: String(row["spanId"]),
  parentId: row["parentId"] === null ? null : String(row["parentId"]),
  service: String(row["service"]),
  name: String(row["name"]),
  kind: row["kind"] === null ? null : Number(row["kind"]),
  startMs: Number(row["startMs"]),
  durationMs: Number(row["durationMs"]),
  status: Number(row["status"]),
  attributes: JSON.parse(String(row["attributes"])) as SpanView["attributes"],
});

const logOf = (row: Row): LogView => ({
  timeMs: Number(row["timeMs"]),
  service: String(row["service"]),
  severity: row["severity"] === null ? null : Number(row["severity"]),
  body: row["body"] === null ? null : String(row["body"]),
  traceId: row["traceId"] === null ? null : String(row["traceId"]),
  spanId: row["spanId"] === null ? null : String(row["spanId"]),
  attributes: JSON.parse(String(row["attributes"])) as LogView["attributes"],
  eventName: row["eventName"] === null ? null : String(row["eventName"]),
});

/** This function gives the problems of a window. The receiver answers a window with problems with 400. */
export const windowProblems = (window: Window): string[] => {
  const problems: string[] = [];
  if (!Number.isFinite(window.sinceMs) || window.sinceMs < 0) problems.push("since must be a time in milliseconds from 0");
  if (!Number.isSafeInteger(window.limit) || window.limit < 1 || window.limit > MAX_LIMIT) problems.push(`limit must be a whole number from 1 to ${MAX_LIMIT}`);
  if (window.untilMs !== undefined && !(Number.isFinite(window.untilMs) && window.untilMs > window.sinceMs)) problems.push("until must be a time in milliseconds after since");
  return problems;
};

const nanosOf = (ms: number): bigint => BigInt(Math.floor(ms)) * 1_000_000n;
const sinceNs = (window: Window): bigint => nanosOf(window.sinceMs);
/** The filter of the service and of the end of the window, after the filter of the start. `column` is the column of the time. */
const serviceFilter = (window: Window, column = "start_ns"): string =>
  (window.service === undefined ? "" : " AND service = ?") + (window.untilMs === undefined ? "" : ` AND ${column} < ?`);
const serviceParam = (window: Window): (string | bigint)[] => [
  ...(window.service === undefined ? [] : [window.service]),
  ...(window.untilMs === undefined ? [] : [nanosOf(window.untilMs)]),
];

/** This function gives the slowest spans that start in the window, the slowest first. */
export const slowest = (db: DatabaseSync, window: Window): SpanView[] =>
  db
    .prepare(`SELECT ${SPAN_COLUMNS} FROM spans WHERE start_ns >= ?${serviceFilter(window)} ORDER BY end_ns - start_ns DESC LIMIT ?`)
    .all(sinceNs(window), ...serviceParam(window), window.limit)
    .map(spanOf);

/** This function gives the spans with the status error and the error logs of the window, the newest first. */
export const errors = (db: DatabaseSync, window: Window): { readonly spans: SpanView[]; readonly logs: LogView[] } =>
  readTransaction(db, () => ({
    spans: db
      .prepare(`SELECT ${SPAN_COLUMNS} FROM spans WHERE status = 2 AND start_ns >= ?${serviceFilter(window)} ORDER BY start_ns DESC LIMIT ?`)
      .all(sinceNs(window), ...serviceParam(window), window.limit)
      .map(spanOf),
    logs: db
      .prepare(`SELECT ${LOG_COLUMNS} FROM ${ALL_LOGS} WHERE severity >= ${ERROR_SEVERITY} AND time_ns >= ?${serviceFilter(window, "time_ns")} ORDER BY time_ns DESC LIMIT ?`)
      .all(sinceNs(window), ...serviceParam(window), window.limit)
      .map(logOf),
  }));

/** The pattern of a trace id: 32 hex digits */
export const TRACE_ID: RegExp = /^[0-9a-f]{32}$/;

/** This function gives the spans and the logs of one trace, in the order of their times. */
export const trace = (db: DatabaseSync, traceId: string): { readonly spans: SpanView[]; readonly logs: LogView[] } => {
  const id = traceId.toLowerCase();
  return readTransaction(db, () => ({
    spans: db.prepare(`SELECT ${SPAN_COLUMNS} FROM spans WHERE trace_id = ? ORDER BY start_ns LIMIT ${MAX_LIMIT}`).all(id).map(spanOf),
    logs: db.prepare(`SELECT ${LOG_COLUMNS} FROM ${ALL_LOGS} WHERE trace_id = ? ORDER BY time_ns LIMIT ${MAX_LIMIT}`).all(id).map(logOf),
  }));
};

/** This function gives the counts of the spans of each service in the window, the most failed spans first. */
export const services = (db: DatabaseSync, window: Window): ServiceView[] =>
  db
    .prepare(
      `SELECT service, COUNT(*) AS spans, SUM(status = 2) AS failed, MAX(end_ns - start_ns) / 1e6 AS slowestMs
       FROM spans WHERE start_ns >= ?${serviceFilter(window)} GROUP BY service ORDER BY failed DESC, spans DESC LIMIT ?`,
    )
    .all(sinceNs(window), ...serviceParam(window), window.limit)
    .map((row) => {
      const spans = Number(row["spans"]);
      const failed = Number(row["failed"]);
      return { service: String(row["service"]), spans, failed, errorRate: spans === 0 ? 0 : failed / spans, slowestMs: Number(row["slowestMs"]) };
    });

/** The window, the names and the grouping of a query of events */
export interface EventWindow extends Window {
  /** The event names: one name, or a prefix with a last `*`, for example `deploy.*` */
  readonly name: string;
  /**
   * An attribute key. With it, the result has only the newest event of each event name and each value of that
   * attribute. For example, it gives the last state of each check.
   */
  readonly distinct?: string | undefined;
}

/** The problem of a name pattern: one name, or a prefix with a last `*` */
const patternProblems = (name: string, kind: string): string[] =>
  name === "" || name.slice(0, -1).includes("*") ? [`name must be ${kind}, or a prefix with a last *`] : [];

/** This function gives the problems of a window of events. The receiver answers a window with problems with 400. */
export const eventWindowProblems = (window: EventWindow): string[] => {
  const problems = [...windowProblems(window), ...patternProblems(window.name, "an event name")];
  if (window.distinct !== undefined && (window.distinct === "" || window.distinct.includes('"'))) problems.push("distinct must be an attribute key with no double quote");
  return problems;
};

/** The GLOB pattern of an event name pattern: each character of GLOB in the name is a literal, and a last `*` matches the rest */
const globOf = (name: string): string => {
  const prefix = name.endsWith("*");
  const literal = (prefix ? name.slice(0, -1) : name).replace(/[*?[]/g, (c) => `[${c}]`);
  return prefix ? `${literal}*` : literal;
};

/**
 * This function gives the events of the window, the newest first. They are the log records whose event name matches
 * the name, from the logs and from the events of the event rules. With `distinct`, it gives only the newest event of
 * each event name and each value of that attribute.
 */
export const events = (db: DatabaseSync, window: EventWindow): LogView[] => {
  const where = `event_name GLOB ? AND time_ns >= ?${serviceFilter(window, "time_ns")}`;
  const params = [globOf(window.name), sinceNs(window), ...serviceParam(window)];
  if (window.distinct === undefined)
    return db.prepare(`SELECT ${LOG_COLUMNS} FROM ${ALL_LOGS} WHERE ${where} ORDER BY time_ns DESC LIMIT ?`).all(...params, window.limit).map(logOf);
  // With one MAX() in the select, SQLite takes the other columns from the row of the maximum: the newest event of each group.
  // The maximum is in milliseconds, because a time in nanoseconds is past the safe integers of JavaScript.
  return db
    .prepare(
      `SELECT ${LOG_COLUMNS}, MAX(time_ns) / 1000000 AS newest FROM ${ALL_LOGS} WHERE ${where}
       GROUP BY event_name, json_extract(attributes, ?) ORDER BY newest DESC LIMIT ?`,
    )
    .all(...params, `$."${window.distinct}"`, window.limit)
    .map(logOf);
};

/** The window and the severity of a query of logs */
export interface LogWindow extends Window {
  /** Only the log records from this severity number, when it is given */
  readonly severity?: number | undefined;
}

/** This function gives the problems of a window of logs. The receiver answers a window with problems with 400. */
export const logWindowProblems = (window: LogWindow): string[] => {
  const problems = windowProblems(window);
  if (window.severity !== undefined && !(Number.isSafeInteger(window.severity) && window.severity >= 1 && window.severity <= 24))
    problems.push("severity must be a severity number of OTLP from 1 to 24");
  return problems;
};

/**
 * This function gives the log records of the window, the newest first: the logs and the events of the event rules. With
 * `severity`, it gives only the records from that severity number.
 */
export const logs = (db: DatabaseSync, window: LogWindow): LogView[] => {
  const severity = window.severity === undefined ? "" : " AND severity >= ?";
  return db
    .prepare(`SELECT ${LOG_COLUMNS} FROM ${ALL_LOGS} WHERE time_ns >= ?${severity}${serviceFilter(window, "time_ns")} ORDER BY time_ns DESC LIMIT ?`)
    .all(sinceNs(window), ...(window.severity === undefined ? [] : [window.severity]), ...serviceParam(window), window.limit)
    .map(logOf);
};

/** The count and the buckets of a histogram point */
export interface HistogramView {
  readonly count: number;
  readonly explicitBounds: readonly number[];
  readonly bucketCounts: readonly number[];
}

/** A metric point in a result */
export interface PointView {
  readonly timeMs: number;
  readonly service: string;
  readonly metric: string;
  readonly attributes: { readonly [key: string]: Value };
  /** The value of a sum or a gauge, or the sum of a histogram */
  readonly value: number | null;
  /** The count and the buckets of a histogram, or null for a sum or a gauge */
  readonly histogram: HistogramView | null;
}

/** The window and the names of a query of metric points */
export interface PointWindow extends Window {
  /** The metric names: one name, or a prefix with a last `*`, for example `netdiag.*` */
  readonly name: string;
}

/** This function gives the problems of a window of metric points. The receiver answers a window with problems with 400. */
export const pointWindowProblems = (window: PointWindow): string[] => [...windowProblems(window), ...patternProblems(window.name, "a metric name")];

const POINT_COLUMNS = "time_ns / 1000000 AS timeMs, service, metric, attributes, value, histogram";

const pointOf = (row: Row): PointView => ({
  timeMs: Number(row["timeMs"]),
  service: String(row["service"]),
  metric: String(row["metric"]),
  attributes: JSON.parse(String(row["attributes"])) as PointView["attributes"],
  value: row["value"] === null ? null : Number(row["value"]),
  histogram: row["histogram"] === null ? null : (JSON.parse(String(row["histogram"])) as HistogramView),
});

/** This function gives the metric points of the window whose metric name matches the name, the newest first. */
export const points = (db: DatabaseSync, window: PointWindow): PointView[] =>
  db
    .prepare(`SELECT ${POINT_COLUMNS} FROM points WHERE metric GLOB ? AND time_ns >= ?${serviceFilter(window, "time_ns")} ORDER BY time_ns DESC LIMIT ?`)
    .all(globOf(window.name), sinceNs(window), ...serviceParam(window), window.limit)
    .map(pointOf);
