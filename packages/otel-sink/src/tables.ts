/**
 * The SQL of the tables that two or more query modules read, and the span and the log record of a row. Also the helpers that the
 * LogQL and PromQL modules share. This module is not part of the public API.
 */
import type { DatabaseSync } from "node:sqlite";
import { RE2JS } from "re2js";
import { idOfText, idText } from "./ids.ts";
import type { LogView, ResourceView, ScopeView, SpanEventView, SpanLinkView, SpanView, TraceView, Window } from "./query.ts";

/** This function gives the nanoseconds of a time in milliseconds, as an integer. */
export const nanosOf = (ms: number): bigint => BigInt(Math.floor(ms)) * 1_000_000n;

/** The start of a window, in nanoseconds */
export const sinceNs = (window: Window): bigint => nanosOf(window.sinceMs);

/** The filter of the service and of the end of the window, after the filter of the start. `column` is the column of the time. */
export const serviceFilter = (window: Window, column = "start_ns"): string =>
  (window.service === undefined ? "" : " AND service = ?") + (window.untilMs === undefined ? "" : ` AND ${column} < ?`);

/** The parameters of `serviceFilter`, in the order of its filters */
export const serviceParam = (window: Window): (string | bigint)[] => [
  ...(window.service === undefined ? [] : [window.service]),
  ...(window.untilMs === undefined ? [] : [nanosOf(window.untilMs)]),
];

/**
 * This function gives the JSON path of an attribute key in a JSON object of SQLite: `$."key"`. Each read of the sink
 * uses it, thus the sink has one rule for the quotes: the label is the key as `JSON.stringify` writes it. A dot is a
 * part of the key, and a key with a backslash selects itself. An older SQLite, for example 3.46, cannot read a `"` in
 * a label. There the path of a key with a `"` selects nothing. SQLite ends a label at U+0000, thus no path can name
 * a key with that character.
 */
export const jsonPathOf = (key: string): string => `$.${JSON.stringify(key)}`;

/** The problem of a name pattern: one name, or a prefix with a last `*` */
export const patternProblems = (name: string, kind: string): string[] =>
  name === "" || name.slice(0, -1).includes("*") ? [`name must be ${kind}, or a prefix with a last *`] : [];

/** The GLOB pattern of an event name pattern: each character of GLOB in the name is a literal, and a last `*` matches the rest */
export const globOf = (name: string): string => {
  const prefix = name.endsWith("*");
  const literal = (prefix ? name.slice(0, -1) : name).replace(/[*?[]/g, (c) => `[${c}]`);
  return prefix ? `${literal}*` : literal;
};

/** The LIKE pattern of a text: each character of LIKE in the text is a literal, with the escape character `\` */
export const containsOf = (text: string): string => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** The count of the points of a series from `sinceMs` to `endMs`, at each step */
export const pointCount = (sinceMs: number, endMs: number, stepMs: number): number => (endMs < sinceMs ? 0 : Math.floor((endMs - sinceMs) / stepMs) + 1);

/** The default step: approximately 100 points from `sinceMs` to `endMs`, and 1 s at least */
export const defaultStepMs = (sinceMs: number, endMs: number): number => Math.max(1000, Math.ceil((endMs - sinceMs) / 100));

/**
 * The compiled regular expressions, by pattern. RE2 matches in a time linear in the text, with no backtracking. Thus a
 * hostile pattern, for example `(a+)+$`, cannot stop the process. LogQL and PromQL also use the syntax of RE2.
 */
const compiled = new Map<string, RE2JS>();
const MAX_COMPILED = 64;

/**
 * This function compiles a pattern of RE2. When it cannot, it gives the problem as text. These are the problems: the
 * pattern has more than `maxLength` characters, the pattern is not valid, or its program has too many instructions.
 */
export const re2Of = (pattern: string, maxLength: number, maxProgram: number): RE2JS | string => {
  const known = compiled.get(pattern);
  if (known !== undefined) return known;
  if (pattern.length > maxLength) return `a regular expression must have at most ${maxLength} characters`;
  let re: RE2JS;
  try {
    re = RE2JS.compile(pattern);
  } catch (error) {
    return `the regular expression is not valid: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (re.programSize() > maxProgram) return `the regular expression is too large: at most ${maxProgram} RE2 instructions`;
  if (compiled.size >= MAX_COMPILED) compiled.delete(compiled.keys().next().value!);
  compiled.set(pattern, re);
  return re;
};

/** The log records of the two tables: the logs, and the events that an event rule keeps */
export const ALL_LOGS =
  "(SELECT time_ns, service, severity, body, trace_id, span_id, attributes, event_name, resource_id, scope_id FROM logs UNION ALL SELECT time_ns, service, severity, body, trace_id, span_id, attributes, event_name, resource_id, scope_id FROM events)";

/** The columns of a log record in a result. `logsOf` reads them. */
export const LOG_COLUMNS: string =
  `time_ns / 1000000 AS timeMs, service, severity, body, ${idText("trace_id")} AS traceId, ${idText("span_id")} AS spanId, attributes, event_name AS eventName, resource_id AS resourceId, scope_id AS scopeId`;

type Row = Record<string, unknown>;

/** The resource and the scope of the rows of one result, by their ids */
export interface Contexts {
  /** The attributes of the resource of a row, or null when the row has no resource */
  resource(row: Row): ResourceView | null;
  /** The scope of a row, or null when the row has no scope */
  scope(row: Row): ScopeView | null;
}

const idsOf = (rows: readonly Row[], column: string): string => JSON.stringify([...new Set(rows.map((row) => row[column]).filter((id) => id !== null && id !== undefined).map(Number))]);

/**
 * This function reads the resources and the scopes of the rows of one result, with the columns `resourceId` and
 * `scopeId`. It makes one query for the resources and one for the scopes, not one for each row. Each resource of the
 * result is one object, parsed once.
 */
export const contextsOf = (db: DatabaseSync, rows: readonly Row[]): Contexts => {
  const resources = new Map<number, ResourceView>();
  const scopes = new Map<number, ScopeView>();
  const resourceIds = idsOf(rows, "resourceId");
  if (resourceIds !== "[]")
    for (const row of db.prepare("SELECT id, attributes FROM resources WHERE id IN (SELECT value FROM json_each(?))").all(resourceIds))
      resources.set(Number(row["id"]), JSON.parse(String(row["attributes"])) as ResourceView);
  const scopeIds = idsOf(rows, "scopeId");
  if (scopeIds !== "[]")
    for (const row of db.prepare("SELECT id, name, version FROM scopes WHERE id IN (SELECT value FROM json_each(?))").all(scopeIds))
      scopes.set(Number(row["id"]), { name: String(row["name"]), version: row["version"] === "" ? null : String(row["version"]) });
  const of = <T>(map: Map<number, T>, id: unknown): T | null => (id === null || id === undefined ? null : (map.get(Number(id)) ?? null));
  return { resource: (row) => of(resources, row["resourceId"]), scope: (row) => of(scopes, row["scopeId"]) };
};

/** This function gives the log record of a row with the columns `LOG_COLUMNS`, with its resource and its scope. */
export const logOf = (row: Row, contexts: Contexts): LogView => ({
  timeMs: Number(row["timeMs"]),
  service: String(row["service"]),
  severity: row["severity"] === null ? null : Number(row["severity"]),
  body: row["body"] === null ? null : String(row["body"]),
  traceId: row["traceId"] === null ? null : String(row["traceId"]),
  spanId: row["spanId"] === null ? null : String(row["spanId"]),
  attributes: JSON.parse(String(row["attributes"])) as LogView["attributes"],
  eventName: row["eventName"] === null ? null : String(row["eventName"]),
  resource: contexts.resource(row),
  scope: contexts.scope(row),
});

/** This function gives the log records of the rows of one result, with the resources and the scopes of one batched read. */
export const logsOf = (db: DatabaseSync, rows: readonly Row[]): LogView[] => {
  const contexts = contextsOf(db, rows);
  return rows.map((row) => logOf(row, contexts));
};

/** The SQL of a filter that cuts the spans of hidden services, and its parameters. No hidden service gives no filter. */
export const hiddenFilter = (hidden: readonly string[], column = "service"): { readonly sql: string; readonly params: string[] } =>
  hidden.length === 0 ? { sql: "", params: [] } : { sql: ` AND ${column} NOT IN (SELECT value FROM json_each(?))`, params: [JSON.stringify(hidden)] };

/** The JSON path of the person of a record in its attributes and in the attributes of its resource: `enduser.id` of the semantic conventions */
const ENDUSER_PATH = jsonPathOf("enduser.id");

/**
 * This function gives the SQL of the person filter, and its parameters. A row matches when the attribute `enduser.id` of the row
 * or of its resource is `enduser`. The row needs the columns `attributes` and `resource_id`. No person gives no filter.
 */
export const enduserFilter = (enduser: string | undefined): { readonly sql: string; readonly params: string[] } =>
  enduser === undefined
    ? { sql: "", params: [] }
    : {
        sql: ` AND (json_extract(attributes, '${ENDUSER_PATH}') = ? OR resource_id IN (SELECT id FROM resources WHERE json_extract(attributes, '${ENDUSER_PATH}') = ?))`,
        params: [enduser, enduser],
      };

/** This function gives the texts of a JSON list of values, with no null, no other type and no repeat, in their order. */
const textsOf = (json: unknown): string[] => [...new Set((JSON.parse(String(json)) as unknown[]).filter((value): value is string => typeof value === "string"))];

/**
 * This function gives the view of each trace of the ids, the newest first. The spans of the services of `hidden` are
 * not in the view: not in the counts, not in the services, not in the persons and not the root. A trace with only hidden spans has no view.
 * The persons of a trace are the values of `enduser.id` of its spans, from the span or else from its resource.
 */
export const tracesOf = (db: DatabaseSync, ids: readonly string[], hidden: readonly string[] = []): TraceView[] => {
  if (ids.length === 0) return [];
  const rootCut = hiddenFilter(hidden, "r.service");
  const cut = hiddenFilter(hidden, "t.service");
  // The root span sorts first: no parent, then the earliest start.
  const root = (column: string): string =>
    `(SELECT ${column} FROM spans r WHERE r.trace_id = t.trace_id${rootCut.sql} ORDER BY r.parent_id IS NOT NULL, r.start_ns LIMIT 1)`;
  return db
    .prepare(
      `SELECT ${idText("t.trace_id")} AS traceId, ${root("service")} AS service, ${root("name")} AS name, MIN(t.start_ns) / 1000000 AS startMs,
         (MAX(t.end_ns) - MIN(t.start_ns)) / 1e6 AS durationMs, COUNT(*) AS spans, SUM(t.status = 2) AS failed,
         json_group_array(DISTINCT t.service) AS services,
         json_group_array(DISTINCT COALESCE(json_extract(t.attributes, '${ENDUSER_PATH}'), json_extract(rs.attributes, '${ENDUSER_PATH}'))) AS endusers
       FROM spans t LEFT JOIN resources rs ON rs.id = t.resource_id WHERE t.trace_id IN (SELECT ${idOfText("value")} FROM json_each(?))${cut.sql}
       GROUP BY t.trace_id ORDER BY startMs DESC`,
    )
    .all(...rootCut.params, ...rootCut.params, JSON.stringify(ids), ...cut.params)
    .map((row) => ({
      traceId: String(row["traceId"]),
      service: String(row["service"]),
      name: String(row["name"]),
      startMs: Number(row["startMs"]),
      durationMs: Number(row["durationMs"]),
      spans: Number(row["spans"]),
      failed: Number(row["failed"]),
      services: (JSON.parse(String(row["services"])) as string[]).sort(),
      endusers: textsOf(row["endusers"]).sort(),
    }));
};

/** The columns of a span, as `spansOf` reads them */
export const SPAN_COLUMNS: string = `${idText("trace_id")} AS traceId, ${idText("span_id")} AS spanId, ${idText("parent_id")} AS parentId, service, name, kind,
  start_ns / 1000000 AS startMs, (end_ns - start_ns) / 1e6 AS durationMs, status, attributes,
  status_message AS statusMessage, events, resource_id AS resourceId, scope_id AS scopeId`;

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
      `SELECT ${idText("l.trace_id")} AS traceId, ${idText("l.span_id")} AS spanId, ${idText("l.linked_trace_id")} AS linkedTraceId, ${idText("l.linked_span_id")} AS linkedSpanId, l.attributes AS attributes
       FROM json_each(?) k CROSS JOIN span_links l ON l.trace_id = ${idOfText("json_extract(k.value, '$[0]')")} AND l.span_id = ${idOfText("json_extract(k.value, '$[1]')")}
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
export const spansOf = (db: DatabaseSync, rows: readonly Row[]): SpanView[] => {
  const contexts = contextsOf(db, rows);
  const links = linksOf(db, rows);
  return rows.map((row) => spanOf(row, contexts, links));
};
