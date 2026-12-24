/**
 * Sample data for the demo and the tests. It has three services with log records, traces and metrics over the last
 * hour. A fixed rule makes them, with no random numbers. `sampleQuery` answers the routes as an otel-sink does, with
 * its filters. The records have the resource and the scope of their service, the spans have events and some have
 * links. The oldest records are as a sink before 0.4.10 gives them: no resource, no scope, no events and no links.
 * The metrics are in `sample-metrics.ts`.
 */
import { NOTE_KIND } from "./chart-events.ts";
import { attributeText, type LogRow, type Resource, type Scope, type SeriesRow, type ServiceRow, type SinkParams, type SinkQuery, type SinkRoute } from "./model.ts";
import { sampleAlertEvents, sampleAlerts } from "./sample-alerts.ts";
import { sampleExemplars, sampleMetricNames, samplePoints, samplePromql, sampleSeries } from "./sample-metrics.ts";
import { linksInto, sampleReceipt, sampleStitched, sampleStub, type SampleCall } from "./sample-junctions.ts";
import { sampleFlame, sampleFlameSpans } from "./sample-profiles.ts";
import { nameMatches, numberParam, SAMPLE_SERVICES, sampleWindow, scannerOf, seriesAnswer, traceRowOf, type SampleProblem } from "./sample-parts.ts";
import { sampleTraceql } from "./sample-traceql.ts";
import { spanPerson, type LinkedBy, type SpanLink, type SpanRow, type TraceDetail, type TraceRow } from "./traces.ts";

const SERVICES = SAMPLE_SERVICES;

/**
 * This function gives the resource of a sample service: 13 attributes, so the details fold the last 5. Each service
 * has its own version, host and process.
 */
export const sampleResource = (service: string): Resource => {
  const i = Math.max(0, SERVICES.indexOf(service as (typeof SERVICES)[number]));
  return {
    "service.name": service,
    "service.version": `1.${4 + i}.${i * 3}`,
    "service.instance.id": `${service}-7f9c${i}-${4100 + i * 17}`,
    "host.name": `${service}-7f9c${i}`,
    "process.pid": 4100 + i * 17,
    "deployment.environment.name": "demo",
    "host.arch": "amd64",
    "os.type": "linux",
    "process.runtime.name": "nodejs",
    "process.runtime.version": "24.11.0",
    "telemetry.sdk.language": "nodejs",
    "telemetry.sdk.name": "opentelemetry",
    "telemetry.sdk.version": "2.2.0",
  };
};

/**
 * This function gives the context keys of sample request `k`. The log records and the spans of one sample trace have the
 * same values, as records of one request do.
 */
const sampleContext = (k: number): Readonly<Record<string, string>> => ({
  "enduser.id": `user-${k % 7}`,
  "session.id": `session-${k % 23}`,
  "request.id": `request-${k}`,
  workspace: "demo",
  "client.address": `192.0.2.${1 + (k % 50)}`,
});

/** The scope of the sample log records */
const LOG_SCOPE: Scope = { name: "@mark1russell7/otel-ts", version: "0.16.5" };

/** The scope of the sample metric points */
const METRIC_SCOPE: Scope = { name: "@opentelemetry/instrumentation-runtime-node", version: "0.20.0" };

/** The records from this age on are as a sink before 0.4.10 gives them */
const OLD_MS = 50 * 60_000;

const BODIES: readonly (readonly [number, string])[] = [
  [9, "GET /api/cart 200"],
  [9, "order placed"],
  [5, "cache hit for sku list"],
  [13, "slow query on stock table"],
  [9, "POST /api/order 201"],
  [17, "payment provider answered 503"],
  [9, "stock reserved"],
  [5, "retry scheduled in 200 ms"],
  [13, "queue depth above 100"],
  [21, "worker stopped: out of memory"],
];

const hex = (n: number, digits: number): string => (n >>> 0).toString(16).padStart(8, "0").repeat(Math.ceil(digits / 8)).slice(0, digits);

/** This function gives the sample log records of the hour before `nowMs`: one record each 9 seconds, newest first. */
export const sampleLogs = (nowMs: number): LogRow[] =>
  Array.from({ length: 400 }, (_, i) => {
    const [severity, body] = BODIES[(i * 7) % BODIES.length] ?? [9, ""];
    const traced = i % 3 !== 0;
    return {
      timeMs: nowMs - i * 9_000 - (i % 5) * 700,
      service: SERVICES[i % SERVICES.length] ?? "checkout",
      severity,
      body,
      traceId: traced ? hex(0x5eed0000 + Math.floor(i / 2), 32) : null,
      // A span of sample trace i / 2: cart.load for an even record, stock.read for an odd one.
      spanId: traced ? hex(0xabc00000 + Math.floor(i / 2) * 16 + (i % 2 === 0 ? 1 : 3), 16) : null,
      attributes: { "code.function": `handler${i % 4}`, ...(traced && i * 9_000 < OLD_MS ? sampleContext(Math.floor(i / 2)) : {}) },
      resource: i * 9_000 >= OLD_MS ? null : sampleResource(SERVICES[i % SERVICES.length] ?? "checkout"),
      scope: i * 9_000 >= OLD_MS ? null : LOG_SCOPE,
    };
  });

/** The names of the root spans of the sample traces */
const ROOTS = ["GET /api/cart", "POST /api/order", "GET /api/stock"] as const;

/** The count of the sample traces: one each 18 seconds of the hour */
const TRACES = 200;

/** The trace id of sample trace `k`: the trace id of the sample log records `2k` and `2k + 1` */
const traceIdOf = (k: number): string => hex(0x5eed0000 + k, 32);

/** The span id of span `n` of sample trace `k` */
const spanIdOf = (k: number, n: number): string => hex(0xabc00000 + k * 16 + n, 16);

/** This function gives the junction of sample trace `k`, when its request starts a receipt job. One of 11 young requests does. */
const callOf = (k: number): SampleCall | undefined =>
  k >= 0 && k % 11 === 4 && k * 18_000 < OLD_MS
    ? { stub: { traceId: traceIdOf(k), spanId: spanIdOf(k, 6) }, root: { traceId: hex(0x0ece0000 + k, 32), spanId: hex(0x0ece0000 + k * 16, 16) } }
    : undefined;

/** This function gives the trace and the root span of the sample request nearest to a time: one starts each 18 seconds. */
const sampleRequestAt = (nowMs: number, timeMs: number): { readonly traceId: string; readonly spanId: string } => {
  const k = Math.min(TRACES - 1, Math.max(0, Math.round((nowMs - 400 - timeMs) / 18_000)));
  return { traceId: traceIdOf(k), spanId: spanIdOf(k, 0) };
};

/** The scope of each span of a sample trace, by its number: HTTP for the servers, a database and a cache client */
const SPAN_SCOPES: readonly Scope[] = [
  { name: "@opentelemetry/instrumentation-http", version: "0.205.0" },
  { name: "@opentelemetry/instrumentation-http", version: "0.205.0" },
  { name: "@opentelemetry/instrumentation-pg", version: "0.57.0" },
  { name: "@opentelemetry/instrumentation-http", version: "0.205.0" },
  { name: "@opentelemetry/instrumentation-ioredis", version: "0.53.0" },
  { name: "gateway", version: null },
];

/**
 * This function gives the links of span `n` of sample trace `k`. The trace after a failed trace retries it: its root
 * links to the root of the failed trace. The failed span links to the same span of the trace before it, which is in
 * the store. It also links to a job trace that is not in the store.
 */
const sampleLinks = (k: number, n: number): SpanLink[] => {
  if (n === 0 && (k + 1) % 11 === 0 && k + 1 < TRACES) return [{ traceId: traceIdOf(k + 1), spanId: spanIdOf(k + 1, 0), attributes: { "link.reason": "retry of a failed request" } }];
  if (n !== 3 || k % 11 !== 0) return [];
  return [
    ...(k + 1 < TRACES ? [{ traceId: traceIdOf(k + 1), spanId: spanIdOf(k + 1, 3), attributes: { "link.reason": "same cart, the request before" } }] : []),
    { traceId: hex(0x0dd00000 + k, 32), spanId: hex(0x0dd00000 + k, 16), attributes: { "link.reason": "the stock refresh job" } },
  ];
};
/**
 * This function gives the spans of sample trace `k`: the gateway, then checkout with a database call, then inventory
 * with a cache call. Each eleventh trace fails in inventory. Some requests start a receipt job in its own trace.
 */
export const sampleSpans = (nowMs: number, k: number): SpanRow[] => {
  const traceId = traceIdOf(k);
  const t0 = nowMs - k * 18_000 - 400;
  const total = 40 + ((k * 37) % 260);
  const inner = total - 8;
  const failed = k % 11 === 0;
  // The oldest traces are as a sink before 0.4.10 gives them.
  const old = k * 18_000 >= OLD_MS;
  const span = (n: number, parent: number | null, service: string, name: string, kind: number, start: number, duration: number, status = 0): SpanRow => ({
    traceId,
    spanId: spanIdOf(k, n),
    parentId: parent === null ? null : spanIdOf(k, parent),
    service,
    name,
    kind,
    startMs: t0 + start,
    durationMs: duration,
    status,
    attributes: {
      ...(n === 0 ? { "http.request.method": ROOTS[k % 3]?.split(" ")[0] ?? "GET", "http.response.status_code": failed ? 503 : 200 } : {}),
      ...(old ? {} : sampleContext(k)),
    },
    statusMessage: status === 2 ? (n === 0 ? "upstream answered 503" : "stock service answered 503") : null,
    resource: old ? null : sampleResource(service),
    scope: old ? null : (SPAN_SCOPES[n] ?? null),
    events: old ? [] : sampleEvents(n, t0 + start, duration, status === 2),
    links: old ? [] : sampleLinks(k, n),
  });
  const call = callOf(k);
  return [
    span(0, null, "gateway", ROOTS[k % 3] ?? "GET /api/cart", 2, 0, total, failed ? 2 : 0),
    span(1, 0, "checkout", "cart.load", 2, 3, inner),
    span(2, 1, "checkout", "SELECT cart", 3, 5, inner * 0.4),
    span(3, 1, "inventory", "stock.read", 2, 5 + inner * 0.45, inner * 0.45, failed ? 2 : 0),
    span(4, 3, "inventory", "redis GET", 3, 6 + inner * 0.45, 2),
    span(5, 0, "gateway", "render", 1, total - 4, 3),
    ...(call === undefined ? [] : [sampleStub(span(6, 1, "checkout", "start receipt", 4, inner, 1), call)]),
  ];
};

/**
 * This function gives the events of span `n` of a sample trace. Each stock read has a cache miss, and a failed child
 * span has an exception near its end.
 */
const sampleEvents = (n: number, startMs: number, durationMs: number, failed: boolean): SpanRow["events"] => [
  ...(n === 3 ? [{ timeMs: startMs + durationMs * 0.1, name: "cache miss", attributes: { "cache.key": "stock:sku-list" } }] : []),
  ...(failed && n !== 0
    ? [{ timeMs: startMs + durationMs * 0.9, name: "exception", attributes: { "exception.type": "UpstreamError", "exception.message": "stock service answered 503" } }]
    : []),
];

/** This function gives the stub of sample trace `k`, or undefined for a request with no receipt job. */
const stubOf = (nowMs: number, k: number): { readonly span: SpanRow; readonly call: SampleCall } | undefined => {
  const call = callOf(k);
  const span = call === undefined ? undefined : sampleSpans(nowMs, k).find((s) => s.spanId === call.stub.spanId);
  return call === undefined || span === undefined ? undefined : { span, call };
};

/** This function gives the links into sample trace `k` from the spans of the sample traces, as the route `trace` gives them. */
const sampleLinkedBy = (nowMs: number, k: number): LinkedBy[] => {
  const id = traceIdOf(k);
  const stub = stubOf(nowMs, k);
  // A link of the sample goes at most one trace back: only traces k - 1 and k can link into trace k. The receipt of the request links to it too.
  return [
    ...[k - 1, k].filter((j) => j >= 0 && j < TRACES).flatMap((j) => linksInto(sampleSpans(nowMs, j), id)),
    ...(stub === undefined ? [] : linksInto(sampleReceipt(stub.span, stub.call), id)),
  ];
};

/** This function gives the answer of the route `trace` for a trace id: a sample request, a receipt job or no spans. */
const sampleDetail = (nowMs: number, id: string, logs: readonly LogRow[]): TraceDetail => {
  const of = logs.filter((r) => r.traceId === id).sort((a, b) => a.timeMs - b.timeMs);
  const all = Array.from({ length: TRACES }, (_, k) => k);
  const k = all.find((j) => traceIdOf(j) === id);
  if (k !== undefined) return { spans: sampleSpans(nowMs, k), logs: of, linkedBy: sampleLinkedBy(nowMs, k) };
  const job = all.find((j) => callOf(j)?.root.traceId === id);
  const stub = job === undefined ? undefined : stubOf(nowMs, job);
  if (stub === undefined) return { spans: [], logs: of, linkedBy: [] };
  return { spans: sampleReceipt(stub.span, stub.call), logs: of, linkedBy: linksInto([stub.span], id) };
};

/** This function gives the sample traces of the hour before `nowMs`, newest first, as the route `traces` gives them. */
export const sampleTraces = (nowMs: number): TraceRow[] =>
  Array.from({ length: TRACES }, (_, k) => traceRowOf(sampleSpans(nowMs, k)));

/** This function gives the span counts of the sample services. */
export const sampleServices = (): ServiceRow[] => SERVICES.map((service, i) => ({ service, spans: 1200 - i * 300, failed: 12 + i * 9 }));

/** The bytes of one row of the sample data in the answer of `sampleStats` */
const SAMPLE_ROW_BYTES = 200;

/** This function gives a sample answer of the route `stats`: the size of each signal of the sample data. The sizes do not change. */
export const sampleStats = (nowMs: number): { readonly sizes: Readonly<Record<string, unknown>>; readonly fileBytes: number } => {
  const size = (rows: number): { rows: number; bytes: number } => ({ rows, bytes: rows * SAMPLE_ROW_BYTES });
  const sizes = {
    spans: size(SERVICES.length * 1200),
    logs: size(sampleLogs(nowMs).length),
    points: size(sampleSeries(nowMs).length),
    profiles: size(1),
    events: {},
  };
  return { sizes, fileBytes: 1_000_000 };
};

const SHAPE_LAG_MS = 5 * 60 * 1000;

/**
 * This function gives a sample answer of the route `trace-shape/ratchet`: 30 daily runs, the newest 3 hours before
 * `nowMs`. The service `checkout` holds each measure. The service `inventory` has a loss of its share of deep traces.
 * The service `gateway` stopped its traces 2 runs before, so its share of deep traces is quiet. The service
 * `mailer` is retired, so it has no verdict.
 */
export const sampleShapeRecord = (nowMs: number): unknown => {
  const at = new Date(nowMs - 3 * 60 * 60 * 1000 - SHAPE_LAG_MS).toISOString();
  const verdict = (service: string, measure: string, unit: string, better: string, state: string, value: number, level: number, limit: number) => ({
    service,
    measure,
    unit,
    better,
    at,
    silentRuns: 0,
    longestGap: 0,
    quiet: false,
    ratchet: { n: 30, state, value, level, noise: 0, band: 0, limit, steps: [] },
  });
  const loss = verdict("inventory", "deep.share", "1", "higher", "loss", 0.42, 0.78, 0.75);
  const quiet = {
    ...verdict("gateway", "deep.share", "1", "higher", "hold", 0.66, 0.66, 0.64),
    at: new Date(Date.parse(at) - 2 * 24 * 60 * 60 * 1000).toISOString(),
    silentRuns: 2,
    quiet: true,
  };
  return {
    runs: 30,
    lastMs: Date.parse(at),
    verdicts: [
      verdict("checkout", "spans_per_trace.p50", "{span}", "higher", "hold", 6, 6, 6),
      verdict("checkout", "deep.share", "1", "higher", "gain", 0.91, 0.91, 0.89),
      verdict("checkout", "orphans.share", "1", "lower", "hold", 0.01, 0.01, 0.02),
      quiet,
      verdict("inventory", "spans_per_trace.p50", "{span}", "higher", "hold", 4, 4, 4),
      loss,
      verdict("inventory", "secrets.count", "{string}", "lower", "hold", 0, 0, 0),
    ],
    losses: [quiet, loss],
    retired: [{ service: "mailer", atMs: Date.parse(at) - 9 * 24 * 60 * 60 * 1000, reason: "replaced by the queue worker" }],
  };
};

/** One sample edge: the client, the server, the calls, the errors, the p50 and the p95 */
const SAMPLE_EDGES: readonly (readonly [string, string, number, number, number, number])[] = [
  ["gateway", "checkout", 5400, 12, 38, 120],
  ["gateway", "inventory", 9000, 0, 9, 22],
  ["checkout", "payments", 2100, 63, 140, 610],
  ["checkout", "inventory", 2100, 0, 7, 18],
  ["payments", "ledger", 2040, 0, 21, 55],
];

/**
 * This function gives a sample answer of the route `service-graph` for the window of `params` (the last hour by
 * default): five services, and errors on the calls from `checkout` to `payments`. With `service`, it keeps the edges
 * of that service.
 */
export const sampleServiceGraph = (params: SinkParams = {}): unknown => {
  const since = numberParam(params, "since");
  const until = numberParam(params, "until");
  const seconds = since === undefined || until === undefined || until <= since ? 3600 : (until - since) / 1000;
  const service = typeof params["service"] === "string" && params["service"] !== "" ? params["service"] : undefined;
  const edges = SAMPLE_EDGES.filter(([client, server]) => service === undefined || client === service || server === service).map(
    // The sink takes the quantiles of the newest 1000 calls of each edge.
    ([client, server, calls, errors, p50Ms, p95Ms]) => ({ client, server, calls, ratePerS: calls / seconds, errors, errorShare: errors / calls, p50Ms, p95Ms, sampled: Math.min(calls, 1000) }),
  );
  const names = [...new Set(edges.flatMap((edge) => [edge.client, edge.server]))].sort();
  const nodes = names.map((name) => ({
    service: name,
    spans: SAMPLE_EDGES.filter(([, server]) => server === name).reduce((sum, edge) => sum + edge[2], name === "gateway" ? 14_400 : 0),
    errors: SAMPLE_EDGES.filter(([, server]) => server === name).reduce((sum, edge) => sum + edge[3], 0),
  }));
  return { nodes, edges, truncated: false };
};

/**
 * This function gives a query function over the sample data that ends at `nowMs`. As the sink does, it filters the logs
 * by `since`, `until`, `service`, `severity` and `limit`.
 *
 * The routes `logql`, `promql` and `traceql` answer only a small part of their languages. Their refusals say that the
 * demo has no sink. The route `names` answers the names of the sample metrics, and with `of=labels` the attribute keys
 * and the values of the sample log records. The route `points` answers the points of the sample metrics. The route
 * `flame` answers one fixed flame graph.
 * The route `stats` answers sizes that do not change, so the live mode of a dashboard reads each panel one time.
 * The route `trace-shape/ratchet` answers a record of daily checks with one loss and one quiet measure.
 * The route `service-graph` answers a graph of five services with errors on one edge.
 * The route `exemplars` answers exemplars of the sample metrics, and each one names the root span of a sample trace.
 * The routes `logs/page` and `traces/page` answer pages with a total and a cursor, as the sink does.
 * The route `chart-events` answers a deploy with a region, a CI run with a link, a restart, an alert and a note.
 * A route with no sample data answers an empty array.
 */
export const sampleQuery = (nowMs: number): SinkQuery => {
  const logs = sampleLogs(nowMs);
  const traces = sampleTraces(nowMs);
  const metrics = sampleSeries(nowMs);
  return async (route: SinkRoute, params: SinkParams): Promise<unknown> => {
    if (route === "names") return params["of"] === "labels" ? sampleLabels(nowMs, logs, params) : sampleMetricNames(nowMs, metrics, params);
    if (route === "promql") return samplePromql(nowMs, metrics, params);
    if (route === "exemplars") return sampleExemplars(nowMs, metrics, params, (timeMs) => sampleRequestAt(nowMs, timeMs));
    if (route === "points") return samplePoints(nowMs, metrics, params).map((p) => ({ ...p, resource: nowMs - p.timeMs >= OLD_MS ? null : sampleResource(p.service), scope: nowMs - p.timeMs >= OLD_MS ? null : METRIC_SCOPE }));
    if (route === "services") return sampleServices();
    if (route === "stats") return sampleStats(nowMs);
    if (route === "traces") return searchTraces(nowMs, traces, params).slice(0, numberParam(params, "limit") ?? 100);
    if (route === "traces/page") return samplePage(searchTraces(nowMs, traces, params), "traces", params);
    if (route === "logs/page") return samplePage(filterLogs(nowMs, logs, params), "logs", params);
    if (route === "trace") return sampleDetail(nowMs, String(params["id"] ?? "").toLowerCase(), logs);
    if (route === "trace/stitched") return sampleStitched(params, (id) => sampleDetail(nowMs, id, logs));
    if (route === "logql") return sampleLogql(nowMs, logs, params);
    if (route === "traceql") return sampleTraceql(nowMs, traces.map((_, k) => sampleSpans(nowMs, k)), params);
    if (route === "flame") return sampleFlame(params);
    if (route === "flame/spans") return sampleFlameSpans(params, traces.flatMap((_, k) => sampleSpans(nowMs, k)));
    if (route === "trace-shape/ratchet") return sampleShapeRecord(nowMs);
    if (route === "coverage/floors") return sampleCoverage(nowMs);
    if (route === "service-graph") return sampleServiceGraph(params);
    if (route === "chart-events") return sampleChartEvents(nowMs, params);
    if (route === "alerts") return sampleAlerts(nowMs);
    if (route === "events") return sampleAlertEvents(nowMs, params);
    if (route !== "logs") return [];
    return filterLogs(nowMs, logs, params).slice(0, numberParam(params, "limit") ?? 100);
  };
};

/**
 * This function gives the sample answer of the route `coverage/floors`: a check of 20 minutes before `nowMs` with one
 * broken floor, one service with no logs, one metric over its budget and one service that loses spans.
 */
export const sampleCoverage = (nowMs: number): unknown => {
  const atMs = nowMs - 20 * 60_000;
  const reading = (service: string, signal: string, key: string, share: number, records: number, measured: number | null, holds: boolean, better?: string) => ({
    floor: { service, signal, key, share, ...(better === undefined ? {} : { better }) },
    records,
    share: measured,
    holds,
  });
  const readings = [
    reading("checkout", "spans", "service.version", 1, 1840, 1, true),
    reading("checkout", "logs", "trace_id", 0.9, 412, 0.63, false),
    reading("payments", "logs", "trace_id", 0.9, 0, null, false),
    reading("payments", "metrics", "user.id", 0, 960, 0, true, "lower"),
  ];
  const limit = (service: string | undefined, measure: string, unit: string, better: string, most: number, value: number | null, holds: boolean) => ({
    limit: { ...(service === undefined ? {} : { service }), measure, limit: most },
    unit,
    better,
    value,
    holds,
  });
  const limits = [
    limit(undefined, "cross_service.traces", "{trace}", "higher", 50, 312, true),
    limit("checkout", "deep.share", "1", "higher", 0.8, 0.94, true),
    limit("checkout", "orphans.share", "1", "lower", 0.02, 0.004, true),
    limit("payments", "lost.spans", "{span}", "lower", 0, 27, false),
    limit("payments", "lag.spans", "s", "lower", 60, 6.5, true),
  ];
  const budgets = [{ series: 200 }, { metric: "http.server.request.duration", series: 1000 }];
  return {
    floors: readings.map((one) => one.floor),
    budgets,
    limits: limits.map((one) => one.limit),
    last: {
      atMs,
      sinceMs: atMs - 60 * 60_000,
      readings,
      breaks: readings.filter((one) => !one.holds),
      overruns: [{ service: "gateway", metric: "queue.depth", series: 318, points: 1204, budget: budgets[0] }],
      limits,
      limitBreaks: limits.filter((one) => !one.holds),
    },
  };
};

/**
 * This function gives the sample events of the charts in the range of `since` and `until`, with the filter `service`:
 * a deploy with a region, a CI run with a link, a restart, an alert and a note. The answer has the shape of the route
 * `chart-events` of the sink.
 */
export const sampleChartEvents = (nowMs: number, params: SinkParams): unknown => {
  const since = numberParam(params, "since") ?? nowMs - 3_600_000;
  const until = numberParam(params, "until") ?? nowMs;
  const service = params["service"];
  const minute = 60_000;
  const event = (kind: string, ago: number, text: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({
    id: null,
    kind,
    timeMs: nowMs - ago * minute,
    timeEndMs: null,
    text,
    tags: [kind],
    service: "checkout",
    url: null,
    traceId: null,
    spanId: null,
    login: null,
    attributes: {},
    ...more,
  });
  const all = [
    event("alert.fired", 9, "checkout error rate over 5%", { service: "api" }),
    event(NOTE_KIND, 22, "Load test starts", { id: 1, service: null, login: "sample", tags: [NOTE_KIND, "test"] }),
    event("restart.service", 31, "checkout restarted after the deploy"),
    event("ci.run", 44, "CI run 812 passed", { service: "ci", url: "https://example.com/ci/812", timeEndMs: nowMs - 39 * minute }),
    event("deploy.site", 52, "checkout 2.4.0 deployed", { url: "https://example.com/deploys/2.4.0", timeEndMs: nowMs - 50 * minute, tags: ["deploy.site", "prod"] }),
  ].filter((e) => (e["timeEndMs"] === null ? Number(e["timeMs"]) : Number(e["timeEndMs"])) >= since && Number(e["timeMs"]) < until && (service === undefined || e["service"] === null || e["service"] === service));
  const kinds = [...new Set(all.map((e) => String(e["kind"])))].map((kind) => ({ kind, count: all.filter((e) => e["kind"] === kind).length }));
  return { annotations: all, kinds, truncated: false };
};

/** The sample log records that match the filters `since`, `until`, `service` and `severity` of the route `logs`, newest first */
const filterLogs = (nowMs: number, logs: readonly LogRow[], params: SinkParams): LogRow[] => {
  const since = numberParam(params, "since") ?? nowMs - 3_600_000;
  const until = numberParam(params, "until") ?? nowMs;
  const severity = numberParam(params, "severity");
  const service = params["service"];
  return logs
    .filter((r) => r.timeMs >= since && r.timeMs <= until)
    .filter((r) => service === undefined || r.service === service)
    .filter((r) => severity === undefined || (r.severity ?? 0) >= severity);
};

/**
 * This function gives one page of the matches in the shape of a page route of the sink: the rows in the field `field`,
 * `total` and `next`. The sample data does not change, so its cursor is the position of the next row. A sink uses a
 * cursor of the time and the row of the last record.
 */
const samplePage = <T>(all: readonly T[], field: string, params: SinkParams): Record<string, unknown> => {
  const limit = numberParam(params, "limit") ?? 100;
  const from = Number(params["cursor"] ?? 0);
  const start = Number.isSafeInteger(from) && from > 0 ? from : 0;
  const rows = all.slice(start, start + limit);
  return { [field]: rows, total: all.length, next: start + limit < all.length ? String(start + limit) : null };
};

/** The trace search of the sample: the filters of the route `traces` of the sink over the spans of each trace, with no limit. */
const searchTraces = (nowMs: number, traces: readonly TraceRow[], params: SinkParams): TraceRow[] => {
  const since = numberParam(params, "since") ?? nowMs - 3_600_000;
  const until = numberParam(params, "until") ?? nowMs;
  const minMs = numberParam(params, "minMs");
  const status = numberParam(params, "status");
  const service = params["service"];
  const name = params["name"];
  const enduser = params["enduser"];
  return traces
    .filter((_, k) =>
      sampleSpans(nowMs, k).some(
        (s) =>
          s.startMs >= since &&
          s.startMs < until &&
          (service === undefined || s.service === service) &&
          (name === undefined || nameMatches(s.name, String(name))) &&
          (minMs === undefined || s.durationMs >= minMs) &&
          (status === undefined || s.status === status) &&
          (enduser === undefined || spanPerson(s) === enduser),
      ),
    );
};

/** The part of LogQL that the sample answers. A sink answers a larger part. */
const SAMPLE_SUBSET = "The demo has no sink. Its sample answers only a stream selector, line filters, label filters and count_over_time with sum by (service)";

/** The parts of a query that the sample runs */
interface SamplePlan {
  /** The test of a record, from the matchers of the stream selector */
  readonly selector: (record: LogRow) => boolean;
  /** The tests of the body of a record, from the line filters */
  readonly lines: readonly ((body: string) => boolean)[];
  /** The tests of a record, from the label filters */
  readonly labels: readonly ((record: LogRow) => boolean)[];
  /** The range of count_over_time and the labels of its series, or null for a log query */
  readonly metric: { readonly rangeMs: number; readonly byService: boolean } | null;
}

/**
 * This function reads a query of the sample subset of LogQL. It throws a `SampleProblem` at the first part that the
 * sample does not answer. It is not the grammar of LogQL: a sink reads each query with the grammar of Grafana.
 */
const samplePlan = (query: string): SamplePlan => {
  const { at, take, need, quoted, regex, matcher, range, refusal } = scannerOf(query, SAMPLE_SUBSET);
  const sum = take(/sum\b/) !== undefined;
  const byService = !sum || take(/by\s*\(\s*service\s*\)/) !== undefined;
  if (sum) need(/\(/, "(");
  const metric = take(/count_over_time\b/) !== undefined;
  if (sum && !metric) throw refusal("count_over_time", at());
  if (metric) need(/\(/, "(");
  need(/\{/, "a stream selector {service=...}");
  // A selector matches all of a value, a line filter a part. A missing label has the value "", as in the sink.
  const matchers: ((record: LogRow) => boolean)[] = [];
  do {
    const name = need(/[A-Za-z_][A-Za-z0-9_]*/, "a label name")[0];
    const test = matcher();
    matchers.push((record) => test(sampleLabel(record, name)));
  } while (take(/,/) !== undefined);
  need(/\}/, "}");
  const lines: ((body: string) => boolean)[] = [];
  const labels: ((record: LogRow) => boolean)[] = [];
  // A line filter, or the `|` of a label filter: a label name and a matcher come after it. Other stages stay out.
  const stage = /\|=|!=|\|~|!~|\|(?=\s*[A-Za-z_][A-Za-z0-9_]*\s*(?:=~|!~|!=|=(?!=)))/;
  for (let filter = take(stage); filter !== undefined; filter = take(stage)) {
    const lineOp = filter[0];
    if (lineOp === "|") {
      // A label filter: a label of the record, an operator and a quoted value
      const label = need(/[A-Za-z_][A-Za-z0-9_]*/, "a label filter such as code_function=\"handler0\"")[0];
      const test = matcher();
      labels.push((record) => test(sampleLabel(record, label)));
      continue;
    }
    const textAt = at();
    const text = quoted();
    const linePattern = lineOp.endsWith("~") ? regex(text, false, textAt) : undefined;
    lines.push((body) => (linePattern === undefined ? body.includes(text) : linePattern.test(body)) === !lineOp.startsWith("!"));
  }
  let rangeMs = 0;
  if (metric) {
    rangeMs = range();
    need(/\)/, ")");
    if (sum) need(/\)/, ")");
  }
  if (at() < query.length) throw refusal(metric ? "the end of the query" : "a line filter |=, !=, |~ or !~, or a label filter", at());
  return { selector: (record) => matchers.every((m) => m(record)), lines, labels, metric: metric ? { rangeMs, byService } : null };
};

/**
 * This function gives the value of a stream label of a sample record, as the sink reads it: the service for `service`
 * and `service_name`, else the attribute with the name of the label, or with each `_` of the name as a dot. A missing
 * label gives "".
 */
const sampleLabel = (record: LogRow, name: string): string => {
  if (name === "service" || name === "service_name") return record.service;
  const value = record.attributes[name] ?? record.attributes[name.replaceAll("_", ".")];
  return value === undefined || value === null ? "" : attributeText(value);
};

/**
 * The route `names` of the sample with `of=labels`: the attribute keys of the sample log records, or the values of the
 * key `label`, each with its count, its newest time and its services. The label `service` gives the services.
 */
const sampleLabels = (nowMs: number, logs: readonly LogRow[], params: SinkParams): unknown => {
  const { since, until, limit, service } = sampleWindow(nowMs, params);
  const label = params["label"] === undefined ? undefined : String(params["label"]);
  const rows = new Map<string, { count: number; lastMs: number; readonly services: Set<string> }>();
  const add = (name: string, record: LogRow): void => {
    const row = rows.get(name) ?? { count: 0, lastMs: 0, services: new Set<string>() };
    rows.set(name, row);
    row.count += 1;
    row.lastMs = Math.max(row.lastMs, record.timeMs);
    row.services.add(record.service);
  };
  for (const record of logs) {
    if (record.timeMs < since || record.timeMs >= until || (service !== undefined && record.service !== service)) continue;
    if (label === "service") add(record.service, record);
    else if (label === undefined) for (const key of Object.keys(record.attributes)) add(key, record);
    else if (record.attributes[label] !== undefined && record.attributes[label] !== null) add(attributeText(record.attributes[label]), record);
  }
  return [...rows]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, limit)
    .map(([name, row]) => ({ name, count: row.count, lastMs: row.lastMs, services: [...row.services].sort() }));
};

/**
 * The route `logql` of the sample. It answers only a small part of LogQL from the sample log records. The part is a
 * stream selector, line filters, label filters with `=`, `!=`, `=~` or `!~`, and `count_over_time` with `sum` or `sum by (service)`. It refuses each other query with a
 * 400 answer, as a sink does. The text of the refusal says that the demo has no sink.
 */
const sampleLogql = (nowMs: number, logs: readonly LogRow[], params: SinkParams): unknown => {
  const query = String(params["query"] ?? "");
  if (query.trim() === "") throw { problems: ["query must be a LogQL query of 1 to 4096 characters"] } satisfies SampleProblem;
  const plan = samplePlan(query);
  const window = sampleWindow(nowMs, params);
  const { since, until, limit, service } = window;
  const match = (r: LogRow): boolean => (service === undefined || r.service === service) && plan.selector(r) && plan.lines.every((line) => line(r.body)) && plan.labels.every((label) => label(r));
  if (plan.metric === null) {
    const all = logs.filter((r) => r.timeMs >= since && r.timeMs <= until && match(r));
    return { kind: "logs", ...(params["pages"] === "true" ? samplePage(all, "records", params) : { records: all.slice(0, limit) }) };
  }
  const { rangeMs, byService } = plan.metric;
  const matched = logs.filter(match);
  const groups = byService ? [...new Set(matched.map((r) => r.service))].sort() : [undefined];
  const series: SeriesRow[] = groups.map((group) => ({
    labels: group === undefined ? {} : { service: group },
    points: window.times.map((t) => ({ timeMs: t, value: matched.filter((r) => (group === undefined || r.service === group) && r.timeMs > t - rangeMs && r.timeMs <= t).length })),
  }));
  return seriesAnswer(window, series);
};
