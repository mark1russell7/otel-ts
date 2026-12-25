/**
 * The telemetry of the workers of the sink: each round of the prune, of the alert rules and of the checks has a span in a
 * trace of its own and a point of the loop metrics. The runner gives both in `run()`, with no code of the sink.
 */
import { startNodeContext, type NodeMeterProvider } from "@mark1russell7/otel-ts/node/context";
import { exportMeterProvider } from "@mark1russell7/otel-ts/node/export";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { localDev } from "@mark1russell7/service";
import { SpanKind } from "@opentelemetry/api";
import { AggregationTemporality, InMemoryMetricExporter } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SHAPE_CHECK_SPAN } from "./shape-check.ts";
import { startSink } from "../test/sink.test-util.ts";

const capture = captureTelemetry({ sdk: "external" });
const metricExporter = new InMemoryMetricExporter(AggregationTemporality.DELTA);
let meters: NodeMeterProvider | undefined;
let telemetry: ReturnType<typeof startNodeContext> | undefined;
let life: Awaited<ReturnType<typeof startSink>>["life"] | undefined;

beforeAll(async () => {
  const meterFactory = exportMeterProvider({ env: {}, exporter: metricExporter });
  telemetry = startNodeContext({
    serviceName: "otel-sink",
    env: {},
    spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })],
    ...(meterFactory === undefined ? {} : { meterProvider: (resource) => (meters = meterFactory(resource)) }),
  });
  ({ life } = await startSink({ profile: localDev, path: ":memory:" }));
});

afterAll(async () => {
  await life?.shutdown("the test ended");
  await telemetry?.shutdown();
});

/** The spans with one name */
const named = async (name: string) => (await capture.spans()).filter((span) => span.name === name);

describe("the telemetry of the workers", () => {
  it("gives each round of the prune one span in a trace of its own, with the deletes in it and a link to the start", async () => {
    await vi.waitFor(async () => expect(await named("retention round")).toHaveLength(1), { timeout: 3000 });
    const [round] = await named("retention round");
    const [start] = await named("otel-sink start");
    expect(round?.kind).toBe(SpanKind.INTERNAL);
    expect(round?.parentSpanContext).toBeUndefined();
    expect(round?.attributes).toEqual({ "loop.name": "retention", "loop.lane": 0, "loop.round": 1 });
    expect(round?.links.map((link) => link.context.spanId)).toEqual([start?.spanContext().spanId]);
    for (const table of ["spans", "logs", "points", "profiles"]) {
      const deletes = await named(`DELETE ${table}`);
      expect(deletes.map((span) => span.spanContext().traceId), table).toEqual([round?.spanContext().traceId]);
    }
  });

  it("links the check of the shape to its round", async () => {
    await vi.waitFor(async () => expect(await named("shape-check round")).toHaveLength(1), { timeout: 3000 });
    const [round] = await named("shape-check round");
    const [check] = await named(SHAPE_CHECK_SPAN);
    expect(check?.links.map((link) => link.context.spanId)).toEqual([round?.spanContext().spanId]);
  });

  it("gives each worker a point of the loop metrics, with its name", async () => {
    await meters?.forceFlush();
    const metrics = metricExporter.getMetrics().flatMap((resource) => resource.scopeMetrics.flatMap((scope) => scope.metrics));
    for (const name of ["loop.rounds", "loop.round.duration", "loop.lateness"])
      expect(new Set(metrics.filter((metric) => metric.descriptor.name === name).flatMap((metric) => metric.dataPoints.map((point) => point.attributes["loop.name"]))), name).toEqual(new Set(["retention", "shape-check"]));
  });
});
