/**
 * Sample data for the demo and the tests. It has three services with log records and traces over the last hour. A fixed
 * rule makes them, with no random numbers. `sampleQuery` answers the routes as an otel-sink does, with its filters.
 */
import type { LogRow, ServiceRow, SinkParams, SinkQuery, SinkRoute } from "./model.ts";
import type { SpanRow, TraceRow } from "./traces.ts";

const SERVICES = ["checkout", "inventory", "gateway"] as const;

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
    };
  });

/** The names of the root spans of the sample traces */
const ROOTS = ["GET /api/cart", "POST /api/order", "GET /api/stock"] as const;

/** The count of the sample traces: one each 18 seconds of the hour */
const TRACES = 200;

/** The trace id of sample trace `k`: the trace id of the sample log records `2k` and `2k + 1` */
const traceIdOf = (k: number): string => hex(0x5eed0000 + k, 32);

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
  const span = (n: number, parent: number | null, service: string, name: string, kind: number, start: number, duration: number, status = 0): SpanRow => ({
    traceId,
    spanId: hex(0xabc00000 + k * 16 + n, 16),
    parentId: parent === null ? null : hex(0xabc00000 + k * 16 + parent, 16),
    service,
    name,
    kind,
    startMs: t0 + start,
    durationMs: duration,
    status,
    attributes: n === 0 ? { "http.request.method": ROOTS[k % 3]?.split(" ")[0] ?? "GET", "http.response.status_code": failed ? 503 : 200 } : {},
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
 * `until`, `service`, `severity` and `limit`, as the sink does. A route with no sample data answers an empty array.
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
      return { spans: k < 0 ? [] : sampleSpans(nowMs, k), logs: logs.filter((r) => r.traceId === id).sort((a, b) => a.timeMs - b.timeMs) };
    }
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
