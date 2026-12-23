import { ExportResultCode } from "@opentelemetry/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { context, propagation, trace } from "@opentelemetry/api";
import { reportError } from "../src/error-record.js";
import { initializeFaro } from "@grafana/faro-web-sdk";
import type { ReadableLogRecord } from "@opentelemetry/sdk-logs";
import type { ResourceMetrics } from "@opentelemetry/sdk-metrics";
import type { ReadableSpan } from "@opentelemetry/sdk-trace";
import type { OtelTsConfig, OtelTsInstance } from "../src/index.js";
import { init } from "../src/index.js";
import { SESSION_TTL_MS } from "../src/constants.js";
import { FakeExporter, exportedTo } from "./support/fake-exporter.js";
import { hidePage, resetVisibility, setVisibility } from "./support/page.js";
import { UUID_V4 } from "./support/uuid.js";

// Real providers and processors; only the network layer is replaced
vi.mock("@opentelemetry/exporter-trace-otlp-http", async () => {
  const { FakeExporter } = await import("./support/fake-exporter.js");
  return { OTLPTraceExporter: FakeExporter };
});
vi.mock("@opentelemetry/exporter-metrics-otlp-http", async (importOriginal) => {
  const { FakeExporter } = await import("./support/fake-exporter.js");
  return {
    ...(await importOriginal<
      typeof import("@opentelemetry/exporter-metrics-otlp-http")
    >()),
    OTLPMetricExporter: FakeExporter,
  };
});
vi.mock("@opentelemetry/exporter-logs-otlp-http", async () => {
  const { FakeExporter } = await import("./support/fake-exporter.js");
  return { OTLPLogExporter: FakeExporter };
});
vi.mock("@grafana/faro-web-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@grafana/faro-web-sdk")>()),
  initializeFaro: vi.fn(() => ({ api: { initOTEL: vi.fn() } })),
}));

// No auto-instrumentation: the tests make their own spans
const QUIET: OtelTsConfig = {
  faro: false,
  lagMonitors: false,
  instrumentDocumentLoad: false,
  instrumentFetch: false,
  instrumentXhr: false,
  instrumentUserInteraction: false,
  instrumentLongTask: false,
};

let otel: OtelTsInstance | undefined;

async function run(
  config: OtelTsConfig,
  emit: (otel: OtelTsInstance) => void,
): Promise<OtelTsInstance> {
  otel = init({ ...QUIET, ...config });
  emit(otel);
  await otel.forceFlush();
  return otel;
}

afterEach(async () => {
  await otel?.shutdown();
  otel = undefined;
  FakeExporter.instances.length = 0;
  trace.disable();
  context.disable();
  propagation.disable();
  resetVisibility();
  vi.useRealTimers();
  vi.clearAllMocks();
  sessionStorage.clear();
});

/** The value of counter `name` in the latest metrics export, if any */
function exportedCount(name: string): unknown {
  return exportedTo<ResourceMetrics>("/v1/metrics")
    .at(-1)
    ?.scopeMetrics.flatMap((scope) => scope.metrics)
    .find((metric) => metric.descriptor.name === name)?.dataPoints[0]?.value;
}

describe("exported telemetry", () => {
  it("has service.instance.id and no session.id on the metrics resource", async () => {
    await run({ tracing: false, logs: false }, (otel) => {
      otel.getMeter("test").createCounter("test.count").add(1);
    });

    const [metrics] = exportedTo<ResourceMetrics>("/v1/metrics");
    expect(metrics!.resource.attributes).toMatchObject({
      "service.name": "frontend-app",
      "service.instance.id": expect.stringMatching(UUID_V4),
    });
    expect(metrics!.resource.attributes).not.toHaveProperty(["session.id"]);
  });

  it("has the current session.id on each log record, not on the resource", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const sessions: string[] = [];

    await run({ tracing: false, metrics: false }, (otel) => {
      const logger = otel.getLogger("test");
      logger.emit({ body: "first" });
      sessions.push(otel.getSessionId());

      // 30 minutes without activity rotate the session
      vi.setSystemTime(Date.now() + SESSION_TTL_MS);
      logger.emit({ body: "second" });
      sessions.push(otel.getSessionId());
    });

    const records = exportedTo<ReadableLogRecord>("/v1/logs");
    expect(sessions[0]).not.toBe(sessions[1]);
    expect(records.map((record) => record.attributes["session.id"])).toEqual(
      sessions,
    );
    for (const record of records) {
      expect(record.resource.attributes).not.toHaveProperty(["session.id"]);
    }
  });

  it("has the current session.id on each span, not on the resource", async () => {
    const { getSessionId } = await run(
      { metrics: false, logs: false },
      () => {
        trace.getTracer("test").startSpan("work").end();
      },
    );

    const [span] = exportedTo<ReadableSpan>("/v1/traces");
    expect(span!.attributes["session.id"]).toBe(getSessionId());
    expect(span!.resource.attributes).not.toHaveProperty(["session.id"]);
  });

  it("uses one service.instance.id for metrics, logs and spans", async () => {
    await run({}, (otel) => {
      otel.getMeter("test").createCounter("test.count").add(1);
      otel.getLogger("test").emit({ body: "hello" });
      trace.getTracer("test").startSpan("work").end();
    });

    const [metrics] = exportedTo<ResourceMetrics>("/v1/metrics");
    const [record] = exportedTo<ReadableLogRecord>("/v1/logs");
    const [span] = exportedTo<ReadableSpan>("/v1/traces");
    const instanceId = metrics!.resource.attributes["service.instance.id"];

    expect(instanceId).toMatch(UUID_V4);
    expect(record!.resource.attributes["service.instance.id"]).toBe(instanceId);
    expect(span!.resource.attributes["service.instance.id"]).toBe(instanceId);
  });
});

describe("the global logger provider", () => {
  it("gives the log record of reportError() the trace of its span and the session", async () => {
    let ids: { traceId: string; spanId: string } | undefined;
    const { getSessionId } = await run({ metrics: false }, () => {
      trace.getTracer("test").startActiveSpan("save", (span) => {
        reportError(new Error("the save failed"), { procedure: { name: "items.save" } });
        ids = span.spanContext();
        span.end();
      });
    });

    const [record] = exportedTo<ReadableLogRecord>("/v1/logs");
    expect(record!.body).toBe("items.save: the save failed");
    expect(record!.spanContext?.traceId).toBe(ids?.traceId);
    expect(record!.spanContext?.spanId).toBe(ids?.spanId);
    expect(record!.attributes["session.id"]).toBe(getSessionId());
  });

  it("is not registered with logs off, and is removed by shutdown()", async () => {
    const otelOff = init({ ...QUIET, metrics: false, logs: false });
    reportError(new Error("nowhere"));
    await otelOff.shutdown();

    const instance = init({ ...QUIET, metrics: false });
    await instance.shutdown();
    // After shutdown() a second init() can register again
    otel = init({ ...QUIET, metrics: false });
    trace.getTracer("test").startActiveSpan("again", (span) => {
      reportError(new Error("again"));
      span.end();
    });
    await otel.forceFlush();
    expect(exportedTo<ReadableLogRecord>("/v1/logs").map((record) => record.body)).toEqual(["again"]);
  });
});

describe("the records that the batch processors lose", () => {
  const SPANS = "otel.sdk.processor.span.processed";
  const LOGS = "otel.sdk.processor.log.processed";
  /** The queue of 2048 records of a batch processor, and the batch of 512 records of the export that runs */
  const HELD = 2048 + 512;

  /** Each point of the two counters in the latest metrics export: its error.type and its value */
  function lost(): Record<string, unknown> {
    const metrics = exportedTo<ResourceMetrics>("/v1/metrics").at(-1)?.scopeMetrics.flatMap((scope) => scope.metrics) ?? [];
    return Object.fromEntries(
      metrics
        .filter((metric) => metric.descriptor.name === SPANS || metric.descriptor.name === LOGS)
        .flatMap((metric) => metric.dataPoints.map((point) => [`${metric.descriptor.name} ${String(point.attributes["error.type"] ?? "ok")}`, point.value])),
    );
  }

  it("count on the meter provider of init() when a queue is full", async () => {
    // The loop is synchronous, so the first export does not end before it: the last 10 records do not fit
    const instance = await run({}, (otel) => {
      const tracer = trace.getTracer("test");
      const logger = otel.getLogger("test");
      for (let i = 0; i < HELD + 10; i++) {
        tracer.startSpan("work").end();
        logger.emit({ body: "work" });
      }
    });
    await instance.forceFlush();

    expect(lost()).toEqual({ [`${SPANS} queue_full`]: 10, [`${LOGS} queue_full`]: 10 });
  });

  it("count with the name of the error when an export fails, and a good export gives no point", async () => {
    otel = init(QUIET);
    const traces = FakeExporter.instances.find((exporter) => (exporter.options as { url: string }).url.endsWith("/v1/traces"))!;
    traces.export = (_items, done) => done({ code: ExportResultCode.FAILED, error: new RangeError("refused") });
    for (let i = 0; i < 3; i++) trace.getTracer("test").startSpan("work").end();
    otel.getLogger("test").emit({ body: "work" });
    // The first flush sends the records, and the second sends the metrics after the loss
    await otel.forceFlush();
    await otel.forceFlush();

    expect(lost()).toEqual({ [`${SPANS} RangeError`]: 3 });
  });
});

describe("onBeforeFlush", () => {
  function startWithFinalValue(): OtelTsInstance {
    otel = init({ ...QUIET, tracing: false, logs: false });
    const final = otel.getMeter("test").createCounter("test.final");
    // Stands in for a monitor that records its pending values on demand
    otel.onBeforeFlush(() => final.add(5));
    return otel;
  }

  it("exports what listeners record in the page-hide flush", async () => {
    startWithFinalValue();

    setVisibility("hidden");

    await vi.waitFor(() => expect(exportedCount("test.final")).toBe(5));
  });

  it("exports what listeners record in the final shutdown", async () => {
    const otel = startWithFinalValue();

    // The page is discarded: the only export left is the shutdown's
    hidePage(false);
    await otel.shutdown();

    expect(exportedCount("test.final")).toBe(5);
  });
});

describe("Faro", () => {
  it("starts with faroCollectorUrl", () => {
    otel = init({
      ...QUIET,
      tracing: false,
      faro: true,
      faroCollectorUrl: "https://faro.example.com/collect",
    });

    expect(initializeFaro).toHaveBeenCalledOnce();
    expect(initializeFaro).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://faro.example.com/collect" }),
    );
  });

  it("reads the context of otel-ts and has no tracing of its own", () => {
    otel = init({
      ...QUIET,
      faro: true,
      faroCollectorUrl: "https://faro.example.com/collect",
    });

    const options = vi.mocked(initializeFaro).mock.calls[0]![0];
    const names = (options.instrumentations ?? []).map((item) => item.name);
    // The tracing of Faro made a second tracer provider and a second
    // instrumentation of fetch() and XHR
    expect(names).not.toContain("@grafana/faro-web-tracing");
    const faro = vi.mocked(initializeFaro).mock.results[0]!.value as {
      api: { initOTEL: ReturnType<typeof vi.fn> };
    };
    expect(faro.api.initOTEL).toHaveBeenCalledWith(trace, context);
  });

  it("does not start without faroCollectorUrl, so it logs no error", () => {
    // Faro without a URL or transports logs:
    // either "url" or "transports" must be defined
    otel = init({ ...QUIET, tracing: false, faro: true });

    expect(initializeFaro).not.toHaveBeenCalled();
  });
});
