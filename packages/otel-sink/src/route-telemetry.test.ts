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
import { routeCases } from "../test/route-cases.test-util.ts";
import { startSink, type StartedSink } from "../test/sink.test-util.ts";
import { logs, traces } from "./fixtures.test-util.ts";
import { RECEIVER_ROUTES } from "./index.ts";
import * as lists from "./routes.ts";
import { REQUEST_DURATION_METRIC } from "./served.ts";

const NOW = Date.UTC(2026, 11, 25, 12);
const MINUTE = 60_000;
const CASES = routeCases(NOW);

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
