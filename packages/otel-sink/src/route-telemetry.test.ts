// The telemetry of each route of the sink. The cases are data, one for each route of the lists of `./routes.ts`. A route
// with no case fails the first test, so a new route cannot come with no check of its telemetry.
import { startNodeContext } from "@mark1russell7/otel-ts/node/context";
import { PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { localDev } from "@mark1russell7/service";
import { metrics as metricsApi, SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { DataPointType, MeterProvider } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startSink, type StartedSink } from "../test/sink.test-util.ts";
import { logs, traces } from "./fixtures.test-util.ts";
import { RECEIVER_ROUTES } from "./index.ts";
import * as lists from "./routes.ts";
import { REQUEST_DURATION_METRIC } from "./served.ts";

const NOW = Date.UTC(2026, 11, 25, 12);
const MINUTE = 60_000;
const WINDOW = `since=${String(NOW - 60 * MINUTE)}&until=${String(NOW)}`;
const SECONDS = `start=${String(NOW / 1000 - 3600)}&end=${String(NOW / 1000)}&step=60`;
const NANOS = `start=${String(NOW - 60 * MINUTE)}000000&end=${String(NOW)}000000`;
const TRACE = "0".repeat(31) + "1";

/** One request of a route. `store` is false for an answer that comes with no read of the store. */
interface Case {
  readonly path: string;
  readonly body?: unknown;
  readonly store?: false;
  /** The status of the answer. The default is 200. */
  readonly status?: number;
}

const CASES: Readonly<Record<string, Case>> = {
  "GET /api/slowest": { path: `/api/slowest?${WINDOW}` },
  "GET /api/errors": { path: `/api/errors?${WINDOW}` },
  "GET /api/services": { path: `/api/services?${WINDOW}` },
  "GET /api/trace": { path: `/api/trace?id=${TRACE}` },
  "GET /api/trace/stitched": { path: `/api/trace/stitched?id=${TRACE}` },
  "GET /api/events": { path: `/api/events?${WINDOW}&name=deploy.*` },
  "GET /api/points": { path: `/api/points?${WINDOW}&name=http.*` },
  "GET /api/stats": { path: "/api/stats" },
  "GET /api/metrics": { path: "/api/metrics" },
  "GET /api/slo": { path: "/api/slo", store: false },
  "GET /api/alerts": { path: "/api/alerts" },
  "GET /api/logs": { path: `/api/logs?${WINDOW}` },
  "GET /api/links": { path: "/api/links", store: false },
  "GET /api/traces": { path: `/api/traces?${WINDOW}` },
  "GET /api/logs/page": { path: `/api/logs/page?${WINDOW}` },
  "GET /api/traces/page": { path: `/api/traces/page?${WINDOW}` },
  "GET /api/names": { path: `/api/names?${WINDOW}&of=spans` },
  "GET /api/logql": { path: `/api/logql?${WINDOW}&query=${encodeURIComponent('{service="api"}')}` },
  "GET /api/promql": { path: `/api/promql?${WINDOW}&query=up` },
  "GET /api/exemplars": { path: `/api/exemplars?${WINDOW}&query=up` },
  "GET /api/traceql": { path: `/api/traceql?${WINDOW}&query=${encodeURIComponent("{}")}` },
  "GET /api/coverage": { path: `/api/coverage?${WINDOW}` },
  "GET /api/coverage/floors": { path: "/api/coverage/floors", store: false },
  "GET /api/cardinality": { path: `/api/cardinality?${WINDOW}` },
  "GET /api/trace-shape": { path: `/api/trace-shape?${WINDOW}` },
  "GET /api/trace-shape/ratchet": { path: "/api/trace-shape/ratchet" },
  "GET /api/service-graph": { path: `/api/service-graph?${WINDOW}` },
  "GET /api/trace-shape/retired": { path: "/api/trace-shape/retired" },
  "GET /api/profiles": { path: `/api/profiles?${WINDOW}` },
  "GET /api/flame": { path: `/api/flame?${WINDOW}` },
  "GET /api/flame/spans": { path: `/api/flame/spans?${WINDOW}&name=work` },
  "GET /api/health": { path: "/api/health", store: false },
  "GET /api/chart-events": { path: `/api/chart-events?${WINDOW}` },
  "GET /loki/api/v1/query_range": { path: `/loki/api/v1/query_range?${NANOS}&query=${encodeURIComponent('{service="api"}')}` },
  "GET /loki/api/v1/query": { path: `/loki/api/v1/query?time=${String(NOW)}000000&query=${encodeURIComponent('count_over_time({service="api"}[5m])')}` },
  "GET /loki/api/v1/labels": { path: `/loki/api/v1/labels?${NANOS}` },
  "GET /loki/api/v1/label/{name}/values": { path: `/loki/api/v1/label/service/values?${NANOS}` },
  "GET /api/v1/query": { path: `/api/v1/query?time=${String(NOW / 1000)}&query=up` },
  "POST /api/v1/query": { path: `/api/v1/query?time=${String(NOW / 1000)}&query=up` },
  "GET /api/v1/query_range": { path: `/api/v1/query_range?${SECONDS}&query=up` },
  "POST /api/v1/query_range": { path: `/api/v1/query_range?${SECONDS}&query=up` },
  "GET /api/v1/labels": { path: `/api/v1/labels?${SECONDS}` },
  "POST /api/v1/labels": { path: `/api/v1/labels?${SECONDS}` },
  "GET /api/v1/label/{name}/values": { path: `/api/v1/label/service/values?${SECONDS}` },
  "GET /api/v1/series": { path: `/api/v1/series?${SECONDS}&match[]=up` },
  "POST /api/v1/series": { path: `/api/v1/series?${SECONDS}&match[]=up` },
  "GET /api/v1/metadata": { path: "/api/v1/metadata", store: false },
  "GET /api/v1/query_exemplars": { path: `/api/v1/query_exemplars?${SECONDS}&query=up` },
  "POST /api/v1/query_exemplars": { path: `/api/v1/query_exemplars?${SECONDS}&query=up` },
  "GET /api/v1/status/buildinfo": { path: "/api/v1/status/buildinfo", store: false },
  "GET /api/echo": { path: "/api/echo", store: false },
  "GET /api/status/buildinfo": { path: "/api/status/buildinfo", store: false },
  "GET /api/traces/{id}": { path: `/api/traces/${TRACE}` },
  "GET /api/v2/traces/{id}": { path: `/api/v2/traces/${TRACE}` },
  "GET /api/search": { path: `/api/search?${SECONDS}&q=${encodeURIComponent("{}")}` },
  "GET /api/search/tags": { path: `/api/search/tags?${SECONDS}` },
  "GET /api/v2/search/tags": { path: `/api/v2/search/tags?${SECONDS}` },
  "GET /api/search/tag/{name}/values": { path: `/api/search/tag/service.name/values?${SECONDS}` },
  "GET /api/v2/search/tag/{name}/values": { path: `/api/v2/search/tag/resource.service.name/values?${SECONDS}` },
  "GET /api/annotations": { path: `/api/annotations?from=${String(NOW - 60 * MINUTE)}&to=${String(NOW)}` },
  "POST /api/annotations": { path: "/api/annotations", body: { time: NOW, text: "a note" } },
  "PUT /api/annotations/{id}": { path: "/api/annotations/1", body: { time: NOW, text: "a new note" } },
  "PATCH /api/annotations/{id}": { path: "/api/annotations/1", body: { text: "a changed note" } },
  "DELETE /api/annotations/{id}": { path: "/api/annotations/1" },
  "POST /api/alerts/silences": { path: "/api/alerts/silences", body: { matchers: [{ label: "service", op: "=", value: "api" }], endsMs: NOW + MINUTE, comment: "a test" } },
  // The id of a silence that is not in the store: the route reads the store and answers 404
  "DELETE /api/alerts/silences/{id}": { path: "/api/alerts/silences/999", status: 404 },
  "POST /api/trace-shape/retired": { path: "/api/trace-shape/retired", body: { service: "old", reason: "it ended" } },
};

/** The routes of each list of `./routes.ts`, so a new list also needs its cases */
const ROUTES: readonly string[] = Object.values(lists).flat();

let sink: StartedSink;
let capture: ReturnType<typeof captureTelemetry>;
let telemetry: ReturnType<typeof startNodeContext>;
const reader = new PullMetricReader({ temporality: "delta" });
const principal = (): { id: string; via: string } => ({ id: "ana", via: "test" });

/** The trace of the caller of the case `n`: 32 hex digits */
const traceIdOf = (n: number): string => `c${n.toString(16).padStart(31, "0")}`;

const send = (method: string, path: string, traceId: string, body?: unknown): Promise<Response> =>
  fetch(`http://127.0.0.1:${String(sink.port)}${path}`, {
    method,
    headers: { traceparent: `00-${traceId}-00000000000000a1-01`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

/** The points of the histogram of the requests of one route after the last collection. The reader collects deltas. */
const durationsOf = async (method: string, template: string): Promise<{ readonly status: unknown; readonly count: number }[]> => {
  const { resourceMetrics } = await reader.collect();
  return resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .flatMap((metric) => (metric.descriptor.name === REQUEST_DURATION_METRIC && metric.dataPointType === DataPointType.HISTOGRAM ? metric.dataPoints : []))
    .filter((point) => point.attributes["http.request.method"] === method && point.attributes["http.route"] === template)
    .map((point) => ({ status: point.attributes["http.response.status_code"], count: point.value.count }));
};

describe("the telemetry of each route", () => {
  beforeAll(async () => {
    capture = captureTelemetry({ sdk: "external" });
    telemetry = startNodeContext({ serviceName: "otel-sink", env: {}, spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })] });
    metricsApi.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));
    sink = await startSink({
      profile: localDev,
      path: ":memory:",
      now: () => NOW,
      noteWriter: principal,
      silenceWriter: principal,
      alerting: {
        rules: [{ id: "errors", title: "Errors", query: { language: "promql", text: "errors_total", rangeMs: MINUTE, stepMs: MINUTE }, condition: { op: ">", threshold: 5 }, pendingMs: 0 }],
        contactPoints: [{ name: "phone", kind: "ntfy", settings: { topic: "sink" } }],
        policy: { contactPoint: "phone" },
      },
    });
    const calls = traces([{ trace: 1, span: 1, name: "GET /", kind: 2, startMs: NOW - 10 * MINUTE, durationMs: 20, service: "api" }]);
    expect((await send("POST", "/v1/traces", traceIdOf(0xfff), calls)).status).toBe(200);
    const deploy = logs([{ timeMs: NOW - 20 * MINUTE, severity: 9, body: "api deployed", eventName: "deploy.api" }], "api");
    expect((await send("POST", "/v1/logs", traceIdOf(0xfff), deploy)).status).toBe(200);
  });

  afterAll(async () => {
    await sink.life.shutdown("the test ended");
    await telemetry.shutdown();
    metricsApi.disable();
  });

  it("has a case for each route of each list, and no other case", () => {
    expect(Object.keys(CASES).toSorted()).toEqual([...ROUTES].toSorted());
  });

  it.each(ROUTES.map((route, index) => [route, index + 1] as const))("%s gives one SERVER span in the trace of the caller, its duration, and a CLIENT span for each read of the store", async (route, index) => {
    const { path, body, store = true, status = 200 } = CASES[route]!;
    const [method = "", template = ""] = route.split(" ");
    const traceId = traceIdOf(index);
    await reader.collect();

    const answer = await send(method, path, traceId, body);
    const text = await answer.text();
    expect(answer.status, text).toBe(status);

    const spans = (await capture.spans()).filter((span) => span.spanContext().traceId === traceId);
    const server = spans.filter((span) => span.kind === SpanKind.SERVER);
    expect(server.map((span) => span.name)).toEqual([route]);
    expect(server[0]!.attributes).toMatchObject({ "http.request.method": method, "http.route": template, "url.path": path.split("?")[0], "url.scheme": "http", "http.response.status_code": status });
    expect(server[0]!.status.code).toBe(SpanStatusCode.UNSET);

    // The query text of a URL can hold the words of a person, so it is on no span
    if (path.includes("?")) for (const span of spans) expect(JSON.stringify(span.attributes), span.name).not.toContain(path.slice(path.indexOf("?")));

    const reads = spans.filter((span) => span.kind === SpanKind.CLIENT);
    expect(reads.length > 0, reads.map((span) => span.name).join(", ")).toBe(store);
    for (const read of reads) expect(read.attributes, read.name).toMatchObject({ "db.system.name": "sqlite" });

    expect(await durationsOf(method, template)).toEqual([{ status, count: 1 }]);
  });

  it.each(RECEIVER_ROUTES)("%s gives its duration and no SERVER span, because a span for each export has no end", async (route) => {
    const [method = "", template = ""] = route.split(" ");
    const traceId = traceIdOf(0xe00 + RECEIVER_ROUTES.indexOf(route));
    await reader.collect();
    expect((await send(method, template, traceId, {})).status).toBe(200);
    expect((await capture.spans()).filter((span) => span.kind === SpanKind.SERVER && span.spanContext().traceId === traceId)).toEqual([]);
    expect(await durationsOf(method, template)).toEqual([{ status: 200, count: 1 }]);
  });
});
