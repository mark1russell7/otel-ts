import { readFileSync } from "node:fs";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { DataPointType } from "@opentelemetry/sdk-metrics";
import { describe, expect, it } from "vitest";
import { withRuntimeMetrics } from "../../src/node-env.js";

// The same start as event-loop-blocks.test.ts, but with no mock: the installed lag records a real block of the event loop.
// recordEventLoop() is in lag from 0.6.0. With an older lag, the real test has nothing to read, so it does not start. The
// first test fails when a lag from 0.6.0 has no such function, thus the real test cannot stay off after the update.

/** The duration of the block, in ms. A block is a gap of more than 50 ms between two ticks. */
const BLOCK_MS = 120;

const { version } = JSON.parse(readFileSync(new URL("../../node_modules/@mark1russell7/lag/package.json", import.meta.url), "utf8")) as { version: string };
const [major = 0, minor = 0] = version.split(".").map(Number);
const entry: object = await import("@mark1russell7/lag/node");
const records = "recordEventLoop" in entry && typeof entry.recordEventLoop === "function";

/** This function waits for `ms` milliseconds on a timer, so the event loop turns. */
const turn = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** This function holds the event loop for `ms` milliseconds. */
const block = (ms: number): void => {
  const end = performance.now() + ms;
  while (performance.now() < end);
};

describe("the blocks of the event loop with the installed lag", () => {
  it("has recordEventLoop() in each lag from 0.6.0", () => {
    expect(records).toBe(major > 0 || minor >= 6);
  });

  it.runIf(records)("records one real block of 120 ms as lag.event_loop.blocks and lag.event_loop.block.duration", async () => {
    const capture = captureTelemetry();
    const unregister = capture.register();
    try {
      let read: readonly { name: string; unit: string; points: readonly { type: DataPointType; value: unknown }[] }[] = [];
      const telemetry = withRuntimeMetrics({
        shutdown: async () => {
          const { resourceMetrics } = await capture.metricReader.collect();
          read = resourceMetrics.scopeMetrics
            .filter((scope) => scope.scope.name === "lag")
            .flatMap((scope) => scope.metrics.map((metric) => ({ name: metric.descriptor.name, unit: metric.descriptor.unit, points: metric.dataPoints.map((point) => ({ type: metric.dataPointType, value: point.value })) })));
        },
      });
      // The start loads the two peers first. The timer of lag then ticks before and after the block.
      await turn(100);
      block(BLOCK_MS);
      await turn(50);
      await telemetry.shutdown();

      const blocks = read.find((metric) => metric.name === "lag.event_loop.blocks");
      expect(blocks?.unit).toBe("{block}");
      expect(blocks?.points[0]?.value).toBeGreaterThanOrEqual(1);
      const duration = read.find((metric) => metric.name === "lag.event_loop.block.duration");
      expect(duration?.unit).toBe("s");
      expect(duration?.points[0]?.type).toBe(DataPointType.HISTOGRAM);
      // The longest block is the block of the test, in seconds. A busy computer can make it longer, not shorter.
      expect((duration?.points[0]?.value as { max: number }).max).toBeGreaterThanOrEqual(BLOCK_MS / 1000);
    } finally {
      unregister();
      await capture.shutdown();
    }
  });
});
