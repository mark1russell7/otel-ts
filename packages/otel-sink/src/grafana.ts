/**
 * The query APIs of Loki, Prometheus and Tempo over the store. With them, a Grafana server with no change reads the
 * sink as three data sources, and Explore shows its logs, its series and its traces.
 *
 * Each route reads the parameters of the HTTP API of its store, runs the LogQL, PromQL or TraceQL query of the sink,
 * and gives the answer in the documented shape of that API:
 * - Loki: https://grafana.com/docs/loki/latest/reference/loki-http-api/
 * - Prometheus: https://prometheus.io/docs/prometheus/latest/querying/api/
 * - Tempo: https://grafana.com/docs/tempo/latest/api_docs/
 *
 * The sink runs only its subset of each language. A query out of the subset gets 400 with the position of the problem.
 */
import type { DatabaseSync } from "node:sqlite";
import { idText, idValue } from "./ids.ts";
import { labelNameOf, logql, LogqlError, logqlWindowProblems, MAX_POINTS, type SeriesView } from "./logql.ts";
import { promql, promqlExemplars, PromqlError, promqlWindowProblems } from "./promql.ts";
import { MAX_LIMIT, names, trace, TRACE_ID, type LogView } from "./query.ts";
import type { Value } from "./otlp.ts";
import { resourceLabelsIn } from "./resource-labels.ts";
import { GRAFANA_ROUTES, QUERY_ROUTES } from "./routes.ts";
import { traceByIdProto, traceProto, type ProtoBatch, type ProtoSpan } from "./tempo-proto.ts";
import { jsonPathOf } from "./tables.ts";
import { TRACEQL_KINDS, TRACEQL_MAX_SET_SPANS, TRACEQL_SET_SPANS, TRACEQL_STATUSES, traceql, TraceqlError, traceqlWindowProblems } from "./traceql.ts";

/** A route of the Grafana APIs */
export type GrafanaRoute = (typeof GRAFANA_ROUTES)[number];

/** The reply of a route of the Grafana APIs: its status, its content type and its body */
export interface GrafanaReply {
  readonly status: number;
  readonly contentType: string;
  readonly body: string | Uint8Array;
}

/** The request of a route: its parameters, the parameter of its path, and its `Accept` header */
export interface GrafanaRequest {
  readonly params: URLSearchParams;
  /** The parameter of the path, for example the label name of `/loki/api/v1/label/{name}/values`, or "" */
  readonly path: string;
  readonly accept: string;
}

/** The window of a query without a start: the last hour, as Loki, Prometheus and Tempo do */
const DEFAULT_RANGE_MS = 3_600_000;
/** The most log lines of a Loki query without `limit`, as in Loki */
const LOKI_LIMIT = 100;
/** The most traces of a Tempo search without `limit`, as in Tempo */
const TEMPO_LIMIT = 20;
/** The version text of the build info routes */
const VERSION = "otel-sink";

/** A parameter of a request that the route cannot read. The route answers 400 with its message. */
class ParamError extends Error {}

const json = (status: number, body: unknown): GrafanaReply => ({ status, contentType: "application/json", body: JSON.stringify(body) });
const text = (status: number, body: string): GrafanaReply => ({ status, contentType: "text/plain; charset=utf-8", body });

// Times and durations

const DURATION_UNITS: Readonly<Record<string, number>> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000, y: 31_536_000_000 };

/** This function gives the milliseconds of a duration of Prometheus (`15s`, `1h30m`) or of a number of seconds (`15`, `0.5`). */
export const durationMs = (value: string): number => {
  if (/^\d+(\.\d+)?$/.test(value)) return Number(value) * 1000;
  let ms = 0;
  let read = 0;
  for (const match of value.matchAll(/(\d+)(ms|s|m|h|d|w|y)/g)) {
    if (match.index !== read) break;
    ms += Number(match[1]) * DURATION_UNITS[match[2]!]!;
    read += match[0].length;
  }
  if (read === 0 || read !== value.length) throw new ParamError(`cannot parse ${JSON.stringify(value)} to a valid duration`);
  return ms;
};

/** This function gives the milliseconds of a time of Prometheus: a number of seconds since the epoch, or an RFC 3339 time. */
export const promTimeMs = (value: string | null, fallbackMs: number): number => {
  if (value === null || value === "") return fallbackMs;
  const ms = /^-?\d+(\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value);
  if (!Number.isFinite(ms)) throw new ParamError(`cannot parse ${JSON.stringify(value)} to a valid timestamp`);
  return ms;
};

/**
 * This function gives the milliseconds of a time of Loki. A number with a `.` is in seconds. A whole number of at most
 * 10 digits is in seconds, and a longer one is in nanoseconds. Another text is an RFC 3339 time.
 */
export const lokiTimeMs = (value: string | null, fallbackMs: number): number => {
  if (value === null || value === "") return fallbackMs;
  if (/^-?\d+\.\d*$/.test(value)) return Number(value) * 1000;
  if (/^-?\d+$/.test(value)) return value.replace("-", "").length <= 10 ? Number(value) * 1000 : Number(BigInt(value) / 1000n) / 1000;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw new ParamError(`cannot parse ${JSON.stringify(value)} to a valid timestamp`);
  return ms;
};

/** The nanoseconds of a time in milliseconds with a fraction, rounded to the microsecond */
const nanosText = (ms: number): string => (BigInt(Math.round(ms * 1000)) * 1000n).toString();

/** The text of a sample value, as Prometheus writes it */
export const sampleText = (value: number): string => (Number.isNaN(value) ? "NaN" : value === Infinity ? "+Inf" : value === -Infinity ? "-Inf" : String(value));

/** The limit of a request: `limit` up to `MAX_LIMIT`, or the default of the API */
const limitOf = (params: URLSearchParams, fallback: number): number => {
  const raw = params.get("limit");
  if (raw === null || raw === "") return fallback;
  const limit = Number(raw);
  if (!Number.isSafeInteger(limit) || limit < 1) throw new ParamError("limit must be a positive whole number");
  return Math.min(limit, MAX_LIMIT);
};

/** The range of a query: the start, the end and the step, in milliseconds */
interface Range {
  readonly startMs: number;
  readonly endMs: number;
  readonly stepMs: number;
  /** The warnings of the range, for example a step that the sink made larger */
  readonly warnings: readonly string[];
}

/**
 * This function gives the step of a range. A step that gives more than `MAX_POINTS` points becomes the smallest whole
 * second that gives at most `MAX_POINTS` points, with a warning. Grafana asks for a point for each pixel of a panel.
 */
const fitStep = (startMs: number, endMs: number, stepMs: number): Range => {
  if (!(endMs > startMs)) throw new ParamError("end timestamp must not be before start time");
  if (!(stepMs > 0)) throw new ParamError("zero or negative query resolution step widths are not accepted. Try a positive integer");
  const step = Math.max(1, Math.round(stepMs));
  if (Math.floor((endMs - startMs) / step) + 1 <= MAX_POINTS) return { startMs, endMs, stepMs: step, warnings: [] };
  const fitted = Math.ceil((endMs - startMs) / (MAX_POINTS - 1) / 1000) * 1000;
  return { startMs, endMs, stepMs: fitted, warnings: [`the sink gives at most ${MAX_POINTS} points for each series: the step is ${fitted / 1000}s`] };
};

// Loki

/** A sum of `vector(n)` literals, for example the query `vector(1)+vector(1)` of the health check of Grafana */
const VECTOR_SUM = /^\s*vector\(\s*(\d+(?:\.\d+)?)\s*\)(?:\s*\+\s*vector\(\s*\d+(?:\.\d+)?\s*\))*\s*$/;

/** This function gives the value of a sum of `vector(n)` literals, or null for another query. */
export const vectorSum = (query: string): number | null =>
  VECTOR_SUM.test(query) ? [...query.matchAll(/vector\(\s*(\d+(?:\.\d+)?)\s*\)/g)].reduce((sum, match) => sum + Number(match[1]), 0) : null;

/**
 * The labels of the stream of a log record: the attributes as LogQL labels, `service`, and `trace_id` and `span_id`
 * when the record has them. Loki also puts these ids of an OTLP record into the labels of its answer. Thus a derived
 * field of Grafana on the label `trace_id` opens the trace of a record. The ids of the record win over its attributes.
 */
export const streamLabels = (record: LogView): Record<string, string> => {
  const labels: Record<string, string> = {};
  for (const [key, value] of Object.entries(record.attributes)) {
    if (value !== null) labels[labelNameOf(key)] = typeof value === "string" ? value : JSON.stringify(value);
  }
  if (record.traceId !== null) labels["trace_id"] = record.traceId;
  if (record.spanId !== null) labels["span_id"] = record.spanId;
  labels["service"] = record.service;
  return labels;
};

/** The streams of Loki of some log records, in the order of the records. Each stream keeps the order of its records. */
export const lokiStreams = (records: readonly LogView[]): { stream: Record<string, string>; values: [string, string][] }[] => {
  const byKey = new Map<string, { stream: Record<string, string>; values: [string, string][] }>();
  for (const record of records) {
    const stream = streamLabels(record);
    const key = JSON.stringify(Object.entries(stream).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    let entry = byKey.get(key);
    if (entry === undefined) byKey.set(key, (entry = { stream, values: [] }));
    entry.values.push([nanosText(record.timeMs), record.body ?? ""]);
  }
  return [...byKey.values()];
};

/** A series of a matrix of Prometheus and Loki */
export interface MatrixSeries {
  readonly metric: { readonly [name: string]: string };
  readonly values: readonly (readonly [number, string])[];
}

/** A sample of a vector of Prometheus and Loki */
export interface VectorSample {
  readonly metric: { readonly [name: string]: string };
  readonly value: readonly [number, string];
}

/** The matrix of some series: each point as `[seconds, "value"]` */
export const matrixOf = (series: readonly SeriesView[]): MatrixSeries[] => series.map((s) => ({ metric: s.labels, values: s.points.map((p) => [p.timeMs / 1000, sampleText(p.value)] as const) }));

/** The vector of some series: the first point of each series as `[seconds, "value"]` */
export const vectorOf = (series: readonly SeriesView[]): VectorSample[] =>
  series.filter((s) => s.points.length > 0).map((s) => ({ metric: s.labels, value: [s.points[0]!.timeMs / 1000, sampleText(s.points[0]!.value)] as const }));

/** The statistics of a Loki answer. The sink does not count them, thus each one is 0. */
const LOKI_STATS = { summary: { bytesProcessedPerSecond: 0, linesProcessedPerSecond: 0, totalBytesProcessed: 0, totalLinesProcessed: 0, execTime: 0 } };

const lokiData = (resultType: string, result: unknown, warnings: readonly string[] = []) =>
  json(200, { status: "success", ...(warnings.length === 0 ? {} : { warnings }), data: { resultType, result, stats: LOKI_STATS } });

/** `GET /loki/api/v1/query_range`: a log query gives streams, and a metric query gives a matrix. */
const lokiQueryRange = (db: DatabaseSync, req: GrafanaRequest, nowMs: number): GrafanaReply => {
  const p = req.params;
  const query = p.get("query") ?? "";
  const endMs = lokiTimeMs(p.get("end"), nowMs);
  const startMs = lokiTimeMs(p.get("start"), endMs - DEFAULT_RANGE_MS);
  const limit = limitOf(p, LOKI_LIMIT);
  const step = p.get("step");
  const range = fitStep(startMs, endMs, step === null || step === "" ? Math.max(1000, Math.ceil((endMs - startMs) / 250)) : durationMs(step));
  const literal = vectorSum(query);
  if (literal !== null) {
    const points = [];
    for (let t = range.startMs; t <= range.endMs; t += range.stepMs) points.push([t / 1000, sampleText(literal)] as const);
    return lokiData("matrix", [{ metric: {}, values: points }], range.warnings);
  }
  const window = { sinceMs: startMs, untilMs: endMs, limit, query, stepMs: range.stepMs };
  const problems = logqlWindowProblems(window, nowMs);
  if (problems.length > 0) return text(400, problems.join("; "));
  const answer = logql(db, window, nowMs);
  if (answer.kind === "series") return lokiData("matrix", matrixOf(answer.series), [...range.warnings, ...(answer.truncated ? [`the answer has the first ${limit} series`] : [])]);
  const records = p.get("direction") === "forward" ? [...answer.records].reverse() : answer.records;
  return lokiData("streams", lokiStreams(records));
};

/** `GET /loki/api/v1/query`: a metric query at one time gives a vector. Loki refuses a log query at one time. */
const lokiQuery = (db: DatabaseSync, req: GrafanaRequest, nowMs: number): GrafanaReply => {
  const query = req.params.get("query") ?? "";
  const timeMs = Math.floor(lokiTimeMs(req.params.get("time"), nowMs));
  const literal = vectorSum(query);
  if (literal !== null) return lokiData("vector", [{ metric: {}, value: [timeMs / 1000, sampleText(literal)] }]);
  // The window has one step: the point at `timeMs` counts the records in (timeMs - range, timeMs].
  const window = { sinceMs: timeMs, untilMs: timeMs + 1, limit: limitOf(req.params, LOKI_LIMIT), query, stepMs: 2 };
  const problems = logqlWindowProblems(window, nowMs);
  if (problems.length > 0) return text(400, problems.join("; "));
  const answer = logql(db, window, nowMs);
  if (answer.kind === "logs") return text(400, "log queries are not supported as an instant query type, please change your query to a range query type");
  return lokiData("vector", vectorOf(answer.series));
};

/** The attribute keys of a LogQL label: the name, and the name with each `_` as a `.` */
const keysOfLabel = (name: string): string[] => (name.includes("_") ? [name, name.replaceAll("_", ".")] : [name]);

/** `GET /loki/api/v1/labels`: the label names of the log records of the window */
const lokiLabels = (db: DatabaseSync, req: GrafanaRequest, nowMs: number): GrafanaReply => {
  const endMs = lokiTimeMs(req.params.get("end"), nowMs);
  const startMs = lokiTimeMs(req.params.get("start"), endMs - DEFAULT_RANGE_MS);
  const keys = names(db, { sinceMs: startMs, untilMs: endMs, limit: MAX_LIMIT, signal: "labels" }).map((n) => labelNameOf(n.name));
  return json(200, { status: "success", data: [...new Set(["service", ...keys])].sort() });
};

/** `GET /loki/api/v1/label/{name}/values`: the values of one label in the log records of the window */
const lokiLabelValues = (db: DatabaseSync, req: GrafanaRequest, nowMs: number): GrafanaReply => {
  const endMs = lokiTimeMs(req.params.get("end"), nowMs);
  const startMs = lokiTimeMs(req.params.get("start"), endMs - DEFAULT_RANGE_MS);
  const label = req.path;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(label)) return text(400, `invalid label name ${JSON.stringify(label)}`);
  const keys = label === "service" || label === "service_name" ? ["service"] : keysOfLabel(label);
  const values = keys.flatMap((key) => names(db, { sinceMs: startMs, untilMs: endMs, limit: MAX_LIMIT, signal: "labels", label: key }).map((n) => n.name));
  return json(200, { status: "success", data: [...new Set(values)].sort() });
};

// Prometheus

const promError = (status: number, errorType: string, error: string): GrafanaReply => json(status, { status: "error", errorType, error });
const promData = (data: unknown, warnings: readonly string[] = []) => json(200, { status: "success", data, ...(warnings.length === 0 ? {} : { warnings }) });

/** `GET` or `POST /api/v1/query_range`: a matrix on the steps from `start` to `end` */
const promQueryRange = (db: DatabaseSync, req: GrafanaRequest, nowMs: number): GrafanaReply => {
  const p = req.params;
  const step = p.get("step");
  if (step === null || step === "") throw new ParamError('invalid parameter "step": cannot parse "" to a valid duration');
  const range = fitStep(promTimeMs(p.get("start"), Number.NaN), promTimeMs(p.get("end"), Number.NaN), durationMs(step));
  const window = { sinceMs: range.startMs, untilMs: range.endMs, limit: MAX_LIMIT, query: p.get("query") ?? "", stepMs: range.stepMs };
  const problems = promqlWindowProblems(window, nowMs);
  if (problems.length > 0) return promError(400, "bad_data", problems.join("; "));
  const answer = promql(db, window, nowMs);
  const warnings = [...range.warnings, ...(answer.truncated ? [`the answer has the first ${MAX_LIMIT} series`] : [])];
  return promData({ resultType: "matrix", result: matrixOf(answer.series) }, warnings);
};

/** `GET` or `POST /api/v1/query`: a vector at `time` */
const promQuery = (db: DatabaseSync, req: GrafanaRequest, nowMs: number): GrafanaReply => {
  const timeMs = promTimeMs(req.params.get("time"), nowMs);
  const window = { sinceMs: Math.max(0, timeMs - DEFAULT_RANGE_MS), limit: MAX_LIMIT, query: req.params.get("query") ?? "", timeMs };
  const problems = promqlWindowProblems(window, nowMs);
  if (problems.length > 0) return promError(400, "bad_data", problems.join("; "));
  const answer = promql(db, window, nowMs);
  return promData({ resultType: "vector", result: vectorOf(answer.series) }, answer.truncated ? [`the answer has the first ${MAX_LIMIT} series`] : []);
};

/** The text of an attribute value of an exemplar as a label value of Prometheus */
const labelValueText = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value));

/**
 * `GET` or `POST /api/v1/query_exemplars`: the exemplars of the series of the selectors of `query` from `start` to `end`.
 * Each exemplar has the labels `trace_id` and `span_id` and its filtered attributes. Grafana shows each one as a mark on
 * the chart, with a link to its trace by the label `trace_id`.
 */
const promQueryExemplars = (db: DatabaseSync, req: GrafanaRequest, nowMs: number): GrafanaReply => {
  const endMs = promTimeMs(req.params.get("end"), nowMs);
  const startMs = promTimeMs(req.params.get("start"), endMs - DEFAULT_RANGE_MS);
  if (!(endMs > startMs)) return promError(400, "bad_data", "end timestamp must not be before start time");
  const window = { sinceMs: Math.max(0, startMs), untilMs: endMs, limit: MAX_LIMIT, query: req.params.get("query") ?? "" };
  const problems = promqlWindowProblems(window, nowMs);
  if (problems.length > 0) return promError(400, "bad_data", problems.join("; "));
  const answer = promqlExemplars(db, window, nowMs);
  const data = answer.series.map((s) => ({
    seriesLabels: s.labels,
    exemplars: s.exemplars.map((e) => ({
      labels: {
        ...Object.fromEntries(Object.entries(e.attributes).map(([key, value]) => [labelNameOf(key), labelValueText(value)])),
        trace_id: e.traceId,
        ...(e.spanId === null ? {} : { span_id: e.spanId }),
      },
      value: String(e.value ?? Number.NaN),
      timestamp: e.timeMs / 1000,
    })),
  }));
  return promData(data, answer.truncated ? ["the answer has the first exemplars only"] : []);
};

/** The window of a metadata request of Prometheus: `start` and `end`, else the last hour */
const promWindow = (params: URLSearchParams, nowMs: number): { readonly startNs: bigint; readonly endNs: bigint; readonly startMs: number; readonly endMs: number } => {
  const endMs = promTimeMs(params.get("end"), nowMs);
  const startMs = promTimeMs(params.get("start"), endMs - DEFAULT_RANGE_MS);
  return { startMs, endMs, startNs: BigInt(Math.floor(startMs)) * 1_000_000n, endNs: BigInt(Math.ceil(endMs)) * 1_000_000n };
};

/** The name of a metric as Prometheus writes it: each character that is not a letter, a digit, `_` or `:` becomes `_` */
const promName = (metric: string): string => metric.replace(/[^A-Za-z0-9_:]/g, "_");

/** `/api/v1/labels`: `__name__`, `service`, `le` for a histogram, and the label of each attribute key of the points and of each resource label */
const promLabels = (db: DatabaseSync, req: GrafanaRequest, nowMs: number): GrafanaReply => {
  const w = promWindow(req.params, nowMs);
  const rows = db
    .prepare(`SELECT DISTINCT j.key AS key FROM points p, json_each(p.attributes) j WHERE p.time_ns >= ? AND p.time_ns <= ? LIMIT ${MAX_LIMIT}`)
    .all(w.startNs, w.endNs);
  const histogram = db.prepare("SELECT 1 FROM points WHERE histogram IS NOT NULL AND time_ns >= ? AND time_ns <= ? LIMIT 1").get(w.startNs, w.endNs) !== undefined;
  const labels = new Set(["__name__", "service", ...(histogram ? ["le"] : []), ...rows.map((row) => labelNameOf(String(row["key"]))), ...resourceLabelsIn(db, w.startNs, w.endNs).flatMap(Object.keys)]);
  return promData([...labels].sort());
};

/** `GET /api/v1/label/{name}/values`: the metric names for `__name__`, the services, or the values of an attribute label */
const promLabelValues = (db: DatabaseSync, req: GrafanaRequest, nowMs: number): GrafanaReply => {
  const w = promWindow(req.params, nowMs);
  const label = req.path;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(label)) return promError(400, "bad_data", `invalid label name: ${JSON.stringify(label)}`);
  const all = (sql: string, ...params: (string | bigint)[]): string[] => db.prepare(sql).all(...params).map((row) => String(row["v"]));
  let values: string[];
  if (label === "__name__") {
    const rows = db.prepare("SELECT DISTINCT metric AS v, histogram IS NOT NULL AS h FROM points WHERE time_ns >= ? AND time_ns <= ?").all(w.startNs, w.endNs);
    values = rows.flatMap((row) => {
      const name = promName(String(row["v"]));
      return Number(row["h"]) === 1 ? [`${name}_bucket`, `${name}_count`, `${name}_sum`] : [name];
    });
  } else if (label === "service") values = all("SELECT DISTINCT service AS v FROM points WHERE time_ns >= ? AND time_ns <= ?", w.startNs, w.endNs);
  else if (label === "le")
    values = [
      ...all(
        "SELECT DISTINCT CAST(b.value AS TEXT) AS v FROM points p, json_each(p.histogram, '$.explicitBounds') b WHERE p.histogram IS NOT NULL AND p.time_ns >= ? AND p.time_ns <= ?",
        w.startNs,
        w.endNs,
      ),
      "+Inf",
    ];
  else {
    const keys = keysOfLabel(label);
    values = all(
      `SELECT DISTINCT CASE j.type WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' ELSE CAST(j.value AS TEXT) END AS v
       FROM points p, json_each(p.attributes) j WHERE j.key IN (${keys.map(() => "?").join(", ")}) AND j.type != 'null' AND p.time_ns >= ? AND p.time_ns <= ?`,
      ...keys,
      w.startNs,
      w.endNs,
    ).filter((v) => v !== "");
    values.push(...resourceLabelsIn(db, w.startNs, w.endNs).flatMap((labels) => labels[label] ?? []));
  }
  return promData([...new Set(values)].sort().slice(0, MAX_LIMIT));
};

/** `/api/v1/series`: the label sets of the series of each `match[]` selector in the window */
const promSeries = (db: DatabaseSync, req: GrafanaRequest, nowMs: number): GrafanaReply => {
  const w = promWindow(req.params, nowMs);
  const matches = req.params.getAll("match[]");
  if (matches.length === 0) return promError(400, "bad_data", "no match[] parameter provided");
  const range = fitStep(w.startMs, w.endMs, Math.max(1000, Math.ceil((w.endMs - w.startMs) / 100)));
  const seen = new Map<string, Record<string, string>>();
  for (const query of matches) {
    const window = { sinceMs: range.startMs, untilMs: range.endMs, limit: MAX_LIMIT, query, stepMs: range.stepMs };
    const problems = promqlWindowProblems(window, nowMs);
    if (problems.length > 0) return promError(400, "bad_data", problems.join("; "));
    for (const s of promql(db, window, nowMs).series) if (s.points.length > 0) seen.set(JSON.stringify(s.labels), { ...s.labels });
  }
  return promData([...seen.values()].slice(0, MAX_LIMIT));
};

/** `GET /api/v1/status/buildinfo`: the version of the API. Grafana reads it to choose the features of the data source. */
const promBuildInfo = (): GrafanaReply =>
  promData({ version: "2.53.0", revision: VERSION, branch: VERSION, buildUser: VERSION, buildDate: "", goVersion: "" });

// Tempo

/** The attributes of a TraceQL value as `KeyValue` of OTLP JSON */
const otlpValue = (value: Value): unknown => {
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "number") return Number.isSafeInteger(value) ? { intValue: String(value) } : { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map((item: Value) => otlpValue(item)) } };
  if (value === null) return {};
  return { kvlistValue: { values: Object.entries(value).map(([key, inner]) => ({ key, value: otlpValue(inner) })) } };
};

const otlpAttributes = (attributes: { readonly [key: string]: unknown }) =>
  Object.entries(attributes)
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([key, value]) => ({ key, value: otlpValue(value as Value) }));

/** `GET /api/search`: the traces of a TraceQL query `q`, in the shape of `tempopb.SearchResponse` */
const tempoSearch = (db: DatabaseSync, req: GrafanaRequest, nowMs: number): GrafanaReply => {
  const p = req.params;
  const endMs = p.get("end") === null || p.get("end") === "" ? nowMs : Number(p.get("end")) * 1000;
  const startMs = p.get("start") === null || p.get("start") === "" ? endMs - DEFAULT_RANGE_MS : Number(p.get("start")) * 1000;
  const spss = p.get("spss");
  const spans = spss === null || spss === "" ? TRACEQL_SET_SPANS : Math.min(Number(spss), TRACEQL_MAX_SET_SPANS);
  const query = p.get("q") ?? "";
  const window = { sinceMs: startMs, untilMs: endMs, limit: limitOf(p, TEMPO_LIMIT), query: query.trim() === "" ? "{ }" : query, spans };
  const problems = traceqlWindowProblems(window);
  if (problems.length > 0) return text(400, problems.join("; "));
  const answer = traceql(db, window);
  const traces = answer.traces.map((t) => {
    const spanSet = {
      spans: t.spanSet.map((s) => ({
        spanID: s.spanId,
        name: s.name,
        startTimeUnixNano: nanosText(s.startMs),
        durationNanos: String(Math.round(s.durationMs * 1e6)),
        attributes: [{ key: "service.name", value: { stringValue: s.service } }, ...otlpAttributes(s.selected)],
      })),
      matched: t.matched,
    };
    return {
      traceID: t.traceId,
      rootServiceName: t.service,
      rootTraceName: t.name,
      startTimeUnixNano: nanosText(t.startMs),
      durationMs: Math.round(t.durationMs),
      spanSet,
      spanSets: [spanSet],
    };
  });
  return json(200, { traces, metrics: { inspectedTraces: answer.scannedTraces, completedJobs: 1, totalJobs: 1 } });
};

/** The intrinsic tags of TraceQL that the sink reads */
const INTRINSICS = ["duration", "kind", "name", "status", "statusMessage"];

/** The window of a tag request of Tempo, in nanoseconds: `start` and `end` in seconds, else the last hour */
const tempoWindow = (params: URLSearchParams, nowMs: number): readonly [bigint, bigint] => {
  const endMs = params.get("end") === null || params.get("end") === "" ? nowMs : Number(params.get("end")) * 1000;
  const startMs = params.get("start") === null || params.get("start") === "" ? endMs - DEFAULT_RANGE_MS : Number(params.get("start")) * 1000;
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) throw new ParamError("start and end must be times in seconds");
  return [BigInt(Math.floor(startMs)) * 1_000_000n, BigInt(Math.ceil(endMs)) * 1_000_000n];
};

/** The attribute keys of the spans and of their resources in the window */
const tagKeys = (db: DatabaseSync, params: URLSearchParams, nowMs: number): { readonly span: string[]; readonly resource: string[] } => {
  const [start, end] = tempoWindow(params, nowMs);
  const keys = (sql: string) => db.prepare(sql).all(start, end).map((row) => String(row["key"]));
  return {
    span: keys(`SELECT DISTINCT j.key AS key FROM spans s, json_each(s.attributes) j WHERE s.start_ns >= ? AND s.start_ns <= ? ORDER BY 1 LIMIT ${MAX_LIMIT}`),
    resource: keys(
      `SELECT DISTINCT j.key AS key FROM (SELECT DISTINCT resource_id FROM spans WHERE start_ns >= ? AND start_ns <= ?) s
       JOIN resources r ON r.id = s.resource_id, json_each(r.attributes) j ORDER BY 1 LIMIT ${MAX_LIMIT}`,
    ),
  };
};

/** `GET /api/search/tags` (`tagNames`) and `GET /api/v2/search/tags` (`scopes`) */
const tempoTags = (v2: boolean) => (db: DatabaseSync, req: GrafanaRequest, nowMs: number): GrafanaReply => {
  const keys = tagKeys(db, req.params, nowMs);
  if (!v2) return json(200, { tagNames: [...new Set([...keys.resource, ...keys.span])].sort() });
  return json(200, { scopes: [{ name: "resource", tags: keys.resource }, { name: "span", tags: keys.span }, { name: "intrinsic", tags: INTRINSICS }] });
};

/** The type of Tempo of a value of `json_type` of SQLite */
const TAG_TYPES: Readonly<Record<string, string>> = { text: "string", integer: "int", real: "float", true: "bool", false: "bool" };

/** `GET /api/search/tag/{name}/values` and `GET /api/v2/search/tag/{name}/values` */
const tempoTagValues = (v2: boolean) => (db: DatabaseSync, req: GrafanaRequest, nowMs: number): GrafanaReply => {
  const [start, end] = tempoWindow(req.params, nowMs);
  const tag = req.path;
  let values: { type: string; value: string }[];
  if (tag === "name" || tag === "statusMessage") {
    const column = tag === "name" ? "name" : "status_message";
    values = db
      .prepare(`SELECT DISTINCT ${column} AS v FROM spans WHERE ${column} IS NOT NULL AND ${column} != '' AND start_ns >= ? AND start_ns <= ? ORDER BY 1 LIMIT ${MAX_LIMIT}`)
      .all(start, end)
      .map((row) => ({ type: "string", value: String(row["v"]) }));
  } else if (tag === "status") values = TRACEQL_STATUSES.map((value) => ({ type: "keyword", value }));
  else if (tag === "kind") values = TRACEQL_KINDS.map((value) => ({ type: "keyword", value }));
  else if (tag === "duration") values = [];
  else {
    const scoped = /^(resource|span)?\.(.+)$/.exec(tag);
    const scope = scoped === null ? "any" : (scoped[1] ?? "any");
    const key = scoped === null ? tag : scoped[2]!;
    if (key.includes('"')) return text(400, `invalid tag ${JSON.stringify(tag)}`);
    const path = jsonPathOf(key);
    const read = (sql: string) =>
      db
        .prepare(sql)
        .all(path, path, start, end)
        .map((row) => ({ type: TAG_TYPES[String(row["t"])] ?? "string", value: String(row["v"]) }));
    const fromSpans = `SELECT DISTINCT json_type(s.attributes, ?) AS t, CAST(json_extract(s.attributes, ?) AS TEXT) AS v FROM spans s
       WHERE s.start_ns >= ? AND s.start_ns <= ? AND v IS NOT NULL LIMIT ${MAX_LIMIT}`;
    const fromResources = `SELECT DISTINCT json_type(r.attributes, ?) AS t, CAST(json_extract(r.attributes, ?) AS TEXT) AS v
       FROM (SELECT DISTINCT resource_id FROM spans WHERE start_ns >= ? AND start_ns <= ?) s JOIN resources r ON r.id = s.resource_id WHERE v IS NOT NULL LIMIT ${MAX_LIMIT}`;
    values = [...(scope === "resource" ? [] : read(fromSpans)), ...(scope === "span" ? [] : read(fromResources))];
    values = [...new Map(values.map((v) => [v.value, v])).values()].sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
  }
  return json(200, { tagValues: v2 ? values : values.map((v) => v.value) });
};

/** The nanoseconds of a time in milliseconds with a fraction of a millisecond */
const nanosOfMs = (ms: number): bigint => BigInt(Math.trunc(ms)) * 1_000_000n + BigInt(Math.round((ms - Math.trunc(ms)) * 1e6));

/** The spans of one trace, in batches of one resource and one scope, with the exact times of the store */
export const traceBatches = (db: DatabaseSync, traceId: string): ProtoBatch[] => {
  const detail = trace(db, traceId);
  const times = new Map(
    db
      .prepare(`SELECT ${idText("span_id")} AS spanId, CAST(start_ns AS TEXT) AS s, CAST(end_ns AS TEXT) AS e FROM spans WHERE trace_id = ?`)
      .all(idValue(traceId.toLowerCase()))
      .map((row) => [String(row["spanId"]), [BigInt(String(row["s"])), BigInt(String(row["e"]))] as const]),
  );
  const batches = new Map<string, { resource: { [key: string]: Value }; scope: ProtoBatch["scope"]; spans: ProtoSpan[] }>();
  for (const s of detail.spans) {
    const resource = s.resource ?? { "service.name": s.service };
    const key = JSON.stringify([resource, s.scope]);
    let batch = batches.get(key);
    if (batch === undefined) batches.set(key, (batch = { resource, scope: s.scope, spans: [] }));
    const [startNs, endNs] = times.get(s.spanId) ?? [nanosOfMs(s.startMs), nanosOfMs(s.startMs + s.durationMs)];
    batch.spans.push({
      traceId: s.traceId,
      spanId: s.spanId,
      parentId: s.parentId,
      name: s.name,
      kind: s.kind ?? 0,
      startNs,
      endNs,
      attributes: s.attributes,
      status: s.status,
      statusMessage: s.statusMessage,
      events: s.events.map((e) => ({ timeNs: nanosOfMs(e.timeMs), name: e.name, attributes: e.attributes })),
      links: s.links,
    });
  }
  return [...batches.values()];
};

/** The OTLP JSON of a batch: ids in hex and times in nanoseconds as text, as OTLP/HTTP JSON writes them */
const batchJson = (batch: ProtoBatch) => ({
  resource: { attributes: otlpAttributes(batch.resource) },
  scopeSpans: [
    {
      ...(batch.scope === null ? {} : { scope: { name: batch.scope.name, ...(batch.scope.version === null ? {} : { version: batch.scope.version }) } }),
      spans: batch.spans.map((s) => ({
        traceId: s.traceId,
        spanId: s.spanId,
        ...(s.parentId === null ? {} : { parentSpanId: s.parentId }),
        name: s.name,
        kind: s.kind,
        startTimeUnixNano: s.startNs.toString(),
        endTimeUnixNano: s.endNs.toString(),
        attributes: otlpAttributes(s.attributes),
        events: s.events.map((e) => ({ timeUnixNano: e.timeNs.toString(), name: e.name, attributes: otlpAttributes(e.attributes) })),
        links: s.links.map((l) => ({ traceId: l.traceId, spanId: l.spanId, attributes: otlpAttributes(l.attributes) })),
        status: { code: s.status, ...(s.statusMessage === null ? {} : { message: s.statusMessage }) },
      })),
    },
  ],
});

/**
 * `GET /api/traces/{id}` (`tempopb.Trace`) and `GET /api/v2/traces/{id}` (`tempopb.TraceByIDResponse`). With
 * `Accept: application/protobuf`, the answer is protobuf, as Grafana asks for it. Else it is OTLP JSON.
 */
const tempoTrace = (v2: boolean) => (db: DatabaseSync, req: GrafanaRequest): GrafanaReply => {
  const id = req.path.toLowerCase();
  if (!TRACE_ID.test(id)) return text(400, "invalid trace id: it must have 32 hex digits");
  const batches = traceBatches(db, id);
  if (batches.length === 0) return text(404, "trace not found");
  if (req.accept.includes("application/protobuf")) return { status: 200, contentType: "application/protobuf", body: v2 ? traceByIdProto(batches) : traceProto(batches) };
  return json(200, v2 ? { trace: { resourceSpans: batches.map(batchJson) } } : { batches: batches.map(batchJson) });
};

/** `GET /api/status/buildinfo` of Tempo */
const tempoBuildInfo = (): GrafanaReply => json(200, { version: "2.6.0", revision: VERSION, branch: VERSION, buildUser: VERSION, buildDate: "", goVersion: "" });

// The routes

type Answer = (db: DatabaseSync, req: GrafanaRequest, nowMs: number) => GrafanaReply;

/** The answer of each route */
const ANSWERS: Readonly<Record<GrafanaRoute, Answer>> = {
  "GET /loki/api/v1/query_range": lokiQueryRange,
  "GET /loki/api/v1/query": lokiQuery,
  "GET /loki/api/v1/labels": lokiLabels,
  "GET /loki/api/v1/label/{name}/values": lokiLabelValues,
  "GET /api/v1/query": promQuery,
  "POST /api/v1/query": promQuery,
  "GET /api/v1/query_range": promQueryRange,
  "POST /api/v1/query_range": promQueryRange,
  "GET /api/v1/labels": promLabels,
  "POST /api/v1/labels": promLabels,
  "GET /api/v1/label/{name}/values": promLabelValues,
  "GET /api/v1/series": promSeries,
  "POST /api/v1/series": promSeries,
  "GET /api/v1/metadata": () => promData({}),
  "GET /api/v1/query_exemplars": promQueryExemplars,
  "POST /api/v1/query_exemplars": promQueryExemplars,
  "GET /api/v1/status/buildinfo": promBuildInfo,
  "GET /api/echo": () => text(200, "echo"),
  "GET /api/status/buildinfo": tempoBuildInfo,
  "GET /api/traces/{id}": tempoTrace(false),
  "GET /api/v2/traces/{id}": tempoTrace(true),
  "GET /api/search": tempoSearch,
  "GET /api/search/tags": tempoTags(false),
  "GET /api/v2/search/tags": tempoTags(true),
  "GET /api/search/tag/{name}/values": tempoTagValues(false),
  "GET /api/v2/search/tag/{name}/values": tempoTagValues(true),
};

/** The pattern of the path of each route. A `{…}` part matches one segment of the path. */
const PATTERNS: readonly (readonly [string, RegExp, GrafanaRoute])[] = GRAFANA_ROUTES.map((route) => {
  const [method, path] = route.split(" ") as [string, string];
  const source = path.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{[a-z]+\}/g, "([^/]+)");
  return [method, new RegExp(`^${source}$`), route] as const;
});

/** The query routes of the sink. A Grafana pattern does not take them: `/api/traces/page` is not the trace `page`. */
const SINK_ROUTES: ReadonlySet<string> = new Set(QUERY_ROUTES);

/** This function gives the route of a method and a path, and the parameter of the path, or null for another request. */
export const grafanaRouteOf = (method: string, path: string): { readonly route: GrafanaRoute; readonly param: string } | null => {
  if (SINK_ROUTES.has(`${method} ${path}`)) return null;
  for (const [m, pattern, route] of PATTERNS) {
    if (m !== method) continue;
    const match = pattern.exec(path);
    if (match !== null) {
      try {
        return { route, param: match[1] === undefined ? "" : decodeURIComponent(match[1]) };
      } catch {
        return { route, param: "" };
      }
    }
  }
  return null;
};

/** The family of a route, for the shape of its error: Loki and Tempo answer text, Prometheus answers JSON. */
const isPrometheus = (route: GrafanaRoute): boolean => route.includes(" /api/v1/");

/**
 * This function answers one request of a Grafana API. A parameter that the route cannot read, or a query out of the
 * subset of the sink, gets 400 in the error shape of the API.
 */
export const grafanaAnswer = (db: DatabaseSync, route: GrafanaRoute, req: GrafanaRequest, nowMs: number): GrafanaReply => {
  try {
    return ANSWERS[route](db, req, nowMs);
  } catch (error) {
    if (error instanceof ParamError || error instanceof LogqlError || error instanceof PromqlError || error instanceof TraceqlError) {
      return isPrometheus(route) ? promError(400, "bad_data", error.message) : text(400, error.message);
    }
    throw error;
  }
};
