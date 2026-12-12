import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { context, metrics, SeverityNumber, trace, TraceFlags } from "@opentelemetry/api";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  MetricReader,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  loadOtelEnv,
  loggerProviderFromEnv,
  meterProviderFromEnv,
  RUNTIME_METRICS_PACKAGE,
  spanProcessorsFromEnv,
  startRuntimeMetrics,
  withRuntimeMetrics,
} from "../../src/node-env.js";

// The settings file of the export of a service (loadOtelEnv), and the processors that load the exporters only with an
// endpoint (spanProcessorsFromEnv). No test sends a span: the processors are made, then stopped.

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function settingsFile(text: string): string {
  const folder = mkdtempSync(join(tmpdir(), "otel-env-"));
  folders.push(folder);
  const file = join(folder, "otel.env");
  writeFileSync(file, text);
  return file;
}

describe("loadOtelEnv", () => {
  it("sets nothing when the file is missing", () => {
    const env: NodeJS.ProcessEnv = {};
    expect(loadOtelEnv(join(tmpdir(), "otel-ts-no-such-folder", "otel.env"), env)).toEqual({ set: [], kept: [], ignored: [] });
    expect(env).toEqual({});
  });

  it("sets only the OTEL_ variables that the environment does not have", () => {
    const file = settingsFile(
      [
        "# The sink of this computer",
        "OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4328",
        "OTEL_EXPORTER_OTLP_PROTOCOL=http/json",
        "OTEL_SERVICE_NAME=from-the-file",
        "PORT=9999",
        "",
      ].join("\n"),
    );
    const env: NodeJS.ProcessEnv = { OTEL_SERVICE_NAME: "from-the-environment" };
    expect(loadOtelEnv(file, env)).toEqual({
      set: ["OTEL_EXPORTER_OTLP_ENDPOINT", "OTEL_EXPORTER_OTLP_PROTOCOL"],
      kept: ["OTEL_SERVICE_NAME"],
      ignored: ["PORT"],
    });
    expect(env).toEqual({
      OTEL_SERVICE_NAME: "from-the-environment",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4328",
      OTEL_EXPORTER_OTLP_PROTOCOL: "http/json",
    });
  });

  it("gives the error of a file that it cannot read for another reason", () => {
    const folder = mkdtempSync(join(tmpdir(), "otel-env-"));
    folders.push(folder);
    // A folder in place of the file: the read fails with EISDIR, not ENOENT.
    expect(() => loadOtelEnv(folder, {})).toThrow();
  });
});

describe("spanProcessorsFromEnv", () => {
  it("gives no processor with no endpoint", async () => {
    expect(await spanProcessorsFromEnv({})).toEqual([]);
    expect(await spanProcessorsFromEnv({ OTEL_EXPORTER_OTLP_ENDPOINT: "" })).toEqual([]);
  });

  it("gives the processors of the export with an endpoint, and none with OTEL_TRACES_EXPORTER=none", async () => {
    const env = { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9", OTEL_EXPORTER_OTLP_PROTOCOL: "http/json" };
    const processors = await spanProcessorsFromEnv(env);
    expect(processors.length).toBeGreaterThan(0);
    await Promise.all(processors.map((processor) => processor.shutdown()));

    expect(await spanProcessorsFromEnv({ ...env, OTEL_TRACES_EXPORTER: "none" })).toEqual([]);
  });
});

describe("meterProviderFromEnv", () => {
  it("gives no meter provider with no endpoint", async () => {
    expect(await meterProviderFromEnv({})).toBeUndefined();
    expect(await meterProviderFromEnv({ OTEL_EXPORTER_OTLP_ENDPOINT: "" })).toBeUndefined();
  });

  it("gives the factory of the export with an endpoint, and none with OTEL_METRICS_EXPORTER=none", async () => {
    const env = { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9", OTEL_EXPORTER_OTLP_PROTOCOL: "http/json" };
    const factory = await meterProviderFromEnv(env);
    expect(factory).toBeTypeOf("function");
    const provider = factory?.(resourceFromAttributes({ "service.name": "env-test" }));
    expect(provider?.getMeter("env-test")).toBeDefined();
    // No export at the stop: nothing was recorded.
    await provider?.shutdown();

    expect(await meterProviderFromEnv({ ...env, OTEL_METRICS_EXPORTER: "none" })).toBeUndefined();
  });
});

/** The fields of a log record of OTLP/JSON that the test reads. */
interface WireRecord {
  severityNumber?: number;
  severityText?: string;
  body?: { stringValue?: string };
  traceId?: string;
  spanId?: string;
}
interface WireLogs {
  resourceLogs?: { resource?: { attributes?: { key: string; value: { stringValue?: string } }[] }; scopeLogs?: { logRecords?: WireRecord[] }[] }[];
}

describe("loggerProviderFromEnv", () => {
  it("gives no logger provider with no endpoint, and none with OTEL_LOGS_EXPORTER=none", async () => {
    expect(await loggerProviderFromEnv({})).toBeUndefined();
    expect(await loggerProviderFromEnv({ OTEL_EXPORTER_OTLP_ENDPOINT: "" })).toBeUndefined();
    expect(await loggerProviderFromEnv({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9", OTEL_LOGS_EXPORTER: "none" })).toBeUndefined();
  });

  it("sends each record to the endpoint with its severity, its body, the resource and the ids of the trace of its call", async () => {
    const bodies: WireLogs[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (chunk: string) => {
        body += chunk;
      });
      req.on("end", () => {
        if (req.url === "/v1/logs") bodies.push(JSON.parse(body) as WireLogs);
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      });
    });
    await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
    try {
      const { port } = server.address() as AddressInfo;
      // The OTLP exporter reads its endpoint from process.env, so the test sets the two variables there too.
      const env = { OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}`, OTEL_EXPORTER_OTLP_PROTOCOL: "http/json" };
      for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
      const factory = await loggerProviderFromEnv(env);
      const provider = factory?.(resourceFromAttributes({ "service.name": "env-logs-test" }));
      if (provider === undefined) throw new Error("no logger provider with an endpoint");
      const traceId = "0af7651916cd43dd8448eb211c80319c";
      const spanId = "b7ad6b7169203331";
      const call = trace.setSpanContext(context.active(), { traceId, spanId, traceFlags: TraceFlags.SAMPLED });
      const logger = provider.getLogger("env-logs-test");
      logger.emit({ severityNumber: SeverityNumber.WARN, severityText: "WARN", body: "the disk is low", context: call });
      logger.emit({ severityNumber: SeverityNumber.ERROR, severityText: "ERROR", body: "the write failed" });
      await provider.shutdown(); // the stop exports the last records

      const resources = bodies.flatMap((b) => b.resourceLogs ?? []);
      expect(resources.flatMap((r) => r.resource?.attributes ?? []).find((a) => a.key === "service.name")?.value.stringValue).toBe("env-logs-test");
      const records = resources.flatMap((r) => r.scopeLogs ?? []).flatMap((scope) => scope.logRecords ?? []);
      expect(records.map((r) => [r.body?.stringValue, r.severityNumber, r.severityText])).toEqual([
        ["the disk is low", SeverityNumber.WARN, "WARN"],
        ["the write failed", SeverityNumber.ERROR, "ERROR"],
      ]);
      expect(records[0]).toMatchObject({ traceId, spanId });
      // A record outside a trace has no trace id.
      expect(records[1]?.traceId ?? "").toBe("");
    } finally {
      // The exporter keeps its connection open, so the close ends each connection first.
      vi.unstubAllEnvs();
      server.closeAllConnections();
      await new Promise<void>((closed) => server.close(() => closed()));
    }
  });
});

/** A reader that collects on demand, with no timer and no export. */
class TestReader extends MetricReader {
  protected override onShutdown(): Promise<void> {
    return Promise.resolve();
  }
  protected override onForceFlush(): Promise<void> {
    return Promise.resolve();
  }
}

describe("startRuntimeMetrics", () => {
  afterEach(() => {
    vi.doUnmock(RUNTIME_METRICS_PACKAGE);
    vi.doUnmock("@mark1russell7/lag/node");
    vi.resetModules();
  });

  it("records the delay of the event loop on the meter provider, and stops once", async () => {
    const reader = new TestReader();
    const provider = new MeterProvider({ readers: [reader] });
    const runtime = await startRuntimeMetrics(provider);
    expect(runtime).toBeDefined();
    // The delay histogram of the event loop needs a few turns of the loop before it has a value.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const { resourceMetrics } = await reader.collect();
    const names = resourceMetrics.scopeMetrics.flatMap((scope) => scope.metrics.map((metric) => metric.descriptor.name));
    expect(names).toContain("nodejs.eventloop.delay.p99");
    expect(names).toContain("nodejs.eventloop.utilization");
    runtime?.stop();
    runtime?.stop();
    await provider.shutdown();
  });

  it("gives undefined when the packages are not installed, and the error of another failed load", async () => {
    const missing = Object.assign(new Error(`Cannot find package '${RUNTIME_METRICS_PACKAGE}'`), { code: "ERR_MODULE_NOT_FOUND" });
    vi.doMock(RUNTIME_METRICS_PACKAGE, () => {
      throw missing;
    });
    // A lag that records the blocks would give a recording. The file event-loop-blocks.test.ts tests that part.
    vi.doMock("@mark1russell7/lag/node", () => {
      throw Object.assign(new Error("Cannot find package '@mark1russell7/lag'"), { code: "ERR_MODULE_NOT_FOUND" });
    });
    vi.resetModules();
    const fresh = await import("../../src/node-env.js");
    expect(await fresh.startRuntimeMetrics(new MeterProvider())).toBeUndefined();

    vi.doMock(RUNTIME_METRICS_PACKAGE, () => {
      throw new Error("a broken build");
    });
    vi.resetModules();
    const broken = await import("../../src/node-env.js");
    await expect(broken.startRuntimeMetrics(new MeterProvider())).rejects.toThrow();
  });
});

describe("withRuntimeMetrics", () => {
  afterEach(() => {
    metrics.disable();
    vi.doUnmock(RUNTIME_METRICS_PACKAGE);
    vi.resetModules();
  });

  it("records on the global meter provider, and its shutdown stops the context, then the metrics, once", async () => {
    const reader = new TestReader();
    const provider = new MeterProvider({ readers: [reader] });
    metrics.setGlobalMeterProvider(provider);
    const steps: string[] = [];
    const telemetry = withRuntimeMetrics({
      shutdown: async () => {
        steps.push("context");
        await provider.shutdown();
      },
    });
    // The start is not awaited, and the delay collector reports only after 5 samples of the loop. So collect again until
    // the delay is there, with a limit.
    let names: string[] = [];
    for (const limit = Date.now() + 3000; !names.includes("nodejs.eventloop.delay.p99") && Date.now() < limit; ) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const { resourceMetrics } = await reader.collect();
      names = resourceMetrics.scopeMetrics.flatMap((scope) => scope.metrics.map((metric) => metric.descriptor.name));
    }
    expect(names).toContain("nodejs.eventloop.delay.p99");

    const first = telemetry.shutdown();
    expect(telemetry.shutdown()).toBe(first);
    await first;
    expect(steps).toEqual(["context"]);
  });

  it("keeps the gauges of the runtime in the last export at the stop", async () => {
    // A service that stops before the first export interval has only this export. A stop of the metrics before the stop
    // of the context removed the gauges from it, and kept only the histogram of the garbage collector.
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 3_600_000 });
    const provider = new MeterProvider({ readers: [reader] });
    metrics.setGlobalMeterProvider(provider);
    // No collect before the stop: a reading before the stop keeps its gauges in the cumulative export at the stop, and hides
    // the fault. The start is not awaited. A load of the package before the start makes its `import()` resolve at once.
    await import(RUNTIME_METRICS_PACKAGE);
    const telemetry = withRuntimeMetrics({ shutdown: () => provider.shutdown() });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(exporter.getMetrics()).toEqual([]);

    await telemetry.shutdown();
    const exported = exporter
      .getMetrics()
      .flatMap((resourceMetrics) => resourceMetrics.scopeMetrics.flatMap((scope) => scope.metrics.map((metric) => metric.descriptor.name)));
    expect(exported).toContain("nodejs.eventloop.utilization");
  });

  it("stops the metrics after the context, also when the stop of the context fails", async () => {
    const steps: string[] = [];
    vi.doMock(RUNTIME_METRICS_PACKAGE, () => ({
      RuntimeNodeInstrumentation: class {
        setMeterProvider(): void {}
        disable(): void {
          steps.push("metrics");
        }
      },
    }));
    vi.resetModules();
    const fresh = await import("../../src/node-env.js");

    await fresh
      .withRuntimeMetrics({
        shutdown: () => {
          steps.push("context");
          return Promise.resolve();
        },
      })
      .shutdown();
    expect(steps).toEqual(["context", "metrics"]);

    steps.length = 0;
    const failing = fresh.withRuntimeMetrics({
      shutdown: () => {
        steps.push("context");
        return Promise.reject(new Error("a failed flush"));
      },
    });
    await expect(failing.shutdown()).rejects.toThrow("a failed flush");
    expect(steps).toEqual(["context", "metrics"]);
  });

  it("stops the context, then gives the error of a failed start", async () => {
    vi.doMock(RUNTIME_METRICS_PACKAGE, () => {
      throw new Error("a broken build");
    });
    vi.resetModules();
    const fresh = await import("../../src/node-env.js");
    const steps: string[] = [];
    const telemetry = fresh.withRuntimeMetrics({
      shutdown: () => {
        steps.push("context");
        return Promise.resolve();
      },
    });
    await expect(telemetry.shutdown()).rejects.toThrow();
    expect(steps).toEqual(["context"]);
  });
});
