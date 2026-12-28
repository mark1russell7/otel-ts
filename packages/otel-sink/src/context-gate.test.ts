/**
 * The context gate of the sink: the propagation gate of `@mark1russell7/rigor-testkit/propagation`.
 *
 * A caller sends one id of each common context key of otel-ts (`request.id`, `enduser.id` and the others) to the sink
 * over HTTP. The hook of the writes of notes runs the handler of the gate, because it is code of the host inside a
 * request. The gate then reads the records of the call: the SERVER span, the span and the log record of the handler
 * have the id and the trace of the caller, and no metric point has the id. The gate also runs a broken copy of the
 * transport, which drops the context. That copy must fail.
 *
 * The report of each key goes to the summary of the CI job (`GITHUB_STEP_SUMMARY`), also when the gate fails.
 */
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMON_CONTEXT_KEYS, contextValue, withContext, withInternalCall } from "@mark1russell7/otel-ts/context";
import { highCardinalityKeysOf } from "@mark1russell7/otel-ts/metric-keys";
import { startNodeContext, type NodeLoggerProvider, type NodeMeterProvider } from "@mark1russell7/otel-ts/node/context";
import { exportLoggerProvider, exportMeterProvider } from "@mark1russell7/otel-ts/node/export";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { formatPropagationReport, propagationGate, type PropagationCapture, type PropagationReport, type PropagationTransport } from "@mark1russell7/rigor-testkit/propagation";
import { localDev } from "@mark1russell7/service";
import { context, logs, propagation, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { AggregationTemporality, InMemoryMetricExporter } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { declare } from "./index.ts";
import { REQUEST_DURATION_METRIC } from "./served.ts";
import { startSink } from "../test/sink.test-util.ts";

/** The header of a trusted caller. The sink reads the baggage of a request only with it. */
const TRUSTED = { "x-test-caller": "trusted" };
const KEYS = [...COMMON_CONTEXT_KEYS.rules.keys()];

const capture = captureTelemetry({ sdk: "external" });
const metricExporter = new InMemoryMetricExporter(AggregationTemporality.DELTA);
let loggers: NodeLoggerProvider | undefined;
let meters: NodeMeterProvider | undefined;
let telemetry: ReturnType<typeof startNodeContext> | undefined;
let life: Awaited<ReturnType<ReturnType<typeof declare>["run"]>> | undefined;
let base = "";
/** The handler of the gate for the call in progress. The hook of the notes runs it on the side of the sink. */
let handler: (() => Promise<void>) | undefined;

const metricPoints = async (): Promise<{ name: string; attributes: Readonly<Record<string, unknown>> }[]> => {
  await meters?.forceFlush();
  return metricExporter
    .getMetrics()
    .flatMap((resource) => resource.scopeMetrics.flatMap((scope) => scope.metrics.flatMap((metric) => metric.dataPoints.map((point) => ({ name: metric.descriptor.name, attributes: point.attributes })))));
};
const records: PropagationCapture = {
  spans: () => capture.spans(),
  logRecords: async () => {
    await loggers?.forceFlush();
    return capture.logRecords();
  },
  metricPoints,
  reset: async () => {
    await loggers?.forceFlush();
    await meters?.forceFlush();
    metricExporter.reset();
    capture.spanExporter.reset();
    capture.logExporter.reset();
  },
};

beforeAll(async () => {
  const loggerFactory = exportLoggerProvider({ env: {}, exporter: capture.logExporter });
  const meterFactory = exportMeterProvider({ env: {}, exporter: metricExporter });
  telemetry = startNodeContext({
    serviceName: "otel-sink",
    env: {},
    spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })],
    ...(loggerFactory === undefined ? {} : { loggerProvider: (resource) => (loggers = loggerFactory(resource)) }),
    ...(meterFactory === undefined ? {} : { meterProvider: (resource) => (meters = meterFactory(resource)) }),
  });
  const sink = await startSink({
    profile: localDev,
    path: ":memory:",
    trustBaggage: (req) => req.headers["x-test-caller"] === "trusted",
    noteWriter: async () => {
      await handler?.();
      return null;
    },
  });
  life = sink.life;
  base = `http://127.0.0.1:${String(sink.port)}`;
});

afterAll(async () => {
  await life?.shutdown("the test ended");
  await telemetry?.shutdown();
});

beforeEach(async () => {
  await records.reset();
});

/** The headers of the active context, as the propagator of the program writes them on an internal call */
const headersNow = (): Record<string, string> => {
  const headers: Record<string, string> = {};
  withInternalCall(() => propagation.inject(context.active(), headers));
  return headers;
};

const serverSpans = async () => (await capture.spans()).filter((span) => span.kind === SpanKind.SERVER);

/** The transport: one write of a note, with the headers `extra`. The hook of the notes runs the handler. */
const http = (key: string, extra: Record<string, string>): PropagationTransport => ({
  name: "http",
  call: async (run) => {
    const value = contextValue(key);
    handler = run;
    try {
      const reply = await fetch(`${base}/api/annotations`, { method: "POST", headers: { ...headersNow(), ...extra }, body: "{}" });
      if (reply.status !== 403) throw new Error(`the hook gave no refusal: ${reply.status}`);
    } finally {
      handler = undefined;
    }
    const spans = await serverSpans();
    if (spans.length !== 1) throw new Error(`${spans.length} SERVER spans, not 1`);
    if (spans[0]?.attributes[key] !== value) throw new Error(`the SERVER span has ${key}=${String(spans[0]?.attributes[key])}, not ${String(value)}`);
  },
});

const gate = (key: string, extra: Record<string, string>) =>
  propagationGate({ key, transports: [http(key, extra)], capture: records, withValue: (name, value, fn) => withContext({ [name]: value }, fn), readValue: (name) => contextValue(name) });

/** This function adds the report of one key to the summary of the CI job. With no summary file it does nothing. */
const summarize = (report: PropagationReport): void => {
  const file = process.env["GITHUB_STEP_SUMMARY"];
  if (file) appendFileSync(file, `${formatPropagationReport(report)}\n\n`);
};

describe("the context gate of the sink", () => {
  it.each(KEYS)("carries %s of a trusted caller to the spans and the logs of a request, and to no metric point", async (key) => {
    const report = await gate(key, TRUSTED);
    summarize(report);
    expect(report.ok, formatPropagationReport(report)).toBe(true);
    expect(report.lines.map((line) => line.verdict)).toEqual(["pass"]);
  });

  it("fails for a caller that the sink does not trust: its baggage does not go in", async () => {
    const report = await gate("enduser.id", {});
    expect(report.lines.map((line) => line.verdict)).toEqual(["fail"]);
  });

  it("writes the report of a key to the summary of the CI job, with the faults of a gate that fails", async () => {
    const folder = mkdtempSync(join(tmpdir(), "context-gate-"));
    const file = join(folder, "summary.md");
    vi.stubEnv("GITHUB_STEP_SUMMARY", file);
    try {
      const passed = await gate("client.address", TRUSTED);
      const failed = await gate("request.id", {});
      summarize(passed);
      summarize(failed);
      expect(readFileSync(file, "utf8")).toBe(`${formatPropagationReport(passed)}\n\n${formatPropagationReport(failed)}\n\n`);
      expect(readFileSync(file, "utf8")).toMatch(/client\.address[^]*pass[^]*request\.id[^]*fail/);
    } finally {
      vi.unstubAllEnvs();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("the ids that the sink sets as the edge of a request", () => {
  /** This function sends one write of a note. The hook writes one log record, and reads the ids of its context. */
  const write = async (headers: Record<string, string>) => {
    await records.reset();
    let seen: Record<string, string | undefined> = {};
    handler = async () => {
      await null;
      seen = { "request.id": contextValue("request.id"), "client.address": contextValue("client.address") };
      logs.getLogger("test").emit({ body: "the write of a note" });
    };
    await fetch(`${base}/api/annotations`, { method: "POST", headers, body: "{}" });
    handler = undefined;
    const attributes = [...(await serverSpans()), ...(await records.logRecords())].map((record) => record.attributes);
    return { seen, attributes };
  };

  it("give each request its own request.id and the address of the caller, on the span and on the log record", async () => {
    const first = await write({ baggage: "request.id=r-forged,client.address=192.0.2.9" });
    const second = await write({});
    expect(first.attributes).toHaveLength(2);
    for (const attributes of first.attributes) expect(attributes).toMatchObject(first.seen);
    expect(first.seen).toEqual({ "request.id": expect.stringMatching(/^[0-9a-f-]{36}$/), "client.address": expect.stringContaining("127.0.0.1") });
    expect(second.seen["request.id"]).not.toBe(first.seen["request.id"]);
    const points = (await metricPoints()).filter((point) => point.name === REQUEST_DURATION_METRIC);
    expect(points.flatMap((point) => highCardinalityKeysOf(point.attributes))).toEqual([]);
    expect(points).not.toEqual([]);
  });

  it("give way to the ids of a trusted caller", async () => {
    const { seen, attributes } = await write({ ...TRUSTED, baggage: "request.id=r-caller,client.address=192.0.2.9" });
    expect(seen).toEqual({ "request.id": "r-caller", "client.address": "192.0.2.9" });
    for (const each of attributes) expect(each).toMatchObject(seen);
  });
});

describe("the telemetry of a request", () => {
  it("joins the trace of a caller with no trust, and the query of the store is a child of the SERVER span", async () => {
    let caller = "";
    await trace.getTracer("test").startActiveSpan("page", async (span) => {
      caller = span.spanContext().traceId;
      await (await fetch(`${base}/api/promql?query=up`, { headers: headersNow() })).json();
      span.end();
    });
    const [server] = await serverSpans();
    expect(server?.name).toBe("GET /api/promql");
    expect(server?.spanContext().traceId).toBe(caller);
    expect(server?.attributes).toMatchObject({ "http.request.method": "GET", "http.route": "/api/promql", "url.path": "/api/promql", "http.response.status_code": 200 });
    const query = (await capture.spans()).find((span) => span.name === "promql points");
    expect(query?.parentSpanContext?.spanId).toBe(server?.spanContext().spanId);
    const points = (await metricPoints()).filter((point) => point.name === REQUEST_DURATION_METRIC);
    expect(points.map((point) => point.attributes)).toEqual([{ "http.request.method": "GET", "http.route": "/api/promql", "http.response.status_code": 200, "url.scheme": "http" }]);
  });

  it("gives the duration of an export with no span, thus a program can export to its own sink", async () => {
    const reply = await fetch(`${base}/v1/traces`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"resourceSpans":[]}' });
    expect(reply.status).toBe(200);
    expect(await serverSpans()).toEqual([]);
    const points = (await metricPoints()).filter((point) => point.name === REQUEST_DURATION_METRIC);
    expect(points.map((point) => point.attributes)).toEqual([{ "http.request.method": "POST", "http.route": "/v1/traces", "http.response.status_code": 200, "url.scheme": "http" }]);
  });

  it("gives the route template of a Grafana path, the status of a refusal and the error of a failure", async () => {
    await fetch(`${base}/api/logs?limit=0`);
    await fetch(`${base}/loki/api/v1/label/service/values`);
    handler = () => Promise.reject(new TypeError("the hook broke"));
    const failed = await fetch(`${base}/api/annotations/7`, { method: "DELETE" });
    // An error with a kind gives its kind, so a query groups it with the same fault of each other service
    handler = () => Promise.reject(Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), { code: "ECONNREFUSED" }));
    await fetch(`${base}/api/annotations/8`, { method: "DELETE" });
    handler = undefined;
    expect(failed.status).toBe(500);
    const spans = await serverSpans();
    expect(spans.map((span) => [span.name, span.attributes["http.route"], span.attributes["http.response.status_code"], span.status.code, span.attributes["error.type"]])).toEqual([
      ["GET /api/logs", "/api/logs", 400, SpanStatusCode.UNSET, undefined],
      ["GET /loki/api/v1/label/{name}/values", "/loki/api/v1/label/{name}/values", 200, SpanStatusCode.UNSET, undefined],
      ["DELETE /api/annotations/{id}", "/api/annotations/{id}", 500, SpanStatusCode.ERROR, "TypeError"],
      ["DELETE /api/annotations/{id}", "/api/annotations/{id}", 500, SpanStatusCode.ERROR, "unavailable"],
    ]);
  });
});
