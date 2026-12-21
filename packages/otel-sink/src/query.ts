/**
 * The queries of the store: the slowest spans, the errors, one trace with its logs and the counts of each service.
 * Also the events, the logs, the points, the trace search and the names of each signal.
 * Each time in a result is in milliseconds since the epoch, and each duration is in milliseconds.
 */
import type { DatabaseSync } from "node:sqlite";
import { readTransaction } from "@mark1russell7/sqlite";
import type { SqlPart } from "./logql.ts";
import type { Value } from "./otlp.ts";
import { ALL_LOGS, containsOf, contextsOf, enduserFilter, jsonPathOf, LOG_COLUMNS, logsOf, serviceFilter, serviceParam, sinceNs, tracesOf, type Contexts } from "./tables.ts";

/** The attributes of the resource of a record, for example `service.name`, `service.version` and `host.name` */
export type ResourceView = { readonly [key: string]: Value };

/** The instrumentation scope of a record: the name and the version of the library that made it */
export interface ScopeView {
  readonly name: string;
  /** The version, or null when the scope has none */
  readonly version: string | null;
}

/** An event of a span at one time, for example an exception */
export interface SpanEventView {
  /** The time of the event, in milliseconds since the epoch, with the fraction of a millisecond */
  readonly timeMs: number;
  readonly name: string;
  readonly attributes: { readonly [key: string]: Value };
}

/** A link of a span to another span: the trace and the span that it links to */
export interface SpanLinkView {
  readonly traceId: string;
  readonly spanId: string;
  readonly attributes: { readonly [key: string]: Value };
}

/** A link to a span of a trace from a span: the trace and the span of the link, and the span of the trace that it links to */
export interface LinkedByView {
  /** The trace of the span with the link */
  readonly traceId: string;
  /** The span with the link */
  readonly spanId: string;
  /** The span of this trace that the link goes to */
  readonly linkedSpanId: string;
  readonly attributes: { readonly [key: string]: Value };
}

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
  /** The message of the status, or null when the span has none */
  readonly statusMessage: string | null;
  /** The attributes of the resource of the span, or null for a span from a sink before 0.4.10 */
  readonly resource: ResourceView | null;
  /** The instrumentation scope of the span, or null when it has none */
  readonly scope: ScopeView | null;
  /** The events of the span, in the order of the export */
  readonly events: readonly SpanEventView[];
  /** The links of the span to other spans */
  readonly links: readonly SpanLinkView[];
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
  /** The attributes of the resource of the record, or null for a record from a sink before 0.4.10 */
  readonly resource: ResourceView | null;
  /** The instrumentation scope of the record, or null when it has none */
  readonly scope: ScopeView | null;
}

/** The counts of the spans of one service */
export interface ServiceView {
  readonly service: string;
  readonly spans: number;
  readonly failed: number;
  /** The fraction of the spans with the status error */
  readonly errorRate: number;
  readonly slowestMs: number;
  /** The end of the newest span of the service in the window, in milliseconds since the epoch */
  readonly lastMs: number;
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

/** The most characters of a person in a person filter */
export const MAX_ENDUSER = 256;

/** The problem of a person filter: a text of 1 to `MAX_ENDUSER` characters. No person gives no problem. */
export const enduserProblems = (enduser: string | undefined): string[] =>
  enduser === undefined || (enduser !== "" && enduser.length <= MAX_ENDUSER) ? [] : [`enduser must have from 1 to ${MAX_ENDUSER} characters`];

/** The window of a query of errors, with an optional person */
export interface ErrorWindow extends Window {
  /** Only the records of this person, when it is given: the attribute `enduser.id` of the record or of its resource */
  readonly enduser?: string | undefined;
}

/** This function gives the problems of a window of errors. The receiver answers a window with problems with 400. */
export const errorWindowProblems = (window: ErrorWindow): string[] => [...windowProblems(window), ...enduserProblems(window.enduser)];

/** The severity number of OTLP from which a log record is an error */
export const ERROR_SEVERITY = 17;

const SPAN_COLUMNS = `trace_id AS traceId, span_id AS spanId, parent_id AS parentId, service, name, kind,
  start_ns / 1000000 AS startMs, (end_ns - start_ns) / 1e6 AS durationMs, status, attributes,
  status_message AS statusMessage, events, resource_id AS resourceId, scope_id AS scopeId`;
type Row = Record<string, unknown>;

/** The milliseconds of a time in nanoseconds as text, with the fraction of a millisecond */
const msOfNanos = (text: string): number => {
  const nanos = BigInt(text);
  return Number(nanos / 1_000_000n) + Number(nanos % 1_000_000n) / 1e6;
};

/** The events of a span, from the JSON text of the column `events` */
const spanEventsOf = (text: unknown): SpanEventView[] =>
  text === null || text === undefined
    ? []
    : (JSON.parse(String(text)) as { timeNs: string; name: string; attributes: SpanEventView["attributes"] }[]).map((event) => ({
        timeMs: msOfNanos(event.timeNs),
        name: event.name,
        attributes: event.attributes,
      }));

const spanOf = (row: Row, contexts: Contexts, links: ReadonlyMap<string, SpanLinkView[]>): SpanView => ({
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
  statusMessage: row["statusMessage"] === null || row["statusMessage"] === undefined ? null : String(row["statusMessage"]),
  resource: contexts.resource(row),
  scope: contexts.scope(row),
  events: spanEventsOf(row["events"]),
  links: links.get(`${String(row["traceId"])}/${String(row["spanId"])}`) ?? [],
});

/**
 * This function reads the links of the spans of one result in one query: a join of the keys of the spans with the
 * index of `span_links`. The CROSS JOIN keeps the keys as the outer loop, so each key is one lookup in the index.
 */
const linksOf = (db: DatabaseSync, rows: readonly Row[]): Map<string, SpanLinkView[]> => {
  const links = new Map<string, SpanLinkView[]>();
  if (rows.length === 0) return links;
  const keys = JSON.stringify([...new Set(rows.map((row) => `${String(row["traceId"])}/${String(row["spanId"])}`))].map((key) => key.split("/")));
  const found = db
    .prepare(
      `SELECT l.trace_id AS traceId, l.span_id AS spanId, l.linked_trace_id AS linkedTraceId, l.linked_span_id AS linkedSpanId, l.attributes AS attributes
       FROM json_each(?) k CROSS JOIN span_links l ON l.trace_id = json_extract(k.value, '$[0]') AND l.span_id = json_extract(k.value, '$[1]')
       ORDER BY l.rowid`,
    )
    .all(keys);
  for (const row of found) {
    const key = `${String(row["traceId"])}/${String(row["spanId"])}`;
    const link = { traceId: String(row["linkedTraceId"]), spanId: String(row["linkedSpanId"]), attributes: JSON.parse(String(row["attributes"])) as SpanLinkView["attributes"] };
    links.set(key, [...(links.get(key) ?? []), link]);
  }
  return links;
};

/** This function gives the spans of the rows of one result: one batched read of the resources and the scopes, and one of the links. */
const spansOf = (db: DatabaseSync, rows: readonly Row[]): SpanView[] => {
  const contexts = contextsOf(db, rows);
  const links = linksOf(db, rows);
  return rows.map((row) => spanOf(row, contexts, links));
};

/** This function gives the problems of a window. The receiver answers a window with problems with 400. */
export const windowProblems = (window: Window): string[] => {
  const problems: string[] = [];
  if (!Number.isFinite(window.sinceMs) || window.sinceMs < 0) problems.push("since must be a time in milliseconds from 0");
  if (!Number.isSafeInteger(window.limit) || window.limit < 1 || window.limit > MAX_LIMIT) problems.push(`limit must be a whole number from 1 to ${MAX_LIMIT}`);
  if (window.untilMs !== undefined && !(Number.isFinite(window.untilMs) && window.untilMs > window.sinceMs)) problems.push("until must be a time in milliseconds after since");
  return problems;
};

/** This function gives the slowest spans that start in the window, the slowest first. */
export const slowest = (db: DatabaseSync, window: Window): SpanView[] =>
  readTransaction(db, () =>
    spansOf(
      db,
      db
        .prepare(`SELECT ${SPAN_COLUMNS} FROM spans WHERE start_ns >= ?${serviceFilter(window)} ORDER BY end_ns - start_ns DESC LIMIT ?`)
        .all(sinceNs(window), ...serviceParam(window), window.limit),
    ),
  );

/**
 * This function gives the spans with the status error and the error logs of the window, the newest first. With a person
 * (`window.enduser`), it gives only the records of that person.
 */
export const errors = (db: DatabaseSync, window: ErrorWindow): { readonly spans: SpanView[]; readonly logs: LogView[] } => {
  const person = enduserFilter(window.enduser);
  return readTransaction(db, () => ({
    spans: spansOf(
      db,
      db
        .prepare(`SELECT ${SPAN_COLUMNS} FROM spans WHERE status = 2 AND start_ns >= ?${serviceFilter(window)}${person.sql} ORDER BY start_ns DESC LIMIT ?`)
        .all(sinceNs(window), ...serviceParam(window), ...person.params, window.limit),
    ),
    logs: logsOf(
      db,
      db
        .prepare(
          `SELECT ${LOG_COLUMNS} FROM ${ALL_LOGS} WHERE severity >= ${ERROR_SEVERITY} AND time_ns >= ?${serviceFilter(window, "time_ns")}${person.sql} ORDER BY time_ns DESC LIMIT ?`,
        )
        .all(sinceNs(window), ...serviceParam(window), ...person.params, window.limit),
    ),
  }));
};

/** The pattern of a trace id: 32 hex digits */
export const TRACE_ID: RegExp = /^[0-9a-f]{32}$/;

/** One trace in a result: its spans, its logs, and the links to its spans from other spans */
export interface TraceDetail {
  readonly spans: SpanView[];
  readonly logs: LogView[];
  /** The links to the spans of this trace, from the spans of each trace (also this one), in the order of their arrival */
  readonly linkedBy: LinkedByView[];
}

/**
 * This function gives the spans and the logs of one trace, in the order of their times. It also gives the links to
 * its spans, from the index of the linked ids. Thus a page can open the traces that link to this one.
 */
export const trace = (db: DatabaseSync, traceId: string): TraceDetail => {
  const id = traceId.toLowerCase();
  return readTransaction(db, () => ({
    spans: spansOf(db, db.prepare(`SELECT ${SPAN_COLUMNS} FROM spans WHERE trace_id = ? ORDER BY start_ns LIMIT ${MAX_LIMIT}`).all(id)),
    logs: logsOf(db, db.prepare(`SELECT ${LOG_COLUMNS} FROM ${ALL_LOGS} WHERE trace_id = ? ORDER BY time_ns LIMIT ${MAX_LIMIT}`).all(id)),
    linkedBy: db
      .prepare(
        `SELECT trace_id AS traceId, span_id AS spanId, linked_span_id AS linkedSpanId, attributes FROM span_links
         WHERE linked_trace_id = ? ORDER BY rowid LIMIT ${MAX_LIMIT}`,
      )
      .all(id)
      .map((row) => ({
        traceId: String(row["traceId"]),
        spanId: String(row["spanId"]),
        linkedSpanId: String(row["linkedSpanId"]),
        attributes: JSON.parse(String(row["attributes"])) as LinkedByView["attributes"],
      })),
  }));
};

/**
 * This function gives the counts of the spans of each service in the window, the most failed spans first. Each row
 * also gives the end of the newest span of the service, so that a reader can see a stale service.
 */
export const services = (db: DatabaseSync, window: Window): ServiceView[] =>
  db
    .prepare(
      `SELECT service, COUNT(*) AS spans, SUM(status = 2) AS failed, MAX(end_ns - start_ns) / 1e6 AS slowestMs, MAX(end_ns) / 1000000 AS lastMs
       FROM spans WHERE start_ns >= ?${serviceFilter(window)} GROUP BY service ORDER BY failed DESC, spans DESC LIMIT ?`,
    )
    .all(sinceNs(window), ...serviceParam(window), window.limit)
    .map((row) => {
      const spans = Number(row["spans"]);
      const failed = Number(row["failed"]);
      return {
        service: String(row["service"]),
        spans,
        failed,
        errorRate: spans === 0 ? 0 : failed / spans,
        slowestMs: Number(row["slowestMs"]),
        lastMs: Number(row["lastMs"]),
      };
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
    return readTransaction(db, () => logsOf(db, db.prepare(`SELECT ${LOG_COLUMNS} FROM ${ALL_LOGS} WHERE ${where} ORDER BY time_ns DESC LIMIT ?`).all(...params, window.limit)));
  // With one MAX() in the select, SQLite takes the other columns from the row of the maximum: the newest event of each group.
  // The maximum is in milliseconds, because a time in nanoseconds is past the safe integers of JavaScript.
  const distinct = window.distinct;
  return readTransaction(db, () =>
    logsOf(
      db,
      db
        .prepare(
          `SELECT ${LOG_COLUMNS}, MAX(time_ns) / 1000000 AS newest FROM ${ALL_LOGS} WHERE ${where}
           GROUP BY event_name, json_extract(attributes, ?) ORDER BY newest DESC LIMIT ?`,
        )
        .all(...params, jsonPathOf(distinct), window.limit),
    ),
  );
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
  const filter = logFilter(window);
  return readTransaction(db, () =>
    logsOf(db, db.prepare(`SELECT ${LOG_COLUMNS} FROM ${ALL_LOGS} WHERE ${filter.sql} ORDER BY time_ns DESC LIMIT ?`).all(...filter.params, window.limit)),
  );
};

/**
 * This function gives the filter of a query of logs: the SQL after WHERE, and its parameters. It reads the columns
 * `time_ns`, `severity`, `body` and `service`. The logs and the pages of logs use it.
 */
export const logFilter = (window: LogWindow): SqlPart => ({
  sql: `time_ns >= ?${window.severity === undefined ? "" : " AND severity >= ?"}${window.text === undefined ? "" : " AND body LIKE ? ESCAPE '\\'"}${serviceFilter(window, "time_ns")}`,
  params: [
    sinceNs(window),
    ...(window.severity === undefined ? [] : [window.severity]),
    ...(window.text === undefined ? [] : [containsOf(window.text)]),
    ...serviceParam(window),
  ],
});

/** The count and the buckets of a histogram point */
export interface HistogramView {
  readonly count: number;
  readonly explicitBounds: readonly number[];
  readonly bucketCounts: readonly number[];
}

/** A sample measurement of a metric point, with the span that was active at the measurement */
export interface ExemplarView {
  readonly timeMs: number;
  /** The measured value, or null when the sender gave none */
  readonly value: number | null;
  readonly traceId: string;
  readonly spanId: string | null;
  /** The attributes of the measurement that are not on the point */
  readonly attributes: { readonly [key: string]: Value };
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
  /** The exemplars of the point, in the order of the export. A point with none has no such field. */
  readonly exemplars?: readonly ExemplarView[];
  /** The attributes of the resource of the point, or null for a point from a sink before 0.4.10 */
  readonly resource: ResourceView | null;
  /** The instrumentation scope of the point, or null when it has none */
  readonly scope: ScopeView | null;
}

/** The window and the names of a query of metric points */
export interface PointWindow extends Window {
  /** The metric names: one name, or a prefix with a last `*`, for example `netdiag.*` */
  readonly name: string;
}

/** This function gives the problems of a window of metric points. The receiver answers a window with problems with 400. */
export const pointWindowProblems = (window: PointWindow): string[] => [...windowProblems(window), ...patternProblems(window.name, "a metric name")];

const POINT_COLUMNS = "time_ns / 1000000 AS timeMs, service, metric, attributes, value, histogram, exemplars, resource_id AS resourceId, scope_id AS scopeId";

/** The exemplars of the column of a point, with each time in milliseconds */
const exemplarViews = (json: string): ExemplarView[] =>
  (JSON.parse(json) as (Omit<ExemplarView, "timeMs"> & { readonly timeNs: string })[]).map(({ timeNs, ...exemplar }) => ({
    timeMs: Number(BigInt(timeNs) / 1_000_000n),
    ...exemplar,
  }));

const pointOf = (row: Row, contexts: Contexts): PointView => ({
  timeMs: Number(row["timeMs"]),
  service: String(row["service"]),
  metric: String(row["metric"]),
  attributes: JSON.parse(String(row["attributes"])) as PointView["attributes"],
  value: row["value"] === null ? null : Number(row["value"]),
  histogram: row["histogram"] === null ? null : (JSON.parse(String(row["histogram"])) as HistogramView),
  ...(row["exemplars"] === null ? {} : { exemplars: exemplarViews(String(row["exemplars"])) }),
  resource: contexts.resource(row),
  scope: contexts.scope(row),
});

/** This function gives the metric points of the window whose metric name matches the name, the newest first. */
export const points = (db: DatabaseSync, window: PointWindow): PointView[] =>
  readTransaction(db, () => {
    const rows = db
      .prepare(`SELECT ${POINT_COLUMNS} FROM points WHERE metric GLOB ? AND time_ns >= ?${serviceFilter(window, "time_ns")} ORDER BY time_ns DESC LIMIT ?`)
      .all(globOf(window.name), sinceNs(window), ...serviceParam(window), window.limit);
    const contexts = contextsOf(db, rows);
    return rows.map((row) => pointOf(row, contexts));
  });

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
  /** The persons of the spans (`enduser.id` of the span, else of its resource), in the order of their ids. A trace with no person has none. */
  readonly endusers: readonly string[];
}

/** The window and the span filters of a trace search. A trace is in the result when one of its spans matches each filter. */
export interface TraceWindow extends Window {
  /** The span names: one name, or a prefix with a last `*`, when it is given */
  readonly name?: string | undefined;
  /** The least duration of the span in milliseconds, when it is given */
  readonly minMs?: number | undefined;
  /** The status code of OTLP of the span (0 unset, 1 ok, 2 error), when it is given */
  readonly status?: number | undefined;
  /** The person of the span (`enduser.id` of the span or of its resource), when it is given */
  readonly enduser?: string | undefined;
}

/** This function gives the problems of a trace search. The receiver answers a search with problems with 400. */
export const traceWindowProblems = (window: TraceWindow): string[] => {
  const problems = windowProblems(window);
  if (window.name !== undefined) problems.push(...patternProblems(window.name, "a span name"));
  if (window.minMs !== undefined && !(Number.isFinite(window.minMs) && window.minMs >= 0)) problems.push("minMs must be a duration in milliseconds from 0");
  if (window.status !== undefined && ![0, 1, 2].includes(window.status)) problems.push("status must be a status code of OTLP: 0, 1 or 2");
  problems.push(...enduserProblems(window.enduser));
  return problems;
};

/**
 * This function gives the walk of a trace search: the trace id of each span in the window that matches each filter, from
 * the newest start. The walk reads the time index (`spans_start`, or `spans_service_start` with a service), so a search
 * that stops after a few traces reads a few rows, for each size of the window and of the table.
 */
export const traceWalk = (window: TraceWindow): SqlPart => {
  const filter = traceFilter(window);
  return { sql: `SELECT trace_id FROM spans WHERE ${filter.sql} ORDER BY start_ns DESC`, params: filter.params };
};

/**
 * This function gives the filter of a trace search: the SQL after WHERE, and its parameters. A span matches when it
 * starts in the window and matches each filter. The walk and the pages of traces use it.
 */
export const traceFilter = (window: TraceWindow): SqlPart => {
  const person = enduserFilter(window.enduser);
  const filters = [
    window.name === undefined ? "" : " AND name GLOB ?",
    window.minMs === undefined ? "" : " AND end_ns - start_ns >= ?",
    window.status === undefined ? "" : " AND status = ?",
    person.sql,
  ].join("");
  const params = [
    ...(window.name === undefined ? [] : [globOf(window.name)]),
    ...(window.minMs === undefined ? [] : [BigInt(Math.ceil(window.minMs * 1_000_000))]),
    ...(window.status === undefined ? [] : [window.status]),
    ...person.params,
  ];
  return { sql: `start_ns >= ?${filters}${serviceFilter(window)}`, params: [sinceNs(window), ...params, ...serviceParam(window)] };
};

/**
 * This function gives the ids of the newest traces of the window that have a span that matches each filter, the newest
 * first. The order is the order of the newest matching span of each trace. The walk stops at `window.limit` traces.
 */
export const newestTraceIds = (db: DatabaseSync, window: TraceWindow): string[] => {
  const walk = traceWalk(window);
  const ids = new Set<string>();
  for (const row of db.prepare(walk.sql).iterate(...walk.params)) {
    ids.add(String(row["trace_id"]));
    if (ids.size >= window.limit) break;
  }
  return [...ids];
};

/**
 * This function gives the traces with a span in the window that matches each filter, the newest first. Each trace has
 * its root span, its time, its counts and its services, from all its spans.
 */
export const traceSearch = (db: DatabaseSync, window: TraceWindow): TraceView[] => readTransaction(db, () => tracesOf(db, newestTraceIds(db, window)));

/**
 * The signals of a query of names. The signal `labels` gives the attribute keys of the log records and the events. With
 * a `label`, it gives the values of that key.
 */
export const NAME_SIGNALS = ["metrics", "spans", "events", "labels"] as const;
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
  /**
   * The unit of a metric in the form of UCUM, for example `s` or `By`. A span, an event and a metric with no unit have
   * none. When the points of a metric have more than one unit, the unit is the last of them in the order of the text.
   */
  readonly unit?: string;
}

/** The window and the signal of a query of names */
export interface NameWindow extends Window {
  readonly signal: string;
  /**
   * With the signal `labels`, an attribute key. Then the query gives the values of the key, as text. The key
   * `service` (`SERVICE_LABEL`) gives the services of the records.
   */
  readonly label?: string | undefined;
}

/** The label of a query of names that gives the services of the log records, as the LogQL label `service` does */
export const SERVICE_LABEL = "service";

/** This function gives the problems of a query of names. The receiver answers a query with problems with 400. */
export const nameWindowProblems = (window: NameWindow): string[] => [
  ...windowProblems(window),
  ...((NAME_SIGNALS as readonly string[]).includes(window.signal) ? [] : [`of must be one of ${NAME_SIGNALS.join(", ")}`]),
  ...(window.label === undefined
    ? []
    : window.signal !== "labels"
      ? ["label needs of=labels"]
      : window.label.length === 0 || window.label.length > MAX_TEXT
        ? [`label must have 1 to ${MAX_TEXT} characters`]
        : []),
];

/** The table, the name column, the time column and the unit column of each signal of a query of names, other than `labels` */
const NAME_SOURCES: Readonly<Record<Exclude<NameSignal, "labels">, { readonly from: string; readonly name: string; readonly time: string; readonly unit: string }>> = {
  metrics: { from: "points", name: "metric", time: "time_ns", unit: "MAX(unit)" },
  spans: { from: "spans", name: "name", time: "start_ns", unit: "NULL" },
  events: { from: ALL_LOGS, name: "event_name", time: "time_ns", unit: "NULL" },
};

/**
 * This function gives the statement of a query of names. The unary `+` before the name column in GROUP BY and ORDER BY
 * stops SQLite from grouping with the index of the names (for example `points_metric_time`). That index walks each row of
 * the table, in or out of the window. Thus the statement reads the window from the time index.
 */
export const namesQuery = (window: NameWindow): SqlPart => {
  if (window.signal === "labels") return labelsQuery(window);
  const source = NAME_SOURCES[window.signal as Exclude<NameSignal, "labels">];
  return {
    sql: `SELECT ${source.name} AS name, COUNT(*) AS count, MAX(${source.time}) / 1000000 AS lastMs, json_group_array(DISTINCT service) AS services, ${source.unit} AS unit
       FROM ${source.from} WHERE ${source.name} IS NOT NULL AND ${source.time} >= ?${serviceFilter(window, source.time)}
       GROUP BY +${source.name} ORDER BY +${source.name} LIMIT ?`,
    params: [sinceNs(window), ...serviceParam(window), window.limit],
  };
};

/**
 * The text of an attribute value of `json_each`, as the LogQL label of the value reads it: `true` and `false` for a
 * boolean, and the text of the JSON for another value.
 */
const LABEL_TEXT = "CASE j.type WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' ELSE CAST(j.value AS TEXT) END";

/**
 * This function gives the statement of a query of labels: the attribute keys of the log records and the events of the
 * window, or the values of the key `window.label`. The label `service` gives the services of the records. The statement
 * reads each record of the window, and each of its attributes. An attribute with the value null has no label value.
 */
export const labelsQuery = (window: NameWindow): SqlPart => {
  const tail = { sql: `l.time_ns >= ?${serviceFilter(window, "time_ns")}`, params: [sinceNs(window), ...serviceParam(window)] };
  const columns = "COUNT(*) AS count, MAX(l.time_ns) / 1000000 AS lastMs, json_group_array(DISTINCT l.service) AS services";
  if (window.label === SERVICE_LABEL) {
    return {
      sql: `SELECT l.service AS name, ${columns} FROM ${ALL_LOGS} AS l WHERE ${tail.sql} GROUP BY l.service ORDER BY l.service LIMIT ?`,
      params: [...tail.params, window.limit],
    };
  }
  if (window.label !== undefined) {
    return {
      sql: `SELECT ${LABEL_TEXT} AS name, ${columns} FROM ${ALL_LOGS} AS l, json_each(l.attributes) AS j
       WHERE j.key = ? AND j.type != 'null' AND ${tail.sql} GROUP BY 1 ORDER BY 1 LIMIT ?`,
      params: [window.label, ...tail.params, window.limit],
    };
  }
  return {
    sql: `SELECT j.key AS name, ${columns} FROM ${ALL_LOGS} AS l, json_each(l.attributes) AS j WHERE ${tail.sql} GROUP BY j.key ORDER BY j.key LIMIT ?`,
    params: [...tail.params, window.limit],
  };
};

/**
 * This function gives the names of the metrics, the spans or the events of the window, in the order of the names. Each
 * name has its count, its newest time and its services. A page shows them in a picker. The signal `labels` gives the
 * attribute keys of the log records, or the values of one key (`labelsQuery`). A label browser shows them.
 */
export const names = (db: DatabaseSync, window: NameWindow): NameView[] => {
  const query = namesQuery(window);
  return db
    .prepare(query.sql)
    .all(...query.params)
    .map((row) => ({
      name: String(row["name"]),
      count: Number(row["count"]),
      lastMs: Number(row["lastMs"]),
      services: (JSON.parse(String(row["services"])) as string[]).sort(),
      ...(typeof row["unit"] === "string" && row["unit"] !== "" ? { unit: row["unit"] } : {}),
    }));
};
