import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { metrics, nanos, spanId, traceId } from "./fixtures.test-util.ts";
import { grafanaAnswer } from "./grafana.ts";
import { pointRows, type MetricsExport, type OtlpExemplar } from "./otlp.ts";
import { MAX_EXEMPLARS, promql, promqlExemplars, PromqlError, type PromqlWindow } from "./promql.ts";
import { openStore, type Store } from "./store.ts";

const NOW = Date.UTC(2026, 11, 21, 12);
const HOUR = 3_600_000;
const WINDOW: PromqlWindow = { sinceMs: NOW - HOUR, untilMs: NOW, limit: 100, query: "" };

const exemplar = (trace: number, value: number, timeMs: number): OtlpExemplar => ({ timeUnixNano: nanos(timeMs), asDouble: value, traceId: traceId(trace), spanId: spanId(1) });

/** A gauge `queue.depth` of one service, with one point and its exemplars */
const gauge = (service: string, timeMs: number, value: number, exemplars: readonly OtlpExemplar[]): MetricsExport => ({
  resourceMetrics: [
    {
      resource: { attributes: [{ key: "service.name", value: { stringValue: service } }] },
      scopeMetrics: [{ metrics: [{ name: "queue.depth", gauge: { dataPoints: [{ timeUnixNano: nanos(timeMs), asDouble: value, exemplars }] } }] }],
    },
  ],
});

let store: Store;

beforeAll(() => {
  store = openStore(":memory:");
  store.insert({
    points: [
      // The histogram `duration` has the bounds 0.1 and 1. The exemplar of trace 5 is two hours old: out of the window.
      ...pointRows(metrics(NOW - 5_000, [exemplar(2, 0.05, NOW - 60_000), exemplar(3, 0.9, NOW - 30_000), exemplar(4, 2.5, NOW - 20_000), exemplar(5, 0.5, NOW - 2 * HOUR)])),
      ...pointRows(gauge("api", NOW - 10_000, 4, [exemplar(6, 4, NOW - 11_000)])),
      ...pointRows(gauge("billing", NOW - 10_000, 9, [exemplar(7, 9, NOW - 12_000)])),
      // A point after the end of the window and its lookback: the sink does not read it.
      ...pointRows(gauge("api", NOW + 10 * 60_000, 1, [exemplar(8, 1, NOW - 1_000)])),
    ],
  });
});

afterAll(() => store.close());

const ids = (window: Partial<PromqlWindow> & { readonly query: string }): Record<string, string[]> =>
  Object.fromEntries(promqlExemplars(store.db, { ...WINDOW, ...window }, NOW).series.map((s) => [JSON.stringify(s.labels), s.exemplars.map((e) => e.traceId)]));

describe("the exemplars of a PromQL query", () => {
  it("puts each exemplar of a histogram on the bucket that holds its value, with its time, value and ids", () => {
    const answer = promqlExemplars(store.db, { ...WINDOW, query: "duration_bucket" }, NOW);
    expect(answer.kind).toBe("exemplars");
    expect(answer.truncated).toBe(false);
    expect(answer.series.map((s) => [s.labels["le"], s.exemplars.map((e) => e.value)])).toEqual([
      ["+Inf", [2.5]],
      ["0.1", [0.05]],
      ["1", [0.9]],
    ]);
    expect(answer.series[2]).toEqual({
      labels: { __name__: "duration_bucket", le: "1", service: "api" },
      exemplars: [{ timeMs: NOW - 30_000, value: 0.9, traceId: traceId(3), spanId: spanId(1), attributes: {} }],
    });
  });

  it("reads the selectors inside functions and aggregations, as the query_exemplars API of Prometheus does", () => {
    expect(Object.values(ids({ query: "histogram_quantile(0.95, sum by (le, service) (rate(duration_bucket[5m])))" })).flat().sort()).toEqual([traceId(2), traceId(3), traceId(4)].sort());
    expect(Object.values(ids({ query: "max by (service) (queue_depth)" })).flat().sort()).toEqual([traceId(6), traceId(7)].sort());
    // The count and the sum of a histogram have its exemplars too, with no `le`.
    expect(Object.keys(ids({ query: "duration_count" }))).toEqual([JSON.stringify({ __name__: "duration_count", service: "api" })]);
  });

  it("applies the label matchers, the service and the window, and keeps the stored metric name as the PromQL route does", () => {
    expect(ids({ query: 'duration_bucket{le="1"}' })).toEqual({ [JSON.stringify({ __name__: "duration_bucket", le: "1", service: "api" })]: [traceId(3)] });
    expect(ids({ query: 'queue_depth{service=~"bill.*"}' })).toEqual({ [JSON.stringify({ __name__: "queue.depth", service: "billing" })]: [traceId(7)] });
    expect(ids({ query: "queue_depth", service: "api" })).toEqual({ [JSON.stringify({ __name__: "queue.depth", service: "api" })]: [traceId(6)] });
    // The window from two hours before gives the old exemplar of trace 5 too.
    expect(ids({ query: "duration_bucket", sinceMs: NOW - 3 * HOUR })[JSON.stringify({ __name__: "duration_bucket", le: "1", service: "api" })]).toEqual([traceId(5), traceId(3)]);
    expect(ids({ query: "nothing_here" })).toEqual({});
  });

  it("cuts the answer at the limit of series and tells it", () => {
    const answer = promqlExemplars(store.db, { ...WINDOW, query: "duration_bucket", limit: 1 }, NOW);
    expect([answer.series.length, answer.truncated]).toEqual([1, true]);
    expect(MAX_EXEMPLARS).toBeGreaterThan(0);
  });

  it("refuses a query that the PromQL route refuses, with the same position", () => {
    const refused = (run: () => unknown): number | undefined => {
      try {
        run();
        return undefined;
      } catch (error) {
        return error instanceof PromqlError ? error.position : -1;
      }
    };
    for (const query of ["sum(queue_depth) + topk(1, queue_depth)", "rate(queue_depth)", "queue_depth[5m]", "{}"]) {
      const position = refused(() => promqlExemplars(store.db, { ...WINDOW, query }, NOW));
      expect(position, query).toBeGreaterThanOrEqual(0);
      expect(position, query).toBe(refused(() => promql(store.db, { ...WINDOW, query }, NOW)));
    }
  });

  for (const seed of seedsFrom(process.env["SEED"], [seedOf("sink-exemplar-bucket")]))
    it(`puts an exemplar on the smallest bound that is not less than its value (seed ${seed})`, () => {
      fc.assert(
        fc.property(
          fc.uniqueArray(fc.integer({ min: -50, max: 50 }), { minLength: 1, maxLength: 6 }).map((b) => b.toSorted((x, y) => x - y)),
          fc.integer({ min: -60, max: 60 }),
          (bounds, value) => {
            const own = openStore(":memory:");
            try {
              own.insert({
                points: pointRows({
                  resourceMetrics: [
                    {
                      resource: { attributes: [{ key: "service.name", value: { stringValue: "api" } }] },
                      scopeMetrics: [
                        {
                          metrics: [
                            {
                              name: "h",
                              histogram: {
                                dataPoints: [
                                  { timeUnixNano: nanos(NOW - 1000), count: "1", sum: value, explicitBounds: bounds, bucketCounts: [...bounds.map(() => "0"), "1"], exemplars: [exemplar(1, value, NOW - 2000)] },
                                ],
                              },
                            },
                          ],
                        },
                      ],
                    },
                  ],
                }),
              });
              const [series] = promqlExemplars(own.db, { ...WINDOW, query: "h_bucket" }, NOW).series;
              const bound = bounds.find((b) => b >= value);
              return series?.labels["le"] === (bound === undefined ? "+Inf" : String(bound)) && series.exemplars[0]?.value === value;
            } finally {
              own.close();
            }
          },
        ),
        { seed, numRuns: 60 },
      );
    });
});

describe("the telemetry of an exemplar query", () => {
  it("makes one client span with the database conventions, and an error record with the position for a refused query", async () => {
    const capture = captureTelemetry();
    const unregister = capture.register();
    try {
      promqlExemplars(store.db, { ...WINDOW, query: "duration_bucket" }, NOW);
      expect(() => promqlExemplars(store.db, { ...WINDOW, query: "rate(queue_depth)" }, NOW)).toThrow(PromqlError);
      const spans = (await capture.spans()).filter((span) => span.name === "promql exemplars");
      expect(
        spans.map((span) => [
          span.kind,
          span.attributes["db.system.name"],
          span.attributes["db.operation.name"],
          span.attributes["db.query.summary"],
          span.attributes["otel_sink.promql.series"],
          span.attributes["otel_sink.promql.exemplars"],
          span.attributes["error.type"],
          typeof span.attributes["otel_sink.promql.error_position"],
          span.status.code,
          span.events.map((event) => event.name),
        ]),
      ).toEqual([
        [SpanKind.CLIENT, "sqlite", "promql exemplars", "promql exemplars points", 3, 3, undefined, "undefined", SpanStatusCode.UNSET, []],
        [SpanKind.CLIENT, "sqlite", "promql exemplars", "promql exemplars points", undefined, undefined, "PromqlError", "number", SpanStatusCode.ERROR, ["exception"]],
      ]);
    } finally {
      unregister();
      await capture.shutdown();
    }
  });
});

describe("the query_exemplars API of Prometheus", () => {
  const ask = (values: Record<string, string>) =>
    grafanaAnswer(store.db, "GET /api/v1/query_exemplars", { params: new URLSearchParams(values), path: "", accept: "" }, NOW);

  it("gives the series labels and the exemplars with trace_id, span_id, the value as text and the time in seconds", () => {
    const reply = ask({ query: 'duration_bucket{le="1"}', start: String((NOW - HOUR) / 1000), end: String(NOW / 1000) });
    expect(reply.status).toBe(200);
    expect(JSON.parse(String(reply.body))).toEqual({
      status: "success",
      data: [
        {
          seriesLabels: { __name__: "duration_bucket", le: "1", service: "api" },
          exemplars: [{ labels: { trace_id: traceId(3), span_id: spanId(1) }, value: "0.9", timestamp: (NOW - 30_000) / 1000 }],
        },
      ],
    });
  });

  it("answers 400 in the error shape of Prometheus to a bad query or a bad window", () => {
    for (const values of [{ query: "rate(queue_depth)" }, { query: "" }, { query: "queue_depth", start: String(NOW / 1000), end: String((NOW - HOUR) / 1000) }]) {
      const reply = ask(values);
      expect(reply.status, JSON.stringify(values)).toBe(400);
      expect(JSON.parse(String(reply.body))).toMatchObject({ status: "error", errorType: "bad_data" });
    }
  });
});
