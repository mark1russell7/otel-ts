import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { metrics } from "@opentelemetry/api";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  loadOtelEnv,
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

  it("gives undefined when the package is not installed, and the error of another failed load", async () => {
    const missing = Object.assign(new Error(`Cannot find package '${RUNTIME_METRICS_PACKAGE}'`), { code: "ERR_MODULE_NOT_FOUND" });
    vi.doMock(RUNTIME_METRICS_PACKAGE, () => {
      throw missing;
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

  it("records on the global meter provider, and its shutdown stops the metrics, then the context, once", async () => {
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
