/**
 * The model of the views: the routes and parameters of the sink queries, the time ranges, the severity levels and
 * the decoders of the answers. It has no React and no browser API, so the tests run it in Node.js.
 */
import { arrayOf, fieldOf, isRecord, numberOf, readArray, readText, recordOf, textOf } from "@mark1russell7/optional/read";

/** The tabs of the page */
export type TabId = "logs" | "traces" | "metrics" | "profiles";

/** The light or dark theme of Grafana */
export type ThemeMode = "light" | "dark";

/** The query routes of an otel-sink that the views read */
export type SinkRoute = "logs" | "services" | "trace" | "slowest" | "errors" | "points" | "stats" | "metrics" | "links" | "events" | "slo" | "traces" | "names";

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
  { id: "15m", label: "15m", ms: 15 * MINUTE },
  { id: "1h", label: "1h", ms: 60 * MINUTE },
  { id: "6h", label: "6h", ms: 360 * MINUTE },
  { id: "24h", label: "24h", ms: 1440 * MINUTE },
  { id: "7d", label: "7d", ms: 10_080 * MINUTE },
];

/** This function gives the range of a preset that ends at `nowMs`. An unknown id gives the range of the last hour. */
export const rangeOf = (presetId: string, nowMs: number): TimeRange => {
  const preset = RANGE_PRESETS.find((p) => p.id === presetId) ?? RANGE_PRESETS[1];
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

/** A log record as the logs view shows it */
export interface LogRow {
  readonly timeMs: number;
  readonly service: string;
  readonly severity: number | null;
  readonly body: string;
  readonly traceId: string | null;
  readonly spanId: string | null;
  readonly attributes: Readonly<Record<string, unknown>>;
}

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

/**
 * This function gives the log volume: `buckets` equal buckets over the range, each with the count of the records of
 * each level. A record outside the range is not counted.
 */
export const logVolume = (rows: readonly LogRow[], range: TimeRange, buckets: number): VolumeBucket[] => {
  const n = Math.max(1, Math.floor(buckets));
  const width = Math.max(1, (range.toMs - range.fromMs) / n);
  const out = Array.from({ length: n }, (_, i) => ({ startMs: range.fromMs + i * width, counts: emptyCounts() }));
  for (const row of rows) {
    if (row.timeMs < range.fromMs || row.timeMs > range.toMs) continue;
    const bucket = out[Math.min(n - 1, Math.floor((row.timeMs - range.fromMs) / width))];
    if (bucket !== undefined) bucket.counts[levelOf(row.severity)?.name ?? "UNSET"] += 1;
  }
  return out;
};

/** This function gives the problem text of a failed query: the `problems` of a 400 answer, or the text of the error. */
export const problemOf = (error: unknown): string => {
  const problems = isRecord(error) ? arrayOf(error, "problems", readText) : undefined;
  if (problems !== undefined && problems.length > 0) return problems.join("; ");
  return error instanceof Error ? error.message : String(error);
};
