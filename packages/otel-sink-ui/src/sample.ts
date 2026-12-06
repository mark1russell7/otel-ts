/**
 * Sample data for the demo and the tests. It has three services with log records over the last hour. A fixed rule
 * makes them, with no random numbers. `sampleQuery` answers the routes as an otel-sink does, with its filters.
 */
import type { LogRow, ServiceRow, SinkParams, SinkQuery, SinkRoute } from "./model.ts";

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
      spanId: traced ? hex(0xabc00000 + i, 16) : null,
      attributes: { "code.function": `handler${i % 4}` },
    };
  });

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
  return async (route: SinkRoute, params: SinkParams): Promise<unknown> => {
    if (route === "services") return sampleServices();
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
