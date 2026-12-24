import { setTimeout as delay } from "node:timers/promises";
import { localDev } from "@mark1russell7/service";
import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import { OTLPMetricExporter as JsonExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPMetricExporter as ProtobufExporter } from "@opentelemetry/exporter-metrics-otlp-proto";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { MeterProvider, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { nanos } from "./fixtures.test-util.ts";
import { pointRows, type MetricsExport, type PointRow } from "./otlp.ts";
import { promql } from "./promql.ts";
import { openStore, type Store } from "./store.ts";
import { startSink } from "../test/sink.test-util.ts";

const T0 = 1_700_000_000_000;
const at = (seconds: number): number => T0 + seconds * 1000;

/** One point of a series: its time and its start in seconds from T0, and its value */
interface Point {
  readonly at: number;
  readonly start?: number;
  readonly value: number;
}

/** This function gives the export of a sum, as a sender of cumulative counters writes it. */
const sum = (points: readonly Point[], status = "ok", shape: { isMonotonic?: boolean; aggregationTemporality?: number } = {}): MetricsExport => ({
  resourceMetrics: [
    {
      resource: { attributes: [{ key: "service.name", value: { stringValue: "ci" } }] },
      scopeMetrics: [
        {
          metrics: [
            {
              name: "runs",
              sum: {
                isMonotonic: true,
                aggregationTemporality: 2,
                ...shape,
                dataPoints: points.map((p) => ({
                  timeUnixNano: nanos(at(p.at)),
                  ...(p.start === undefined ? {} : { startTimeUnixNano: nanos(at(p.start)) }),
                  asInt: p.value,
                  attributes: [{ key: "status", value: { stringValue: status } }],
                })),
              },
            },
          ],
        },
      ],
    },
  ],
});

const withStore = <T>(points: readonly PointRow[], read: (store: Store) => T): T => {
  const store = openStore(":memory:");
  try {
    store.insert({ points });
    return read(store);
  } finally {
    store.close();
  }
};

/** This function gives the value of a query with one series at a time, or undefined for no series. */
const valueAt = (store: Store, query: string, seconds: number): number | undefined => {
  const { series } = promql(store.db, { query, sinceMs: T0, limit: 10, stepMs: 0, timeMs: at(seconds) }, at(seconds));
  expect(series.length).toBeLessThanOrEqual(1);
  return series[0]?.points[0]?.value;
};

describe("the start of a counter in PromQL", () => {
  it("counts the first value of each series: three failed runs with three statuses are 3, not 0", () => {
    const runs = ["timeout", "crash", "refused"].flatMap((status, i) => pointRows(sum([{ at: 100 * (i + 1), start: 100 * (i + 1) - 1, value: 1 }], status)));
    withStore(runs, (store) => {
      expect(valueAt(store, "sum(increase(runs[1h]))", 1000)).toBe(3);
      expect(valueAt(store, "sum(rate(runs[1h]))", 1000)).toBeCloseTo(3 / 3600, 12);
      // The rest of a budget of 6 failures
      expect(valueAt(store, "1 - sum(increase(runs[1h])) / 6", 1000)).toBe(0.5);
    });
    // The same runs from a sender that gives no start: one point is no change, as before.
    withStore(runs.map(({ startNs: _, ...row }) => row), (store) => expect(valueAt(store, "sum(increase(runs[1h]))", 1000)).toBeUndefined());
  });

  it("counts a restart whose first value is higher than the last value before it", () => {
    const points = pointRows(sum([{ at: 10, start: 0, value: 2 }, { at: 20, start: 0, value: 3 }, { at: 40, start: 35, value: 5 }]));
    // 3 before the restart and 5 after it
    withStore(points, (store) => expect(valueAt(store, "increase(runs[41s])", 40)).toBe(8));
    // With no start, the values look like one life of the counter: from 2 to 5.
    withStore(points.map(({ startNs: _, ...row }) => row), (store) => expect(valueAt(store, "increase(runs[41s])", 40)).toBeLessThan(6));
  });

  it("uses a zero only at its place: not before the first point of its start, and not when the start is out of the range", () => {
    withStore(pointRows(sum([{ at: 10, value: 4 }, { at: 50, start: 20, value: 7 }, { at: 60, start: 20, value: 9 }])), (store) => {
      // At 30 s the sink has no point of the new start.
      expect(valueAt(store, "increase(runs[1m])", 30)).toBeUndefined();
      // The range (45 s, 60 s] has the points 7 and 9 only: 2 in 10 s, extrapolated by 5 s to the start.
      expect(valueAt(store, "increase(runs[15s])", 60)).toBeCloseTo(3, 9);
    });
  });

  it("gives a start to counters and histograms with a cumulative value only", () => {
    const startOf = (shape: Parameters<typeof sum>[2], point: Point): unknown => pointRows(sum([point], "ok", shape))[0]?.startNs;
    const point = { at: 10, start: 5, value: 1 };
    expect(startOf({}, point)).toBe(BigInt(nanos(at(5))));
    expect(startOf({ isMonotonic: false }, point)).toBeUndefined();
    expect(startOf({ aggregationTemporality: 1 }, point)).toBeUndefined();
    expect(startOf({}, { ...point, start: 10 })).toBeUndefined();
    const histogram = (aggregationTemporality: number): MetricsExport => ({
      resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: "wait", histogram: { aggregationTemporality, dataPoints: [{ startTimeUnixNano: nanos(at(5)), timeUnixNano: nanos(at(10)), count: "2", sum: 3, explicitBounds: [1], bucketCounts: ["1", "1"] }] } }] }] }],
    });
    expect(pointRows(histogram(1))[0]?.startNs).toBeUndefined();
    withStore(pointRows(histogram(2)), (store) => {
      expect(valueAt(store, "increase(wait_count[1m])", 30)).toBe(2);
      expect(valueAt(store, "increase(wait_sum[1m])", 30)).toBe(3);
      expect(valueAt(store, 'increase(wait_bucket{le="1"}[1m])', 30)).toBe(1);
    });
  });

  it("gives the exact count when the range has each start and ends at the last point", () => {
    // Each life of the process: the wait before its start, the wait to each point, and the count between two points
    const life = fc.record({ gap: fc.integer({ min: 1, max: 20 }), points: fc.array(fc.tuple(fc.integer({ min: 1, max: 20 }), fc.integer({ min: 0, max: 50 })), { minLength: 1, maxLength: 5 }) });
    for (const seed of seedsFrom(process.env["SEED"], [seedOf("promql-start"), seedOf("promql-start-2")]))
      fc.assert(
        fc.property(fc.array(life, { minLength: 1, maxLength: 4 }), (lives) => {
          let time = 0;
          let total = 0;
          const points = lives.flatMap(({ gap, points: steps }) => {
            const start = (time += gap);
            let value = 0;
            return steps.map(([wait, more]): Point => {
              time += wait;
              value += more;
              total += more;
              return { at: time, start, value };
            });
          });
          withStore(pointRows(sum(points)), (store) => expect(valueAt(store, "increase(runs[1h])", time)).toBeCloseTo(total, 6));
        }),
        { seed, numRuns: 100 },
      );
  });

  it.each([["JSON", JsonExporter], ["protobuf", ProtobufExporter]])("counts the first value of a counter of the SDK over %s, and no first reading of an observable counter", async (_, Exporter) => {
    const { life, port } = await startSink({ profile: localDev, path: ":memory:" });
    const base = `http://127.0.0.1:${port}`;
    const reader = new PeriodicExportingMetricReader({ exporter: new Exporter({ url: `${base}/v1/metrics` }), exportIntervalMillis: 3_600_000 });
    const provider = new MeterProvider({ resource: resourceFromAttributes({ "service.name": "ci" }), readers: [reader] });
    try {
      const meter = provider.getMeter("test");
      meter.createCounter("runs").add(1, { status: "timeout" });
      let cpu = 100;
      meter.createObservableCounter("cpu").addCallback((result) => result.observe(cpu));
      // The start of a counter of the SDK is its first record, in whole milliseconds. An export in the same millisecond
      // has its first point at its start, as an observable counter has, so the sink cannot tell them apart.
      await delay(5);
      await provider.forceFlush();
      cpu = 105;
      await provider.forceFlush();
      const read = async (query: string): Promise<number | undefined> => {
        const answer = await fetch(`${base}/api/promql?${new URLSearchParams({ query, time: String(Date.now() + 1), since: "0" }).toString()}`);
        const { series } = (await answer.json()) as { series: { points: { value: number }[] }[] };
        return series[0]?.points[0]?.value;
      };
      // The count is 1. PromQL extrapolates it after the last point by at most 1.1 of the mean interval: a factor of
      // 1.55 here. Without the start of the counter, the increase is 0.
      const runs = await read("max(increase(runs[1h]))");
      expect(runs).toBeGreaterThanOrEqual(1);
      expect(runs).toBeLessThanOrEqual(1.56);
      // 5 between the two readings, extrapolated by at most 1.1 of their interval to each end: 16. A start at 0 gives 105.
      expect(await read("max(increase(cpu[1h]))")).toBeLessThanOrEqual(16.1);
    } finally {
      await provider.shutdown();
      await life.shutdown();
    }
  });
});
