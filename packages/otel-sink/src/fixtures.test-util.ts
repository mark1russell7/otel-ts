/** The bodies of OTLP JSON for the tests, and a free port */
import { createServer, type AddressInfo } from "node:net";
import type { LogsExport, MetricsExport, TracesExport } from "./otlp.ts";

/** This function gives a free TCP port of the loopback interface. */
export const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

/** A time in milliseconds as OTLP JSON gives it: nanoseconds in a string */
export const nanos = (ms: number): string => (BigInt(ms) * 1_000_000n).toString();

/** A trace id of 32 hex digits from a number */
export const traceId = (n: number): string => n.toString(16).padStart(32, "0");
/** A span id of 16 hex digits from a number */
export const spanId = (n: number): string => n.toString(16).padStart(16, "0");

/** The options of one span of `traces` */
export interface SpanSpec {
  readonly trace: number;
  readonly span: number;
  readonly parent?: number;
  readonly name?: string;
  readonly startMs: number;
  readonly durationMs: number;
  readonly error?: boolean;
  readonly service?: string;
  /** More attributes of the span, after `http.response.status_code` */
  readonly attributes?: { readonly [key: string]: string };
  /** No `http.response.status_code`: the span has only `attributes` */
  readonly bare?: boolean;
}

/** This function gives an export of traces with one resource for each service. */
export const traces = (spans: readonly SpanSpec[]): TracesExport => {
  const byService = new Map<string, SpanSpec[]>();
  for (const span of spans) byService.set(span.service ?? "api", [...(byService.get(span.service ?? "api") ?? []), span]);
  return {
    resourceSpans: [...byService].map(([service, list]) => ({
      resource: { attributes: [{ key: "service.name", value: { stringValue: service } }] },
      scopeSpans: [
        {
          spans: list.map((span) => ({
            traceId: traceId(span.trace),
            spanId: spanId(span.span),
            ...(span.parent === undefined ? {} : { parentSpanId: spanId(span.parent) }),
            name: span.name ?? "GET /",
            kind: 2,
            startTimeUnixNano: nanos(span.startMs),
            endTimeUnixNano: nanos(span.startMs + span.durationMs),
            attributes: [
              ...(span.bare === true ? [] : [{ key: "http.response.status_code", value: { intValue: span.error === true ? "500" : "200" } }]),
              ...Object.entries(span.attributes ?? {}).map(([key, value]) => ({ key, value: { stringValue: value } })),
            ],
            status: { code: span.error === true ? 2 : 0 },
          })),
        },
      ],
    })),
  };
};

/** The options of one log record of `logs` */
export interface LogSpec {
  readonly timeMs: number;
  readonly severity: number;
  readonly body: string;
  readonly trace?: number;
  readonly eventName?: string;
  readonly attributes?: { readonly [key: string]: string };
}

/** This function gives an export of logs of one service. The default service is `api`. */
export const logs = (records: readonly LogSpec[], service = "api"): LogsExport => ({
  resourceLogs: [
    {
      resource: { attributes: [{ key: "service.name", value: { stringValue: service } }] },
      scopeLogs: [
        {
          logRecords: records.map((record) => ({
            timeUnixNano: nanos(record.timeMs),
            severityNumber: record.severity,
            body: { stringValue: record.body },
            ...(record.trace === undefined ? {} : { traceId: traceId(record.trace), spanId: spanId(1) }),
            ...(record.eventName === undefined ? {} : { eventName: record.eventName }),
            ...(record.attributes === undefined
              ? {}
              : { attributes: Object.entries(record.attributes).map(([key, value]) => ({ key, value: { stringValue: value } })) }),
          })),
        },
      ],
    },
  ],
});

/** This function gives an export of metrics with one sum and one histogram of the service `api`. */
export const metrics = (timeMs: number): MetricsExport => ({
  resourceMetrics: [
    {
      resource: { attributes: [{ key: "service.name", value: { stringValue: "api" } }] },
      scopeMetrics: [
        {
          metrics: [
            { name: "requests", sum: { dataPoints: [{ timeUnixNano: nanos(timeMs), asInt: "7", attributes: [{ key: "route", value: { stringValue: "/" } }] }] } },
            {
              name: "duration",
              histogram: { dataPoints: [{ timeUnixNano: nanos(timeMs), count: "3", sum: 0.6, explicitBounds: [0.1, 1], bucketCounts: ["1", "2", "0"] }] },
            },
          ],
        },
      ],
    },
  ],
});
