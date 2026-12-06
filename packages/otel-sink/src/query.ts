/**
 * The queries of the store: the slowest spans, the errors, one trace with its logs and the counts of each service.
 * Also the events, the logs, the points, the trace search and the names of each signal.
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

/** The window, the severity and the text of a query of logs */
export interface LogWindow extends Window {
  /** Only the log records from this severity number, when it is given */
  readonly severity?: number | undefined;
  /** Only the log records whose body contains this text, when it is given. Case is ignored for the letters A to Z. */
  readonly text?: string | undefined;
}

/** The most characters of the text of a log search */
export const MAX_TEXT = 200;

/** The LIKE pattern of a text: each character of LIKE in the text is a literal, with the escape character `\` */
const containsOf = (text: string): string => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** This function gives the problems of a window of logs. The receiver answers a window with problems with 400. */
export const logWindowProblems = (window: LogWindow): string[] => {
  const problems = windowProblems(window);
  if (window.severity !== undefined && !(Number.isSafeInteger(window.severity) && window.severity >= 1 && window.severity <= 24))
    problems.push("severity must be a severity number of OTLP from 1 to 24");
  if (window.text !== undefined && (window.text === "" || window.text.length > MAX_TEXT)) problems.push(`text must have from 1 to ${MAX_TEXT} characters`);
  return problems;
};

/**
 * This function gives the log records of the window, the newest first: the logs and the events of the event rules. With
 * `severity`, it gives only the records from that severity number. With `text`, it gives only the records whose body
 * contains the text. The text search reads each body of the window: it has no index.
 */
export const logs = (db: DatabaseSync, window: LogWindow): LogView[] => {
  const severity = window.severity === undefined ? "" : " AND severity >= ?";
  const text = window.text === undefined ? "" : " AND body LIKE ? ESCAPE '\\'";
  return db
    .prepare(`SELECT ${LOG_COLUMNS} FROM ${ALL_LOGS} WHERE time_ns >= ?${severity}${text}${serviceFilter(window, "time_ns")} ORDER BY time_ns DESC LIMIT ?`)
    .all(
      sinceNs(window),
      ...(window.severity === undefined ? [] : [window.severity]),
      ...(window.text === undefined ? [] : [containsOf(window.text)]),
      ...serviceParam(window),
      window.limit,
    )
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

/** A trace in the result of a trace search */
export interface TraceView {
  readonly traceId: string;
  /** The service of the root span: the span with no parent, or else the first span */
  readonly service: string;
  /** The name of the root span */
  readonly name: string;
  /** The start of the first span */
  readonly startMs: number;
  /** The time from the start of the first span to the end of the last span */
  readonly durationMs: number;
  readonly spans: number;
  /** The count of the spans with the status error */
  readonly failed: number;
  /** The services of the spans, in the order of their names */
  readonly services: readonly string[];
}

/** The window and the span filters of a trace search. A trace is in the result when one of its spans matches each filter. */
export interface TraceWindow extends Window {
  /** The span names: one name, or a prefix with a last `*`, when it is given */
  readonly name?: string | undefined;
  /** The least duration of the span in milliseconds, when it is given */
  readonly minMs?: number | undefined;
  /** The status code of OTLP of the span (0 unset, 1 ok, 2 error), when it is given */
  readonly status?: number | undefined;
}

/** This function gives the problems of a trace search. The receiver answers a search with problems with 400. */
export const traceWindowProblems = (window: TraceWindow): string[] => {
  const problems = windowProblems(window);
  if (window.name !== undefined) problems.push(...patternProblems(window.name, "a span name"));
  if (window.minMs !== undefined && !(Number.isFinite(window.minMs) && window.minMs >= 0)) problems.push("minMs must be a duration in milliseconds from 0");
  if (window.status !== undefined && ![0, 1, 2].includes(window.status)) problems.push("status must be a status code of OTLP: 0, 1 or 2");
  return problems;
};

/**
 * This function gives the traces with a span in the window that matches each filter, the newest first. Each trace has
 * its root span, its time, its counts and its services, from all its spans.
 */
export const traceSearch = (db: DatabaseSync, window: TraceWindow): TraceView[] => {
  const filters = [
    window.name === undefined ? "" : " AND name GLOB ?",
    window.minMs === undefined ? "" : " AND end_ns - start_ns >= ?",
    window.status === undefined ? "" : " AND status = ?",
  ].join("");
  const params = [
    ...(window.name === undefined ? [] : [globOf(window.name)]),
    ...(window.minMs === undefined ? [] : [BigInt(Math.ceil(window.minMs * 1_000_000))]),
    ...(window.status === undefined ? [] : [window.status]),
  ];
  // The root span sorts first: no parent, then the earliest start.
  const root = (column: string): string =>
    `(SELECT ${column} FROM spans r WHERE r.trace_id = t.trace_id ORDER BY r.parent_id IS NOT NULL, r.start_ns LIMIT 1)`;
  return db
    .prepare(
      `SELECT t.trace_id AS traceId, ${root("service")} AS service, ${root("name")} AS name, MIN(t.start_ns) / 1000000 AS startMs,
         (MAX(t.end_ns) - MIN(t.start_ns)) / 1e6 AS durationMs, COUNT(*) AS spans, SUM(t.status = 2) AS failed,
         json_group_array(DISTINCT t.service) AS services
       FROM spans t WHERE t.trace_id IN (
         SELECT trace_id FROM spans WHERE start_ns >= ?${filters}${serviceFilter(window)} GROUP BY trace_id ORDER BY MAX(start_ns) DESC LIMIT ?)
       GROUP BY t.trace_id ORDER BY startMs DESC`,
    )
    .all(sinceNs(window), ...params, ...serviceParam(window), window.limit)
    .map((row) => ({
      traceId: String(row["traceId"]),
      service: String(row["service"]),
      name: String(row["name"]),
      startMs: Number(row["startMs"]),
      durationMs: Number(row["durationMs"]),
      spans: Number(row["spans"]),
      failed: Number(row["failed"]),
      services: (JSON.parse(String(row["services"])) as string[]).sort(),
    }));
};

/** The signals of a query of names */
export const NAME_SIGNALS = ["metrics", "spans", "events"] as const;
/** A signal of a query of names */
export type NameSignal = (typeof NAME_SIGNALS)[number];

/** A name in the result of a query of names */
export interface NameView {
  readonly name: string;
  /** The count of the rows with the name in the window */
  readonly count: number;
  /** The time of the newest row with the name */
  readonly lastMs: number;
  /** The services of the rows, in the order of their names */
  readonly services: readonly string[];
}

/** The window and the signal of a query of names */
export interface NameWindow extends Window {
  readonly signal: string;
}

/** This function gives the problems of a query of names. The receiver answers a query with problems with 400. */
export const nameWindowProblems = (window: NameWindow): string[] => [
  ...windowProblems(window),
  ...((NAME_SIGNALS as readonly string[]).includes(window.signal) ? [] : [`of must be one of ${NAME_SIGNALS.join(", ")}`]),
];

/** The table, the name column and the time column of each signal of a query of names */
const NAME_SOURCES: Readonly<Record<NameSignal, { readonly from: string; readonly name: string; readonly time: string }>> = {
  metrics: { from: "points", name: "metric", time: "time_ns" },
  spans: { from: "spans", name: "name", time: "start_ns" },
  events: { from: ALL_LOGS, name: "event_name", time: "time_ns" },
};

/**
 * This function gives the names of the metrics, the spans or the events of the window, in the order of the names. Each
 * name has its count, its newest time and its services. A page shows them in a picker.
 */
export const names = (db: DatabaseSync, window: NameWindow): NameView[] => {
  const source = NAME_SOURCES[window.signal as NameSignal];
  return db
    .prepare(
      `SELECT ${source.name} AS name, COUNT(*) AS count, MAX(${source.time}) / 1000000 AS lastMs, json_group_array(DISTINCT service) AS services
       FROM ${source.from} WHERE ${source.name} IS NOT NULL AND ${source.time} >= ?${serviceFilter(window, source.time)}
       GROUP BY ${source.name} ORDER BY ${source.name} LIMIT ?`,
    )
    .all(sinceNs(window), ...serviceParam(window), window.limit)
    .map((row) => ({
      name: String(row["name"]),
      count: Number(row["count"]),
      lastMs: Number(row["lastMs"]),
      services: (JSON.parse(String(row["services"])) as string[]).sort(),
    }));
};
