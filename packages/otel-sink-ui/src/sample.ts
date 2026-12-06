/**
 * Sample data for the demo and the tests. It has three services with log records and traces over the last hour. A fixed
 * rule makes them, with no random numbers. `sampleQuery` answers the routes as an otel-sink does, with its filters.
 * The records have the resource and the scope of their service, the spans have events and some have links. The
 * oldest records are as a sink before 0.4.10 gives them: no resource, no scope, no events and no links.
 */
import type { LogRow, Resource, Scope, SeriesRow, ServiceRow, SinkParams, SinkQuery, SinkRoute } from "./model.ts";
import type { LinkedBy, SpanLink, SpanRow, TraceDetail, TraceRow } from "./traces.ts";

const SERVICES = ["checkout", "inventory", "gateway"] as const;

/**
 * This function gives the resource of a sample service: 12 attributes, so the details fold the last 4. Each service
 * has its own version, host and process.
 */
export const sampleResource = (service: string): Resource => {
  const i = Math.max(0, SERVICES.indexOf(service as (typeof SERVICES)[number]));
  return {
    "service.name": service,
    "service.version": `1.${4 + i}.${i * 3}`,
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

/** The scope of the sample log records */
const LOG_SCOPE: Scope = { name: "@mark1russell7/otel-ts", version: "0.16.5" };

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
      attributes: { "code.function": `handler${i % 4}` },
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
 * links to the root of the failed trace. The failed span links to the same span of the trace before it, which the
 * store has, and to a job trace that the store does not have.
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
 * with a cache call. Each eleventh trace fails in inventory.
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
    attributes: n === 0 ? { "http.request.method": ROOTS[k % 3]?.split(" ")[0] ?? "GET", "http.response.status_code": failed ? 503 : 200 } : {},
    statusMessage: status === 2 ? (n === 0 ? "upstream answered 503" : "stock service answered 503") : null,
    resource: old ? null : sampleResource(service),
    scope: old ? null : (SPAN_SCOPES[n] ?? null),
    events: old ? [] : sampleEvents(n, t0 + start, duration, status === 2),
    links: old ? [] : sampleLinks(k, n),
  });
  return [
    span(0, null, "gateway", ROOTS[k % 3] ?? "GET /api/cart", 2, 0, total, failed ? 2 : 0),
    span(1, 0, "checkout", "cart.load", 2, 3, inner),
    span(2, 1, "checkout", "SELECT cart", 3, 5, inner * 0.4),
    span(3, 1, "inventory", "stock.read", 2, 5 + inner * 0.45, inner * 0.45, failed ? 2 : 0),
    span(4, 3, "inventory", "redis GET", 3, 6 + inner * 0.45, 2),
    span(5, 0, "gateway", "render", 1, total - 4, 3),
  ];
};

/**
 * This function gives the events of span `n` of a sample trace: a cache miss in each stock read, and an exception near
 * the end of a failed child span.
 */
const sampleEvents = (n: number, startMs: number, durationMs: number, failed: boolean): SpanRow["events"] => [
  ...(n === 3 ? [{ timeMs: startMs + durationMs * 0.1, name: "cache miss", attributes: { "cache.key": "stock:sku-list" } }] : []),
  ...(failed && n !== 0
    ? [{ timeMs: startMs + durationMs * 0.9, name: "exception", attributes: { "exception.type": "UpstreamError", "exception.message": "stock service answered 503" } }]
    : []),
];

/** This function gives the links into sample trace `k` from the spans of the sample traces, as the route `trace` gives them. */
const sampleLinkedBy = (nowMs: number, k: number): LinkedBy[] => {
  const id = traceIdOf(k);
  // A link of the sample goes at most one trace back: only traces k - 1 and k can link into trace k.
  return [k - 1, k]
    .filter((j) => j >= 0 && j < TRACES)
    .flatMap((j) => sampleSpans(nowMs, j).flatMap((s) => s.links.filter((l) => l.traceId === id).map((l) => ({ traceId: s.traceId, spanId: s.spanId, linkedSpanId: l.spanId, attributes: l.attributes }))));
};

/** This function gives the sample traces of the hour before `nowMs`, newest first, as the route `traces` gives them. */
export const sampleTraces = (nowMs: number): TraceRow[] =>
  Array.from({ length: TRACES }, (_, k) => {
    const spans = sampleSpans(nowMs, k);
    const root = spans[0];
    return {
      traceId: traceIdOf(k),
      service: root?.service ?? "gateway",
      name: root?.name ?? "",
      startMs: root?.startMs ?? nowMs,
      durationMs: root?.durationMs ?? 0,
      spans: spans.length,
      failed: spans.filter((s) => s.status === 2).length,
      services: [...new Set(spans.map((s) => s.service))].sort(),
    };
  });

/** This function tells if a span name matches a pattern of the sink: one name, or a prefix with a last `*`. */
const nameMatches = (name: string, pattern: string): boolean => (pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern);

/** This function gives the span counts of the sample services. */
export const sampleServices = (): ServiceRow[] => SERVICES.map((service, i) => ({ service, spans: 1200 - i * 300, failed: 12 + i * 9 }));

const numberParam = (params: SinkParams, key: string): number | undefined => {
  const value = params[key];
  return value === undefined ? undefined : Number(value);
};

/**
 * This function gives a query function over the sample data that ends at `nowMs`. It filters the logs by `since`,
 * `until`, `service`, `severity` and `limit`, as the sink does. The route `logql` answers only a small part of LogQL. Its
 * refusals say that the demo has no sink. A route with no sample data answers an empty array.
 */
export const sampleQuery = (nowMs: number): SinkQuery => {
  const logs = sampleLogs(nowMs);
  const traces = sampleTraces(nowMs);
  return async (route: SinkRoute, params: SinkParams): Promise<unknown> => {
    if (route === "services") return sampleServices();
    if (route === "traces") return searchTraces(nowMs, traces, params);
    if (route === "trace") {
      const id = String(params["id"] ?? "").toLowerCase();
      const k = traces.findIndex((t) => t.traceId === id);
      return {
        spans: k < 0 ? [] : sampleSpans(nowMs, k),
        logs: logs.filter((r) => r.traceId === id).sort((a, b) => a.timeMs - b.timeMs),
        linkedBy: k < 0 ? [] : sampleLinkedBy(nowMs, k),
      } satisfies TraceDetail;
    }
    if (route === "logql") return sampleLogql(nowMs, logs, params);
    if (route !== "logs") return [];
    const since = numberParam(params, "since") ?? nowMs - 3_600_000;
    const until = numberParam(params, "until") ?? nowMs;
    const severity = numberParam(params, "severity");
    const limit = numberParam(params, "limit") ?? 100;
    const service = params["service"];
    return logs
      .filter((r) => r.timeMs >= since && r.timeMs <= until)
      .filter((r) => service === undefined || r.service === service)
      .filter((r) => severity === undefined || (r.severity ?? 0) >= severity)
      .slice(0, limit);
  };
};

/** The trace search of the sample: the filters of the route `traces` of the sink over the spans of each trace. */
const searchTraces = (nowMs: number, traces: readonly TraceRow[], params: SinkParams): TraceRow[] => {
  const since = numberParam(params, "since") ?? nowMs - 3_600_000;
  const until = numberParam(params, "until") ?? nowMs;
  const minMs = numberParam(params, "minMs");
  const status = numberParam(params, "status");
  const limit = numberParam(params, "limit") ?? 100;
  const service = params["service"];
  const name = params["name"];
  return traces
    .filter((_, k) =>
      sampleSpans(nowMs, k).some(
        (s) =>
          s.startMs >= since &&
          s.startMs < until &&
          (service === undefined || s.service === service) &&
          (name === undefined || nameMatches(s.name, String(name))) &&
          (minMs === undefined || s.durationMs >= minMs) &&
          (status === undefined || s.status === status),
      ),
    )
    .slice(0, limit);
};

/** A 400 answer of the sample, in the shape of a 400 answer of the route `logql` of the sink */
interface SampleProblem {
  readonly problems: readonly string[];
  readonly position?: number;
}

/** The part of LogQL that the sample answers. A sink answers a larger part. */
const SAMPLE_SUBSET = "The demo has no sink. Its sample answers only a service selector, line filters and count_over_time with sum by (service)";

/** A refusal of the sample at a position of the query */
const refusal = (expected: string, position: number): SampleProblem => ({
  problems: [`${SAMPLE_SUBSET}. Here it expects ${expected} (at position ${position}).`],
  position,
});

/** The parts of a query that the sample runs */
interface SamplePlan {
  /** The test of the service of a record, from the stream selector */
  readonly service: (service: string) => boolean;
  /** The tests of the body of a record, from the line filters */
  readonly lines: readonly ((body: string) => boolean)[];
  /** The range of count_over_time and the labels of its series, or null for a log query */
  readonly metric: { readonly rangeMs: number; readonly byService: boolean } | null;
}

const DURATION_MS: Readonly<Record<string, number>> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/**
 * This function reads a query of the sample subset of LogQL. It throws a `SampleProblem` at the first part that the
 * sample does not answer. It is not the grammar of LogQL: a sink reads each query with the grammar of Grafana.
 */
const samplePlan = (query: string): SamplePlan => {
  let at = 0;
  /** This function takes the text of `re` at the position, and skips the spaces after it. */
  const take = (re: RegExp): RegExpExecArray | undefined => {
    const sticky = new RegExp(re.source, "y");
    sticky.lastIndex = at;
    const match = sticky.exec(query) ?? undefined;
    if (match !== undefined) at = sticky.lastIndex + (/^\s*/.exec(query.slice(sticky.lastIndex))?.[0].length ?? 0);
    return match;
  };
  const need = (re: RegExp, expected: string): RegExpExecArray => {
    const match = take(re);
    if (match === undefined) throw refusal(expected, at);
    return match;
  };
  /** This function reads a quoted text. The escapes of LogQL that JSON does not have get a refusal. */
  const quoted = (): string => {
    const start = at;
    const source = need(/"(?:[^"\\]|\\.)*"/, "a quoted text")[0];
    try {
      return String(JSON.parse(source));
    } catch {
      throw refusal("a quoted text with the escapes of JSON", start);
    }
  };
  /** This function compiles a regular expression of the query. A selector matches all of a value, a line filter a part. */
  const regex = (pattern: string, whole: boolean, position: number): RegExp => {
    try {
      return new RegExp(whole ? `^(?:${pattern})$` : pattern);
    } catch {
      throw refusal("a valid regular expression", position);
    }
  };
  take(/\s*/);
  const sum = take(/sum\b/) !== undefined;
  const byService = !sum || take(/by\s*\(\s*service\s*\)/) !== undefined;
  if (sum) need(/\(/, "(");
  const metric = take(/count_over_time\b/) !== undefined;
  if (sum && !metric) throw refusal("count_over_time", at);
  if (metric) need(/\(/, "(");
  need(/\{/, "a stream selector {service=...}");
  need(/service\b/, "the label service");
  const op = need(/=~|!~|!=|=/, "=, !=, =~ or !~")[0];
  const valueAt = at;
  const value = quoted();
  const pattern = op.endsWith("~") ? regex(value, true, valueAt) : undefined;
  const service = (s: string): boolean => (pattern === undefined ? s === value : pattern.test(s)) === !op.startsWith("!");
  need(/\}/, "}");
  const lines: ((body: string) => boolean)[] = [];
  for (let filter = take(/\|=|!=|\|~|!~/); filter !== undefined; filter = take(/\|=|!=|\|~|!~/)) {
    const lineOp = filter[0];
    const textAt = at;
    const text = quoted();
    const linePattern = lineOp.endsWith("~") ? regex(text, false, textAt) : undefined;
    lines.push((body) => (linePattern === undefined ? body.includes(text) : linePattern.test(body)) === !lineOp.startsWith("!"));
  }
  let rangeMs = 0;
  if (metric) {
    const range = need(/\[(\d+)(ms|s|m|h|d)\]/, "a range such as [5m]");
    rangeMs = Number(range[1]) * (DURATION_MS[range[2] ?? "m"] ?? 60_000);
    if (rangeMs < 1) throw refusal("a range from 1 ms", at);
    need(/\)/, ")");
    if (sum) need(/\)/, ")");
  }
  if (at < query.length) throw refusal(metric ? "the end of the query" : "a line filter |=, !=, |~ or !~", at);
  return { service, lines, metric: metric ? { rangeMs, byService } : null };
};

/**
 * The route `logql` of the sample. It answers only a small part of LogQL from the sample log records. The part is a
 * selector of the label `service`, line filters, and `count_over_time` with `sum` or `sum by (service)`. It refuses each other query with a
 * 400 answer, as a sink does. The text of the refusal says that the demo has no sink.
 */
const sampleLogql = (nowMs: number, logs: readonly LogRow[], params: SinkParams): unknown => {
  const query = String(params["query"] ?? "");
  if (query.trim() === "") throw { problems: ["query must be a LogQL query of 1 to 4096 characters"] } satisfies SampleProblem;
  const plan = samplePlan(query);
  const since = numberParam(params, "since") ?? nowMs - 3_600_000;
  const until = numberParam(params, "until") ?? nowMs;
  const limit = numberParam(params, "limit") ?? 100;
  const service = params["service"];
  const match = (r: LogRow): boolean => (service === undefined || r.service === service) && plan.service(r.service) && plan.lines.every((line) => line(r.body));
  if (plan.metric === null) return { kind: "logs", records: logs.filter((r) => r.timeMs >= since && r.timeMs <= until && match(r)).slice(0, limit) };
  const { rangeMs, byService } = plan.metric;
  const stepMs = numberParam(params, "step") ?? Math.max(1000, Math.ceil((until - since) / 100));
  const times = Array.from({ length: Math.floor((until - since) / stepMs) + 1 }, (_, i) => since + i * stepMs);
  const matched = logs.filter(match);
  const groups = byService ? [...new Set(matched.map((r) => r.service))].sort() : [undefined];
  const series: SeriesRow[] = groups.map((group) => ({
    labels: group === undefined ? {} : { service: group },
    points: times.map((t) => ({ timeMs: t, value: matched.filter((r) => (group === undefined || r.service === group) && r.timeMs > t - rangeMs && r.timeMs <= t).length })),
  }));
  return { kind: "series", stepMs, series: series.slice(0, limit), truncated: series.length > limit };
};
