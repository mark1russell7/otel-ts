import type { Meter } from "@opentelemetry/api";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { seedOf } from "@mark1russell7/rigor-generators";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RUNTIME_METRICS_PACKAGE } from "../../src/node-env.js";

// startRuntimeMetrics() starts the blocks of the event loop of @mark1russell7/lag/node next to the runtime instrumentation.
// The two peers are mocks here: each mock writes each start and each stop to a list. The tests of lag hold the metrics of
// recordEventLoop() itself.

const LAG_NODE = "@mark1russell7/lag/node";

/** The state of the runtime instrumentation: installed, not installed, or a load that fails */
type RuntimeState = "installed" | "missing" | "broken";

/**
 * The state of lag: with `recordEventLoop()`, not installed, an older lag with no entry `/node`, an older lag with an entry
 * `/node` and no `recordEventLoop()`, or a load that fails
 */
type LagState = "records" | "missing" | "unexported" | "old" | "broken";

const RUNTIME_STATES: readonly RuntimeState[] = ["installed", "missing", "broken"];
const LAG_STATES: readonly LagState[] = ["records", "missing", "unexported", "old", "broken"];

/** What the mocks saw: the meters that lag got, and each start and stop in sequence */
interface Seen {
  readonly lagMeters: Meter[];
  readonly steps: string[];
}

/** The mocks of the two peers in the given states. `record` writes to the meter of lag at its start. */
function mockPeers(runtime: RuntimeState, lag: LagState, seen: Seen, record?: (meter: Meter) => void): void {
  vi.doMock(RUNTIME_METRICS_PACKAGE, () => {
    if (runtime === "missing") {
      throw Object.assign(new Error(`Cannot find package '${RUNTIME_METRICS_PACKAGE}' imported from the test`), { code: "ERR_MODULE_NOT_FOUND" });
    }
    if (runtime === "broken") throw new Error("a broken build of the runtime instrumentation");
    return {
      RuntimeNodeInstrumentation: class {
        constructor() {
          seen.steps.push("runtime start");
        }
        setMeterProvider(): void {}
        disable(): void {
          seen.steps.push("runtime stop");
        }
      },
    };
  });
  vi.doMock(LAG_NODE, () => {
    switch (lag) {
      case "missing":
        throw Object.assign(new Error("Cannot find package '@mark1russell7/lag' imported from the test"), { code: "ERR_MODULE_NOT_FOUND" });
      case "unexported":
        // The message of Node.js names the package.json file, here with the backslashes of a Windows path.
        throw Object.assign(
          new Error("Package subpath './node' is not defined by \"exports\" in C:\\app\\node_modules\\@mark1russell7\\lag\\package.json"),
          { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" },
        );
      case "broken":
        throw new Error("a broken build of lag");
      case "old":
        // The mock of vitest refuses a read of a name that it does not have, so the name is there with no value.
        return { recordEventLoop: undefined, watchEventLoop: () => undefined };
      case "records":
        return {
          recordEventLoop: (meter: Meter) => {
            seen.steps.push("lag start");
            seen.lagMeters.push(meter);
            record?.(meter);
            return { stop: () => seen.steps.push("lag stop") };
          },
        };
    }
  });
  vi.resetModules();
}

/**
 * The messages of `error` and of up to 4 causes. Vitest gives the error of a mock factory as the cause of its own error,
 * and the loader gives that error with no change. Thus the first message of a failed load is in the chain.
 */
function messages(error: unknown, depth = 0): string {
  if (!(error instanceof Error)) return String(error);
  return depth < 4 && error.cause !== undefined ? `${error.message} <- ${messages(error.cause, depth + 1)}` : error.message;
}

/** The model: a failed load rejects. Else the function starts each installed part, or gives `undefined` with no part. */
function expectedParts(runtime: RuntimeState, lag: LagState): "rejects" | "undefined" | readonly string[] {
  if (runtime === "broken" || lag === "broken") return "rejects";
  const parts = [...(runtime === "installed" ? ["runtime"] : []), ...(lag === "records" ? ["lag"] : [])];
  return parts.length === 0 ? "undefined" : parts;
}

afterEach(() => {
  vi.doUnmock(RUNTIME_METRICS_PACKAGE);
  vi.doUnmock(LAG_NODE);
  vi.resetModules();
});

describe("startRuntimeMetrics with lag", () => {
  it("starts recordEventLoop() of lag on the meter lag of the meter provider, and stops it once", async () => {
    const seen: Seen = { lagMeters: [], steps: [] };
    mockPeers("missing", "records", seen);
    const { startRuntimeMetrics } = await import("../../src/node-env.js");
    const provider = new MeterProvider();
    const runtime = await startRuntimeMetrics(provider);
    expect(runtime).toBeDefined();
    expect(seen.lagMeters).toEqual([provider.getMeter("lag")]);
    runtime?.stop();
    runtime?.stop();
    expect(seen.steps).toEqual(["lag start", "lag stop"]);
    await provider.shutdown();
  });

  it("records nothing of lag when lag is missing, older or with no recordEventLoop(), and gives the error of a failed load", async () => {
    for (const lag of ["missing", "unexported", "old"] as const) {
      const seen: Seen = { lagMeters: [], steps: [] };
      mockPeers("missing", lag, seen);
      const { startRuntimeMetrics } = await import("../../src/node-env.js");
      expect(await startRuntimeMetrics(new MeterProvider()), lag).toBeUndefined();
      expect(seen.steps, lag).toEqual([]);
    }
    mockPeers("installed", "broken", { lagMeters: [], steps: [] });
    const { startRuntimeMetrics } = await import("../../src/node-env.js");
    expect(await startRuntimeMetrics(new MeterProvider()).then(() => "started", messages)).toContain("a broken build of lag");
  });

  it("starts each installed part, starts nothing after a failed load, and stops each started part once (property)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...RUNTIME_STATES),
        fc.constantFrom(...LAG_STATES),
        fc.nat({ max: 3 }),
        async (runtimeState, lagState, stopCalls) => {
          const seen: Seen = { lagMeters: [], steps: [] };
          mockPeers(runtimeState, lagState, seen);
          const { startRuntimeMetrics } = await import("../../src/node-env.js");
          const provider = new MeterProvider();
          const parts = expectedParts(runtimeState, lagState);
          if (parts === "rejects") {
            expect(await startRuntimeMetrics(provider).then(() => "started", messages)).toMatch(/a broken build/);
            expect(seen.steps).toEqual([]);
            return;
          }
          const runtime = await startRuntimeMetrics(provider);
          if (parts === "undefined") {
            expect(runtime).toBeUndefined();
            expect(seen.steps).toEqual([]);
            return;
          }
          for (let call = 0; call < stopCalls; call += 1) runtime?.stop();
          const starts = parts.map((part) => `${part} start`);
          const stops = stopCalls === 0 ? [] : [...parts].reverse().map((part) => `${part} stop`);
          expect(seen.steps).toEqual([...starts, ...stops]);
          expect(seen.lagMeters).toEqual(parts.includes("lag") ? [provider.getMeter("lag")] : []);
          await provider.shutdown();
        },
      ),
      { seed: seedOf("otel-ts startRuntimeMetrics: the parts of each peer state"), numRuns: 100 },
    );
  });
});

describe("withRuntimeMetrics with lag", () => {
  it("sends the blocks of lag to the meter provider of the context, and stops lag after the context", async () => {
    const capture = captureTelemetry();
    const unregister = capture.register();
    try {
      const seen: Seen = { lagMeters: [], steps: [] };
      // The mock of recordEventLoop() writes one block of 120 ms, with the names of the metrics of lag.
      mockPeers("missing", "records", seen, (meter) => {
        meter.createCounter("lag.event_loop.blocks", { unit: "{block}" }).add(1);
        meter.createHistogram("lag.event_loop.block.duration", { unit: "s" }).record(0.12);
      });
      const { withRuntimeMetrics } = await import("../../src/node-env.js");
      let series: string[][] = [];
      const telemetry = withRuntimeMetrics({
        shutdown: async () => {
          seen.steps.push("context stop");
          // The stop of a context exports the last reading of its meter provider. This collect is that reading.
          const { resourceMetrics } = await capture.metricReader.collect();
          series = resourceMetrics.scopeMetrics.flatMap((scope) => scope.metrics.map((metric) => [scope.scope.name, metric.descriptor.name]));
        },
      });
      await telemetry.shutdown();
      expect(series.map((pair) => pair.join(" ")).sort()).toEqual(["lag lag.event_loop.block.duration", "lag lag.event_loop.blocks"]);
      expect(seen.steps).toEqual(["lag start", "context stop", "lag stop"]);
    } finally {
      unregister();
      await capture.shutdown();
    }
  });

  it("stops the context first, then each started part once, for each count of shutdown calls (property)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...RUNTIME_STATES),
        fc.constantFrom(...LAG_STATES),
        fc.integer({ min: 1, max: 3 }),
        fc.boolean(),
        async (runtimeState, lagState, shutdownCalls, contextFails) => {
          const seen: Seen = { lagMeters: [], steps: [] };
          mockPeers(runtimeState, lagState, seen);
          const { withRuntimeMetrics } = await import("../../src/node-env.js");
          const telemetry = withRuntimeMetrics({
            shutdown: () => {
              seen.steps.push("context stop");
              return contextFails ? Promise.reject(new Error("a failed flush")) : Promise.resolve();
            },
          });
          const calls = Array.from({ length: shutdownCalls }, () => telemetry.shutdown());
          expect(new Set(calls).size).toBe(1);
          const outcome = await calls[0]!.then(() => "stopped", messages);
          const parts = expectedParts(runtimeState, lagState);
          const started = typeof parts === "string" ? [] : parts;
          expect(seen.steps).toEqual([
            ...started.map((part) => `${part} start`),
            "context stop",
            ...[...started].reverse().map((part) => `${part} stop`),
          ]);
          if (contextFails) expect(outcome).toBe("a failed flush");
          else if (parts === "rejects") expect(outcome).toMatch(/a broken build/);
          else expect(outcome).toBe("stopped");
        },
      ),
      { seed: seedOf("otel-ts withRuntimeMetrics: the stop order of each peer state"), numRuns: 100 },
    );
  });
});
