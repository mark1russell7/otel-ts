/**
 * The gauge of a thing that is gone. An observable gauge reads a set of things, for example the drives of a computer.
 * When a thing goes, its callback gives no value for it. The tests compare each export with the points that the
 * callback gave, as `captureTelemetry()` reads them.
 *
 * `captureTelemetry()` alone cannot find a repeated value: its reader has the delta temporality for each instrument.
 * So the tests run the same callback on the setup of a service, `exportMeterProvider()`, and on the capture.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type { Meter } from "@opentelemetry/api";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { AggregationTemporality, DataPointType, InMemoryMetricExporter, InstrumentType, MeterProvider } from "@opentelemetry/sdk-metrics";
import { seedOf } from "@mark1russell7/rigor-generators";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { startOtlpCollector } from "@mark1russell7/rigor-testkit/otlp";
import { meterProviderFromEnv } from "../../src/node-env.js";
import { exportMeterProvider, type GoneGaugeOptions } from "../../src/node-export.js";
import { metricReaderSettings, nodeMetricReaders } from "../../src/node-metric-exporters.js";
import { collectReadings, PullMetricReader } from "../../src/pull.js";

const stops: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const stop of stops.splice(0)) await stop();
});

/** This function starts the meter provider of a service with an exporter in memory, and gives a read of one export. */
function startService(options: GoneGaugeOptions = {}) {
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const provider = exportMeterProvider({ env: {}, exporter, ...options })?.(resourceFromAttributes({ "service.name": "gone-gauges" }));
  if (provider === undefined) throw new Error("the service has no meter provider");
  stops.push(() => provider.shutdown());
  /** This function exports one time, and gives the value of each point by the name of its metric and its thing. */
  const exportOnce = async (): Promise<Record<string, unknown>> => {
    exporter.reset();
    await provider.forceFlush();
    return Object.fromEntries(
      exporter
        .getMetrics()
        .flatMap((each) => each.scopeMetrics)
        .flatMap((scope) => scope.metrics)
        .flatMap((metric) =>
          metric.dataPoints.map((point) => [
            `${metric.descriptor.name} ${String(point.attributes["thing"])}`,
            metric.dataPointType === DataPointType.HISTOGRAM ? (point.value as { count: number }).count : point.value,
          ]),
        ),
    );
  };
  return { meter: provider.getMeter("gone-gauges"), exportOnce };
}

/** This function adds the gauge `fill`, which reads each thing of `things` at each collection. */
const watch = (meter: Meter, things: ReadonlyMap<string, number>): void => {
  meter.createObservableGauge("fill").addCallback((result) => {
    for (const [thing, value] of things) result.observe(value, { thing });
  });
};

describe("dropGoneGauges of exportMeterProvider", () => {
  it("gives no point for a thing that went between two reads, and the point of a thing that came back", async () => {
    const things = new Map([
      ["drive-a", 10],
      ["drive-b", 20],
    ]);
    const service = startService({ dropGoneGauges: true });
    const capture = captureTelemetry();
    stops.push(() => capture.shutdown());
    watch(service.meter, things);
    watch(capture.meterProvider.getMeter("gone-gauges"), things);
    const observed = async () => (await capture.metricPoints()).map((point) => `${point.name} ${String(point.attributes["thing"])}`).sort();

    expect(await service.exportOnce()).toEqual({ "fill drive-a": 10, "fill drive-b": 20 });
    expect(await observed()).toEqual(["fill drive-a", "fill drive-b"]);

    things.delete("drive-b");
    expect(await observed()).toEqual(["fill drive-a"]);
    expect(await service.exportOnce()).toEqual({ "fill drive-a": 10 });

    things.set("drive-b", 25);
    expect(await service.exportOnce()).toEqual({ "fill drive-a": 10, "fill drive-b": 25 });
  });

  it("repeats the last value of a gone thing by default, as the SDK does", async () => {
    const things = new Map([["drive-a", 10]]);
    const service = startService();
    watch(service.meter, things);

    await service.exportOnce();
    things.delete("drive-a");

    expect(await service.exportOnce()).toEqual({ "fill drive-a": 10 });
  });

  it("changes no other instrument: each export has the same totals with and without the option", async () => {
    const THINGS = ["a", "b", "c"] as const;
    const step = fc.record({ present: fc.subarray([...THINGS]), used: fc.subarray([...THINGS]), amount: fc.integer({ min: 1, max: 9 }) });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 2, maxLength: 6 }), async (steps) => {
        let present: readonly string[] = [];
        const services = [startService({ dropGoneGauges: true }), startService()].map(({ meter, exportOnce }) => {
          const observe = { fill: meter.createObservableGauge("fill"), read: meter.createObservableCounter("read"), open: meter.createObservableUpDownCounter("open") };
          for (const instrument of Object.values(observe)) {
            instrument.addCallback((result) => {
              for (const thing of present) result.observe(7, { thing });
            });
          }
          const counter = meter.createCounter("calls");
          const upDown = meter.createUpDownCounter("queue");
          const histogram = meter.createHistogram("time");
          const gauge = meter.createGauge("level");
          const use = (thing: string, amount: number) => {
            counter.add(amount, { thing });
            upDown.add(-amount, { thing });
            histogram.record(amount, { thing });
            gauge.record(amount, { thing });
          };
          return { use, exportOnce };
        });
        for (const { present: now, used, amount } of steps) {
          present = now;
          for (const { use } of services) for (const thing of used) use(thing, amount);
          const [dropped = {}, repeated = {}] = await Promise.all(services.map(({ exportOnce }) => exportOnce()));
          const isFill = (key: string) => key.startsWith("fill ");
          expect(Object.keys(dropped).filter(isFill).sort()).toEqual(now.map((thing) => `fill ${thing}`).sort());
          const others = (values: Record<string, unknown>) => Object.fromEntries(Object.entries(values).filter(([key]) => !isFill(key)));
          expect(others(dropped)).toEqual(others(repeated));
        }
      }),
      { seed: seedOf("otel-ts gone gauges: the other instruments"), numRuns: 50 },
    );
  });

  it("keeps the temporality that the exporter asks for each other instrument", () => {
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    exporter.selectAggregationTemporality = (type) =>
      type === InstrumentType.COUNTER || type === InstrumentType.HISTOGRAM ? AggregationTemporality.DELTA : AggregationTemporality.CUMULATIVE;
    const [reader] = nodeMetricReaders(metricReaderSettings({}), exporter, true);

    const deltas = Object.values(InstrumentType).filter((type) => reader?.selectAggregationTemporality(type) === AggregationTemporality.DELTA);

    expect(deltas.sort()).toEqual([InstrumentType.COUNTER, InstrumentType.HISTOGRAM, InstrumentType.OBSERVABLE_GAUGE].sort());
  });

  it("gives no point for a callback that fails, in place of its last value", async () => {
    const service = startService({ dropGoneGauges: true });
    let broken = false;
    service.meter.createObservableGauge("fill").addCallback((result) => {
      if (broken) throw new Error("no read");
      result.observe(10, { thing: "drive-a" });
    });

    expect(await service.exportOnce()).toEqual({ "fill drive-a": 10 });
    broken = true;
    expect(await service.exportOnce()).toEqual({});
  });
});

describe("dropGoneGauges of meterProviderFromEnv", () => {
  it.each([
    { dropGoneGauges: true, metrics: 1 },
    { dropGoneGauges: false, metrics: 2 },
  ])("exports a gauge of a gone thing $metrics time(s) in two OTLP exports with dropGoneGauges $dropGoneGauges", async ({ dropGoneGauges, metrics }) => {
    const collector = await startOtlpCollector();
    stops.push(() => collector.close());
    // The OTLP exporter reads its endpoint and its temporality from process.env
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", collector.endpoint);
    vi.stubEnv("OTEL_EXPORTER_OTLP_METRICS_ENDPOINT", undefined);
    vi.stubEnv("OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE", "cumulative");
    const env = { OTEL_EXPORTER_OTLP_ENDPOINT: collector.endpoint, OTEL_EXPORTER_OTLP_PROTOCOL: "http/json" };
    const provider = (await meterProviderFromEnv(env, { dropGoneGauges }))?.(resourceFromAttributes({ "service.name": "gone-gauges" }));
    if (provider === undefined) throw new Error("the service has no meter provider");
    const things = new Map([["drive-a", 10]]);
    watch(provider.getMeter("drives"), things);
    provider.getMeter("work").createCounter("calls").add(1);

    await provider.forceFlush();
    things.clear();
    await provider.forceFlush();

    expect(collector.unread("metrics")).toBe(0);
    expect(Object.fromEntries(collector.counts("metrics"))).toEqual({ drives: metrics, work: 2 });
    await provider.shutdown();
  });
});

describe("dropGoneGauges of PullMetricReader", () => {
  it.each(["cumulative", "delta"] as const)("gives no reading for a gone thing with the temporality %s, and the same counter as without the option", async (temporality) => {
    const things = new Map([
      ["drive-a", 10],
      ["drive-b", 20],
    ]);
    const read = async (dropGoneGauges: boolean) => {
      const reader = new PullMetricReader({ temporality, dropGoneGauges });
      const provider = new MeterProvider({ readers: [reader] });
      stops.push(() => provider.shutdown());
      const meter = provider.getMeter("gone-gauges");
      watch(meter, things);
      const calls = meter.createCounter("calls");
      const level = meter.createGauge("level");
      calls.add(2);
      level.record(3);
      return async () => {
        const { readings } = await collectReadings(reader, 0);
        calls.add(5);
        return Object.fromEntries(readings.map(({ series, value }) => [series, value]));
      };
    };
    const dropping = await read(true);
    const repeating = await read(false);

    const first = { calls: 2, level: 3, 'fill{thing="drive-a"}': 10, 'fill{thing="drive-b"}': 20 };
    expect(await dropping()).toEqual(first);
    expect(await repeating()).toEqual(first);
    things.delete("drive-b");
    const calls = temporality === "delta" ? 5 : 7;
    expect(await dropping()).toEqual({ calls, level: 3, 'fill{thing="drive-a"}': 10 });
    expect(await repeating()).toEqual({ calls, level: 3, 'fill{thing="drive-a"}': 10, 'fill{thing="drive-b"}': 20 });
  });

  it("keeps a gone thing for one more collection when a second reader collected it, and then drops it", async () => {
    const things = new Map([["drive-a", 10]]);
    const [first, second] = [new PullMetricReader({ dropGoneGauges: true }), new PullMetricReader({ dropGoneGauges: true })];
    const provider = new MeterProvider({ readers: [first, second] });
    stops.push(() => provider.shutdown());
    watch(provider.getMeter("gone-gauges"), things);
    const series = async (reader: PullMetricReader) => (await collectReadings(reader, 0)).readings.map((reading) => reading.series);

    expect(await series(first)).toEqual(['fill{thing="drive-a"}']);
    things.clear();
    // The SDK gives each read of a callback to each reader
    expect(await series(second)).toEqual(['fill{thing="drive-a"}']);
    expect(await series(second)).toEqual([]);
    expect(await series(first)).toEqual([]);
  });
});
