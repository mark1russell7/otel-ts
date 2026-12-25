/**
 * The model of the views: the routes and parameters of the sink queries, the time ranges, the severity levels and
 * the decoders of the answers. It has no React and no browser API, so the tests run it in Node.js.
 */
import { arrayOf, fieldOf, isRecord, numberOf, readArray, readText, recordOf, textOf } from "@mark1russell7/optional/read";

/** The tabs of the page, in the order of the tab bar. Each tab is a view, and each view has a component record in the entry `./catalog`. */
export const TAB_IDS = ["logs", "traces", "metrics", "profiles", "alerts"] as const;

/** The tabs of the page */
export type TabId = (typeof TAB_IDS)[number];

/**
 * The saved views of the traces tab: the search of the traces, the traces of a TraceQL query, the record of the daily
 * checks of their shape, the check of the coverage of the context, and the service graph
 */
export type SavedView = "search" | "traceql" | "shape" | "coverage" | "service-graph";

/** The light or dark theme of Grafana */
export type ThemeMode = "light" | "dark";

/** The query routes of an otel-sink that the views read */
export type SinkRoute = "logs" | "logs/page" | "traces/page" | "services" | "trace" | "trace/stitched" | "slowest" | "errors" | "points" | "stats" | "metrics" | "links" | "events" | "slo" | "traces" | "names" | "logql" | "promql" | "exemplars" | "traceql" | "flame" | "flame/spans" | "trace-shape/ratchet" | "coverage/floors" | "service-graph" | "chart-events" | "alerts" | "profiles";

/** The parameters of one query: the query string of the route */
export type SinkParams = Readonly<Record<string, string | number>>;

/**
 * The one function that the views call for data. A page gives it: for example a fetch of
 * `<sink>/api/<route>?<params>`, or a procedure call of the site. It resolves to the JSON body of the answer.
 */
export type SinkQuery = (route: SinkRoute, params: SinkParams) => Promise<unknown>;

/** A time range, in milliseconds since the epoch */
export interface TimeRange {
  readonly fromMs: number;
  readonly toMs: number;
}

/** A preset of the time range picker */
export interface RangePreset {
  readonly id: string;
  readonly label: string;
  readonly ms: number;
}

const MINUTE = 60_000;

/** The presets of the time range picker, from the shortest */
export const RANGE_PRESETS: readonly RangePreset[] = [
  { id: "5m", label: "5m", ms: 5 * MINUTE },
  { id: "15m", label: "15m", ms: 15 * MINUTE },
  { id: "30m", label: "30m", ms: 30 * MINUTE },
  { id: "1h", label: "1h", ms: 60 * MINUTE },
  { id: "3h", label: "3h", ms: 180 * MINUTE },
  { id: "6h", label: "6h", ms: 360 * MINUTE },
  { id: "12h", label: "12h", ms: 720 * MINUTE },
  { id: "24h", label: "24h", ms: 1440 * MINUTE },
  { id: "2d", label: "2d", ms: 2880 * MINUTE },
  { id: "7d", label: "7d", ms: 10_080 * MINUTE },
  { id: "30d", label: "30d", ms: 43_200 * MINUTE },
];

/** The ids of the presets that the page shows as buttons. The other presets are in the list of quick ranges. */
export const RANGE_BUTTONS: readonly string[] = ["15m", "1h", "6h", "24h", "7d"];

/** This function gives the range of a preset that ends at `nowMs`. An unknown id gives the range of the last hour. */
export const rangeOf = (presetId: string, nowMs: number): TimeRange => {
  const preset = RANGE_PRESETS.find((p) => p.id === presetId) ?? RANGE_PRESETS.find((p) => p.id === "1h");
  return { fromMs: nowMs - (preset?.ms ?? 60 * MINUTE), toMs: nowMs };
};

/** A severity level of OTLP: the severity numbers from `from` to `from + 3` */
export interface SeverityLevel {
  readonly name: "TRACE" | "DEBUG" | "INFO" | "WARN" | "ERROR" | "FATAL";
  readonly from: number;
}

/** The six severity levels of the OTLP log data model, from the lowest */
export const SEVERITY_LEVELS: readonly SeverityLevel[] = [
  { name: "TRACE", from: 1 },
  { name: "DEBUG", from: 5 },
  { name: "INFO", from: 9 },
  { name: "WARN", from: 13 },
  { name: "ERROR", from: 17 },
  { name: "FATAL", from: 21 },
];

/** This function gives the level of a severity number, or `undefined` for no number or a number out of 1 to 24. */
export const levelOf = (severity: number | null): SeverityLevel | undefined =>
  severity === null || !Number.isInteger(severity) || severity < 1 || severity > 24
    ? undefined
    : SEVERITY_LEVELS[Math.floor((severity - 1) / 4)];

/** This function gives the name of the level of a severity number, or "UNSET". */
export const severityName = (severity: number | null): string => levelOf(severity)?.name ?? "UNSET";

/** The most rows that the logs view asks for. The sink answers at most 1000 rows. */
export const LOG_LIMIT = 500;

/** The rows of one page of the logs view. The view reads each page of the range, so this is the size of a page, not a cap. The sink answers at most 1000 rows. */
export const LOG_PAGE_SIZE = 1000;

/** The filters of the logs view */
export interface LogFilter {
  readonly range: TimeRange;
  /** Only the records of this service, when it is given */
  readonly service?: string | undefined;
  /** Only the records from this severity number, when it is given */
  readonly severity?: number | undefined;
  readonly limit?: number | undefined;
}

/** This function gives the parameters of the logs route for a filter. */
export const logParams = (filter: LogFilter): SinkParams => ({
  since: Math.floor(filter.range.fromMs),
  until: Math.ceil(filter.range.toMs),
  limit: filter.limit ?? LOG_LIMIT,
  ...(filter.service === undefined || filter.service === "" ? {} : { service: filter.service }),
  ...(filter.severity === undefined ? {} : { severity: filter.severity }),
});

/** This function gives the parameters of the services route for a time range. */
export const serviceParams = (range: TimeRange): SinkParams => ({ since: Math.floor(range.fromMs), until: Math.ceil(range.toMs), limit: 1000 });

/** The attributes of the resource of a record, for example `service.version` and `host.name` */
export type Resource = Readonly<Record<string, unknown>>;

/** The instrumentation scope of a record: the name and the version of the library that made it */
export interface Scope {
  readonly name: string;
  /** The version, or null when the scope has none */
  readonly version: string | null;
}

/** A log record as the logs view shows it */
export interface LogRow {
  readonly timeMs: number;
  readonly service: string;
  readonly severity: number | null;
  readonly body: string;
  readonly traceId: string | null;
  readonly spanId: string | null;
  readonly attributes: Readonly<Record<string, unknown>>;
  /** The resource of the record, or null for a record from a sink before 0.4.10 */
  readonly resource: Resource | null;
  /** The instrumentation scope of the record, or null when it has none */
  readonly scope: Scope | null;
}

/** This function decodes the field `resource` of a record: an object, else null. */
export const readResource = (value: unknown): Resource | null => recordOf(value, "resource") ?? null;

/** This function decodes the field `scope` of a record: an object with a name, else null. An empty name is no scope. */
export const readScope = (value: unknown): Scope | null => {
  const scope = fieldOf(value, "scope");
  const name = textOf(scope, "name");
  return name === undefined || name === "" ? null : { name, version: textOf(scope, "version") ?? null };
};

/** This function gives the text of a scope: its name, and its version when it has one. */
export const scopeText = (scope: Scope): string => (scope.version === null || scope.version === "" ? scope.name : `${scope.name} ${scope.version}`);

/** This function gives the text of an attribute value: a string as it is, any other value as JSON. */
export const attributeText = (value: unknown): string => (typeof value === "string" ? value : (JSON.stringify(value) ?? String(value)));

/** The resource attributes that the details show first, in this order. They tell which process made a record. */
export const RESOURCE_FIRST: readonly string[] = ["service.version", "service.instance.id", "host.name", "process.pid", "deployment.environment.name"];

/**
 * The attributes that tell whose request a record belongs to. The details show them first, in this order and in a part
 * of their own. The list has each common context key of `@mark1russell7/otel-ts/context`, and a test of the repository
 * holds that. It also has `workspace`, the older name that a host can set.
 */
export const CONTEXT_FIRST: readonly string[] = ["enduser.id", "session.id", "request.id", "record.id", "otel_ts.workspace.id", "workspace", "client.address"];

/** The count of the resource attributes that the details show before a "show more" button */
export const RESOURCE_FOLD = 8;

/**
 * This function gives the attributes of a resource in the order of the details: the keys of `RESOURCE_FIRST` that the
 * resource has, in that order, then the other keys in the order of their names. Each value is a text.
 */
export const resourceEntries = (resource: Resource | null): (readonly [string, string])[] => {
  if (resource === null) return [];
  const first = RESOURCE_FIRST.filter((key) => Object.hasOwn(resource, key));
  const rest = Object.keys(resource)
    .filter((key) => !RESOURCE_FIRST.includes(key))
    .sort((a, b) => a.localeCompare(b));
  return [...first, ...rest].map((key) => [key, attributeText(resource[key])] as const);
};

/** This function gives the attributes of a record sorted by their names, each value as a text. */
export const attributeEntries = (attributes: Readonly<Record<string, unknown>>): (readonly [string, string])[] =>
  Object.entries(attributes)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => [key, attributeText(value)] as const);

/** The attributes of a record in the two parts of its details. Each value is a text. */
export interface RecordEntries {
  /** The context keys of `CONTEXT_FIRST` that the record has, in that order */
  readonly context: readonly (readonly [string, string])[];
  /** The other attributes, in the order of their names */
  readonly others: readonly (readonly [string, string])[];
}

/** This function splits the attributes of a record into its context keys and its other attributes. */
export const recordEntries = (attributes: Readonly<Record<string, unknown>>): RecordEntries => ({
  context: CONTEXT_FIRST.filter((key) => Object.hasOwn(attributes, key)).map((key) => [key, attributeText(attributes[key])] as const),
  others: attributeEntries(attributes).filter(([key]) => !CONTEXT_FIRST.includes(key)),
});

/** The counts of the spans of one service */
export interface ServiceRow {
  readonly service: string;
  readonly spans: number;
  readonly failed: number;
}

const nullableText = (value: unknown, key: string): string | null => textOf(value, key) ?? null;

/** This function gives the text of a log body: a string as it is, any other value as JSON. */
const bodyText = (value: unknown): string => {
  const body = fieldOf(value, "body");
  if (body === null || body === undefined) return "";
  return readText(body) ?? JSON.stringify(body);
};

const readLog = (value: unknown): LogRow | undefined => {
  const timeMs = numberOf(value, "timeMs");
  const service = textOf(value, "service");
  if (timeMs === undefined || service === undefined) return undefined;
  return {
    timeMs,
    service,
    severity: numberOf(value, "severity") ?? null,
    body: bodyText(value),
    traceId: nullableText(value, "traceId"),
    spanId: nullableText(value, "spanId"),
    attributes: recordOf(value, "attributes") ?? {},
    resource: readResource(value),
    scope: readScope(value),
  };
};

/** The rows of an answer: an array, or the field `rows` of an object */
const rowsOf = <T>(answer: unknown, item: (value: unknown) => T | undefined): T[] => {
  const all = readArray(answer, (v) => v) ?? (isRecord(answer) ? arrayOf(answer, "rows", (v) => v) : undefined) ?? [];
  return all.flatMap((v) => {
    const row = item(v);
    return row === undefined ? [] : [row];
  });
};

/** This function decodes the answer of the logs route. It skips a row that is not a log record. */
export const readLogs = (answer: unknown): LogRow[] => rowsOf(answer, readLog);

/** One page of rows: the rows, the count of all the matches, and the cursor of the next page */
export interface Page<T> {
  readonly rows: readonly T[];
  /** The count of all the matches on all the pages, or undefined when the answer has no count */
  readonly total: number | undefined;
  /** The cursor of the next page, or null when this page is the last */
  readonly next: string | null;
}

/** This function decodes a page of rows in the field `field` of an answer, with its fields `total` and `next`. */
export const readPage = <T>(answer: unknown, field: string, item: (value: unknown) => T | undefined): Page<T> => {
  const total = numberOf(answer, "total");
  const next = textOf(answer, "next");
  return {
    rows: rowsOf(fieldOf(answer, field), item),
    total: total === undefined || !Number.isSafeInteger(total) || total < 0 ? undefined : total,
    next: next === undefined || next === "" ? null : next,
  };
};

/** This function decodes the answer of the route `logs/page`: `{ logs, total, next }`. */
export const readLogPage = (answer: unknown): Page<LogRow> => readPage(answer, "logs", readLog);

/**
 * This function reads a page of the logs route of a filter: the route `logs/page`, or the route `logs` for a query function with no pages.
 * A page has `LOG_PAGE_SIZE` records when the filter gives no limit.
 */
export const queryLogPage = (query: SinkQuery, filter: LogFilter, cursor: string | undefined): Promise<Page<LogRow>> =>
  queryPage(query, { route: "logs/page", field: "logs", fallback: "logs", readRows: readLogs, readRow: readLog, params: logParams({ ...filter, limit: filter.limit ?? LOG_PAGE_SIZE }), cursor });

/** This function adds the cursor of a page to the parameters of a query. No cursor gives the first page. */
export const withCursor = (params: SinkParams, cursor: string | undefined): SinkParams => (cursor === undefined ? params : { ...params, cursor });

/** The page routes that each query function did not answer. A later first page reads the old route at once. */
const missingPages = new WeakMap<SinkQuery, Set<SinkRoute>>();

/** A read of one page through a page route, with the old route of the same list for a query function that has no page route */
export interface PageRead<T> {
  /** The page route, for example `logs/page`, and the field of its rows, for example `logs` */
  readonly route: SinkRoute;
  readonly field: string;
  /** The old route of the list with no pages, for example `logs`, and the decoder of its rows */
  readonly fallback: SinkRoute;
  readonly readRows: (answer: unknown) => readonly T[];
  /** The decoder of one row */
  readonly readRow: (value: unknown) => T | undefined;
  readonly params: SinkParams;
  /** The cursor of the page, or undefined for the first page */
  readonly cursor: string | undefined;
}

/**
 * This function reads one page of a list. A query function of an older sink, or of a page that does not serve the page
 * route, fails or gives no page. Then the first page comes from the old route, with no total and no next page, as before
 * the pages. An older page has no such fallback: its problem goes to the view.
 */
export const queryPage = async <T>(query: SinkQuery, read: PageRead<T>): Promise<Page<T>> => {
  const old = async (): Promise<Page<T>> => ({ rows: read.readRows(await query(read.fallback, read.params)), total: undefined, next: null });
  const missing = missingPages.get(query);
  if (read.cursor === undefined && missing?.has(read.route) === true) return old();
  let answer: unknown;
  try {
    answer = await query(read.route, withCursor(read.params, read.cursor));
  } catch (error) {
    if (read.cursor !== undefined) throw error;
    answer = undefined;
  }
  if (readArray(fieldOf(answer, read.field), (value) => value) !== undefined) return readPage(answer, read.field, read.readRow);
  if (read.cursor !== undefined) throw new Error(`The route ${read.route} gave no page.`);
  const page = await old();
  missingPages.set(query, new Set([...(missing ?? []), read.route]));
  return page;
};

/**
 * This function gives the text of the count of a list: for example "500 of 2,000 records". When the list has all the
 * matches, it gives only the count of the list, for example "37 records". When the count of the matches is not known
 * and the list has `limit` rows, it adds "(the newest 500)".
 */
export const countText = (shown: number, total: number | undefined, noun: string, limit?: number): string => {
  const count = `${shown.toLocaleString("en-US")} ${noun}`;
  if (total === undefined) return limit !== undefined && shown >= limit ? `${count} (the newest ${limit.toLocaleString("en-US")})` : count;
  return total <= shown ? count : `${shown.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} ${noun}`;
};

/** This function decodes the answer of the services route. It skips a row that is not a service. */
export const readServices = (answer: unknown): ServiceRow[] =>
  rowsOf(answer, (value) => {
    const service = textOf(value, "service");
    return service === undefined ? undefined : { service, spans: numberOf(value, "spans") ?? 0, failed: numberOf(value, "failed") ?? 0 };
  });

/** The counts of the log records of one time bucket, by severity level */
export interface VolumeBucket {
  readonly startMs: number;
  readonly counts: Readonly<Record<SeverityLevel["name"] | "UNSET", number>>;
}

const emptyCounts = (): Record<SeverityLevel["name"] | "UNSET", number> => ({ TRACE: 0, DEBUG: 0, INFO: 0, WARN: 0, ERROR: 0, FATAL: 0, UNSET: 0 });

/** The equal buckets of a range: their count, their width and the bucket of a time of the range */
const bucketsOf = (range: TimeRange, buckets: number): { readonly n: number; readonly width: number; readonly at: (timeMs: number) => number | undefined } => {
  const n = Math.max(1, Math.floor(buckets));
  const width = Math.max(1, (range.toMs - range.fromMs) / n);
  return { n, width, at: (timeMs) => (timeMs < range.fromMs || timeMs > range.toMs ? undefined : Math.min(n - 1, Math.floor((timeMs - range.fromMs) / width))) };
};

/**
 * This function gives the log volume: `buckets` equal buckets over the range, each with the count of the records of
 * each level. A record outside the range is not counted.
 */
export const logVolume = (rows: readonly LogRow[], range: TimeRange, buckets: number): VolumeBucket[] => {
  const { n, width, at } = bucketsOf(range, buckets);
  const out = Array.from({ length: n }, (_, i) => ({ startMs: range.fromMs + i * width, counts: emptyCounts() }));
  for (const row of rows) {
    const bucket = out[at(row.timeMs) ?? -1];
    if (bucket !== undefined) bucket.counts[levelOf(row.severity)?.name ?? "UNSET"] += 1;
  }
  return out;
};

/**
 * This function gives the range of the bar of the log volume at a time: the bucket of `logVolume` that holds the time. A
 * bucket with no record has no bar, so it gives `undefined`, as a time out of the range does.
 */
export const barRange = (rows: readonly LogRow[], range: TimeRange, buckets: number, timeMs: number): TimeRange | undefined => {
  const { n, width, at } = bucketsOf(range, buckets);
  const index = at(timeMs);
  if (index === undefined || !rows.some((row) => at(row.timeMs) === index)) return undefined;
  return { fromMs: range.fromMs + index * width, toMs: index === n - 1 ? range.toMs : Math.min(range.toMs, range.fromMs + (index + 1) * width) };
};

/** This function gives the problem text of a failed query: the `problems` of a 400 answer, or the text of the error. */
export const problemOf = (error: unknown): string => {
  const problems = isRecord(error) ? arrayOf(error, "problems", readText) : undefined;
  if (problems !== undefined && problems.length > 0) return problems.join("; ");
  return error instanceof Error ? error.message : String(error);
};

/**
 * This function gives the position of the problem in a failed LogQL, PromQL or TraceQL query: the field `position`
 * of a 400 answer of the route `logql`, `promql` or `traceql`. It is the index of a character of the query, from 0.
 * Other errors give `undefined`.
 */
export const positionOf = (error: unknown): number | undefined => {
  const position = isRecord(error) ? numberOf(error, "position") : undefined;
  return position !== undefined && Number.isSafeInteger(position) && position >= 0 ? position : undefined;
};

/** The inputs of a LogQL or PromQL query */
export interface QueryFilter {
  readonly range: TimeRange;
  /** The query */
  readonly query: string;
  /** Only the records of this service, when it is given */
  readonly service?: string | undefined;
  /** The most log records of a log query, or the most series of a metric query */
  readonly limit?: number | undefined;
  /** The time between two points of a metric query, in milliseconds. The sink default gives approximately 100 points. */
  readonly stepMs?: number | undefined;
}

/** The inputs of a LogQL query. It has the fields of `QueryFilter`. */
export interface LogqlFilter extends QueryFilter {
  /** True when the answer of a log query must have the count of all the matches and the cursor of the next page */
  readonly pages?: boolean | undefined;
}

/** This function gives the parameters of the route `logql` for a query. It leaves out each empty filter. */
export const logqlParams = (filter: LogqlFilter): SinkParams => ({
  query: filter.query.trim(),
  since: Math.floor(filter.range.fromMs),
  until: Math.ceil(filter.range.toMs),
  limit: filter.limit ?? LOG_LIMIT,
  ...(filter.service === undefined || filter.service === "" ? {} : { service: filter.service }),
  ...(filter.stepMs === undefined ? {} : { step: Math.max(1, Math.round(filter.stepMs)) }),
  ...(filter.pages === true ? { pages: "true" } : {}),
});

/** One point of a series of a metric query */
export interface SeriesPoint {
  readonly timeMs: number;
  readonly value: number;
}

/** One series of a metric query: its labels and its points, in the order of their times */
export interface SeriesRow {
  readonly labels: Readonly<Record<string, string>>;
  readonly points: readonly SeriesPoint[];
}

/** The answer of a LogQL log query: the log records, the newest first */
export interface LogqlLogsResult {
  readonly kind: "logs";
  readonly rows: readonly LogRow[];
}

/** The answer of a metric query of LogQL or of a PromQL query: the series on one step */
export interface SeriesResult {
  readonly kind: "series";
  /** The time between two points, in milliseconds. It is 0 for a query at one time. */
  readonly stepMs: number;
  readonly series: readonly SeriesRow[];
  /** True when the query gave more series than the limit. The answer has the first series. */
  readonly truncated: boolean;
}

/** The answer of a LogQL metric query. It has the fields of `SeriesResult`. */
export interface LogqlSeriesResult extends SeriesResult {}

/** The answer of a LogQL query, as the logs view shows it */
export type LogqlResult = LogqlLogsResult | LogqlSeriesResult;

/** This function decodes the answer of a LogQL log query. It skips a record that is not a log record. */
export const readLogqlLogs = (answer: unknown): LogqlLogsResult => ({ kind: "logs", rows: readLogs(fieldOf(answer, "records")) });

const readPoint = (value: unknown): SeriesPoint | undefined => {
  const timeMs = numberOf(value, "timeMs");
  const point = numberOf(value, "value");
  return timeMs === undefined || point === undefined || !Number.isFinite(timeMs) || !Number.isFinite(point) ? undefined : { timeMs, value: point };
};

const readSeriesRow = (value: unknown): SeriesRow | undefined => {
  const labels = recordOf(value, "labels");
  if (labels === undefined) return undefined;
  const text = Object.entries(labels).flatMap(([name, label]) => (typeof label === "string" ? [[name, label] as const] : []));
  const points = rowsOf(fieldOf(value, "points"), readPoint).sort((a, b) => a.timeMs - b.timeMs);
  return { labels: Object.fromEntries(text), points };
};

/**
 * This function decodes an answer of series: the answer of a LogQL metric query or of a PromQL query. It skips a series
 * with no labels and a point with no time or no number. A label that is not text is not kept.
 */
export const readSeries = (answer: unknown): SeriesResult => ({
  kind: "series",
  stepMs: numberOf(answer, "stepMs") ?? 0,
  series: rowsOf(fieldOf(answer, "series"), readSeriesRow),
  truncated: fieldOf(answer, "truncated") === true,
});

/** This function decodes the answer of a LogQL metric query. It is `readSeries`. */
export const readLogqlSeries: (answer: unknown) => LogqlSeriesResult = readSeries;

/** This function decodes the answer of the route `logql` by its `kind`. It gives `undefined` for an answer of another kind. */
export const readLogql = (answer: unknown): LogqlResult | undefined => {
  const kind = textOf(answer, "kind");
  if (kind === "logs") return readLogqlLogs(answer);
  if (kind === "series") return readLogqlSeries(answer);
  return undefined;
};

/** One page of the answer of a LogQL query. A metric query has no rows: `result` has its series, and the page is the last one. */
export interface LogqlPage extends Page<LogRow> {
  /** The answer, or null when the query is empty */
  readonly result: LogqlResult | null;
}

/**
 * This function reads one page of a LogQL query. An empty query gives an empty page with no read. A sink with no pages
 * of LogQL gives the newest records with no count, and that page is the last one.
 */
export const queryLogqlPage = async (query: SinkQuery, filter: LogqlFilter, cursor: string | undefined): Promise<LogqlPage> => {
  if (filter.query.trim() === "") return { rows: [], total: 0, next: null, result: null };
  const answer = await query("logql", withCursor(logqlParams({ ...filter, pages: true }), cursor));
  const result = readLogql(answer);
  if (result === undefined) throw new Error("The answer of the sink is not a LogQL answer.");
  return result.kind === "logs" ? { ...readPage(answer, "records", readLog), result } : { rows: [], total: undefined, next: null, result };
};

/** This function gives the name of a series in the form of LogQL, for example `{service="api"}`. The labels are sorted. */
export const seriesName = (labels: Readonly<Record<string, string>>): string =>
  `{${Object.keys(labels)
    .sort()
    .map((name) => `${name}=${JSON.stringify(labels[name])}`)
    .join(", ")}}`;

/** The points of some series on one time axis: the times of all points, sorted, and a value or null for each series */
export interface SeriesTable {
  readonly times: readonly number[];
  /** One list for each series, in the order of the series, with one value for each time */
  readonly values: readonly (readonly (number | null)[])[];
}

/** This function puts the points of the series on one time axis. A series with no point at a time gets null there. */
export const seriesTable = (series: readonly SeriesRow[]): SeriesTable => {
  const times = [...new Set(series.flatMap((s) => s.points.map((p) => p.timeMs)))].sort((a, b) => a - b);
  const index = new Map(times.map((t, i) => [t, i]));
  const values = series.map((s) => {
    const row: (number | null)[] = times.map(() => null);
    for (const p of s.points) row[index.get(p.timeMs) ?? 0] = p.value;
    return row;
  });
  return { times, values };
};

/**
 * This function gives the text of a value of a series: a whole number as it is, other numbers with 3 digits. For
 * example, 1234.5 gives `1230` and 0.5 gives `0.5`.
 */
export const valueText = (value: number): string => (Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(3))));

/** The smallest, the largest and the last value of a series */
export interface SeriesStats {
  readonly min: number;
  readonly max: number;
  /** The value of the newest point */
  readonly last: number;
}

/** This function gives the smallest, the largest and the last value of the points of a series. No points give `undefined`. */
export const seriesStats = (points: readonly SeriesPoint[]): SeriesStats | undefined => {
  const first = points[0];
  const newest = points.at(-1);
  if (first === undefined || newest === undefined) return undefined;
  let min = first.value;
  let max = first.value;
  for (const point of points) {
    if (point.value < min) min = point.value;
    if (point.value > max) max = point.value;
  }
  return { min, max, last: newest.value };
};

/** An example query that the box of a query view offers */
export interface QueryExample {
  /** What the query gives, in a few words */
  readonly label: string;
  readonly query: string;
}

/** An example LogQL query that the view offers. It has the fields of `QueryExample`. */
export interface LogqlExample extends QueryExample {}

/** The example queries of the LogQL box. Each one runs on a sink and on the sample data. */
export const LOGQL_EXAMPLES: readonly LogqlExample[] = [
  { label: "Lines with 503 in checkout", query: '{service="checkout"} |= "503"' },
  { label: "Lines without GET", query: '{service=~".+"} != "GET"' },
  { label: "Records each 5 min, by service", query: 'sum by (service) (count_over_time({service=~".+"}[5m]))' },
];
