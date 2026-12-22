import { describe, expect, it } from "vitest";
import {
  bucketsText,
  histogramQueries,
  METRIC_NAME_LIMIT,
  metricDetail,
  metricNameParams,
  metricOfQuery,
  metricQuery,
  metricSelector,
  metricsOfQuery,
  POINT_LIMIT,
  pointParams,
  pointText,
  PROMQL_EXAMPLES,
  promqlParams,
  promqlSeriesName,
  readMetricNames,
  readPoints,
  readPromql,
  SERIES_LIMIT,
  unitOfQuery,
  type MetricName,
} from "./metrics.ts";
import { positionOf, problemOf, rangeOf, readSeries, type SeriesResult } from "./model.ts";
import { sampleQuery } from "./sample.ts";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const range = rangeOf("1h", NOW);

describe("metric names", () => {
  it("gives the parameters of the route names for the metrics of a range, with the service when it is given", () => {
    expect(metricNameParams(range)).toEqual({ of: "metrics", since: NOW - 3_600_000, until: NOW, limit: METRIC_NAME_LIMIT });
    expect(metricNameParams(range, "api")).toEqual({ of: "metrics", since: NOW - 3_600_000, until: NOW, limit: 1000, service: "api" });
  });

  it("reads the answer of the sink, an array, and skips a row with no name", () => {
    // An answer as the route names of the sink gives it (NameView of @mark1russell7/otel-sink)
    const answer = [{ name: "http.server.duration", count: 12, lastMs: NOW, services: ["api", 4, "web"] }, { count: 3 }, "up", { name: "up" }];
    expect(readMetricNames(answer)).toEqual([
      { name: "http.server.duration", count: 12, lastMs: NOW, services: ["api", "web"] },
      { name: "up", count: 0, lastMs: 0, services: [] },
    ]);
  });

  it("reads the unit of each metric, and gives no unit for a row with no unit, an empty unit or a unit that is not text", () => {
    const answer = [
      { name: "a", count: 1, lastMs: 5, services: [], unit: "s" },
      { name: "b", count: 1, lastMs: 5, services: [], unit: "" },
      { name: "c", count: 1, lastMs: 5, services: [], unit: 3 },
      { name: "d", count: 1, lastMs: 5, services: [] },
    ];
    const read = readMetricNames(answer);
    expect(read.map((m) => [m.name, m.unit])).toEqual([
      ["a", "s"],
      ["b", undefined],
      ["c", undefined],
      ["d", undefined],
    ]);
    expect(read.filter((m) => "unit" in m).map((m) => m.name)).toEqual(["a"]);
  });

  it("reads the answer of a procedure host, an object with the field names, and gives no names for other answers", () => {
    expect(readMetricNames({ names: [{ name: "up", count: 1, lastMs: 5, services: ["api"] }] })).toEqual([{ name: "up", count: 1, lastMs: 5, services: ["api"] }]);
    for (const answer of [null, {}, "up", { names: "up" }, { problems: ["bad"] }]) expect(readMetricNames(answer)).toEqual([]);
  });

  it("gives the detail of a metric: the count of its points and its services", () => {
    expect(metricDetail({ name: "up", count: 240, lastMs: NOW, services: ["api", "web"] })).toBe("points: 240 · api, web");
    expect(metricDetail({ name: "up", count: 0, lastMs: 0, services: [] })).toBe("points: 0");
    expect(metricDetail({ name: "heap", count: 3, lastMs: 0, services: ["api"], unit: "By" })).toBe("points: 3 · unit: By · api");
  });

  it("gives the unit of the query of a picked metric, and no unit for a query of another form", () => {
    const all: readonly MetricName[] = [
      { name: "nodejs.eventloop.delay.max", count: 1, lastMs: 0, services: [], unit: "s" },
      { name: "up", count: 1, lastMs: 0, services: [] },
    ];
    expect(unitOfQuery(all, metricQuery("nodejs.eventloop.delay.max"))).toBe("s");
    expect(unitOfQuery(all, `  ${metricQuery("nodejs.eventloop.delay.max")} `)).toBe("s");
    expect(unitOfQuery(all, metricQuery("up"))).toBeUndefined();
    // rate changes the unit: the view does not show the unit of the metric for it.
    expect(unitOfQuery(all, "sum by (service) (rate(nodejs_eventloop_delay_max[5m]))")).toBeUndefined();
    expect(unitOfQuery(all, metricQuery("other"))).toBeUndefined();
  });
});

describe("the query of a metric", () => {
  it("writes a name with _ for each dot, because the sink reads _ as _ or a dot", () => {
    expect(metricSelector("nodejs.eventloop.delay.max")).toBe("nodejs_eventloop_delay_max");
    expect(metricSelector("up")).toBe("up");
    expect(metricSelector("http.server.duration", "_count")).toBe("http_server_duration_count");
  });

  it("quotes a name that PromQL does not read with no quotes: other characters, a first digit or a word of PromQL", () => {
    expect(metricSelector("queue-depth")).toBe('{"queue-depth"}');
    expect(metricSelector("queue-depth", "_bucket")).toBe('{"queue-depth_bucket"}');
    expect(metricSelector("5xx.count")).toBe('{"5xx.count"}');
    expect(metricSelector('a"b')).toBe('{"a\\"b"}');
    for (const word of ["count", "sum", "by", "offset", "Inf"]) expect(metricSelector(word)).toBe(`{"${word}"}`);
    // A word of PromQL with a suffix is a name again.
    expect(metricSelector("count", "_sum")).toBe("count_sum");
  });

  it("gives the query of a picked metric, and the queries of a histogram", () => {
    expect(metricQuery("nodejs.eventloop.delay.max")).toBe("max by (service) (nodejs_eventloop_delay_max)");
    expect(metricQuery("queue-depth")).toBe('max by (service) ({"queue-depth"})');
    expect(histogramQueries("http.server.duration").map((q) => q.query)).toEqual([
      "sum by (service) (rate(http_server_duration_count[5m]))",
      "histogram_quantile(0.95, sum by (le, service) (rate(http_server_duration_bucket[5m])))",
    ]);
  });

  it("finds the metric of a query: only the query of a picked metric has one", () => {
    const names: MetricName[] = ["nodejs.eventloop.delay.max", "up"].map((name) => ({ name, count: 1, lastMs: NOW, services: [] }));
    expect(metricOfQuery(names, " max by (service) (nodejs_eventloop_delay_max) ")).toBe("nodejs.eventloop.delay.max");
    expect(metricOfQuery(names, metricQuery("up"))).toBe("up");
    for (const query of ["", "up", "max by (service) (down)", "sum by (service) (up)"]) expect(metricOfQuery(names, query)).toBeUndefined();
  });
});

describe("the points of a metric", () => {
  const names: MetricName[] = ["http.server.duration", "queue-depth", "up"].map((name) => ({ name, count: 1, lastMs: NOW, services: [] }));

  it("finds each metric that a query reads: its plain name, its quoted name and the series of a histogram", () => {
    expect(metricsOfQuery(names, metricQuery("up"))).toEqual(["up"]);
    expect(metricsOfQuery(names, 'sum(rate(up{service="api"}[5m]))')).toEqual(["up"]);
    for (const { query } of histogramQueries("http.server.duration")) expect(metricsOfQuery(names, query)).toEqual(["http.server.duration"]);
    expect(metricsOfQuery(names, 'max({"queue-depth", service="api"}) / up')).toEqual(["queue-depth", "up"]);
    expect(metricsOfQuery(names, '{__name__="http.server.duration"}')).toEqual(["http.server.duration"]);
  });

  it("finds no metric in a part of a longer name or in the value of a label", () => {
    for (const query of ["", "uptime", "cup", "up_total", 'down{service="up"}']) expect(metricsOfQuery(names, query)).toEqual([]);
  });

  it("reads no metric in a quoted text that has an escape or no end, also in a long one", () => {
    expect(metricsOfQuery(names, 'down{service="a \\" up"}')).toEqual([]);
    expect(metricsOfQuery(names, 'down{service="a \\\\"} / up')).toEqual(["up"]);
    expect(metricsOfQuery(names, 'down{service="up')).toEqual([]);
    // A regular expression starts again at each escaped quote of this text, so its time is the square of the length
    expect(metricsOfQuery(names, `down{service="${'\\"'.repeat(20_000)} up`)).toEqual([]);
  });

  it("gives the parameters of the route points, with the service when it is given", () => {
    expect(pointParams("up", range)).toEqual({ name: "up", since: NOW - 3_600_000, until: NOW, limit: POINT_LIMIT });
    expect(pointParams("up", range, "api")).toMatchObject({ service: "api" });
  });

  it("reads the full record of a point, and a point of an old sink with no resource and no scope", () => {
    // An answer as the route points of the sink gives it (PointView of @mark1russell7/otel-sink)
    const gauge = {
      timeMs: NOW,
      service: "api",
      metric: "up",
      attributes: { zone: "a" },
      value: 1,
      histogram: null,
      resource: { "service.version": "1.2.0" },
      scope: { name: "lib", version: "1.0.0" },
    };
    const histogram = { ...gauge, value: 12.5, histogram: { count: 3, explicitBounds: [5, 10], bucketCounts: [2, 1, 0] } };
    const old = { timeMs: NOW, service: "api", metric: "up", attributes: {}, value: 0, histogram: null };
    expect(readPoints([gauge, histogram, old, { metric: "up" }, null])).toEqual([gauge, histogram, { ...old, resource: null, scope: null }]);
    expect(readPoints({ rows: [gauge] })).toEqual([gauge]);
    expect(readPoints({ problems: ["bad"] })).toEqual([]);
  });

  it("gives the text of a value, of a histogram and of its buckets", () => {
    const [gauge, histogram] = readPoints([
      { timeMs: NOW, service: "api", metric: "m", value: 0.12345 },
      { timeMs: NOW, service: "api", metric: "m", value: 12.5, histogram: { count: 3, explicitBounds: [5, 10], bucketCounts: [2, 1, 0] } },
    ]);
    if (gauge === undefined || !histogram?.histogram) throw new Error("The sample points are not complete.");
    expect(pointText(gauge)).toBe("0.123");
    expect(pointText(histogram)).toBe("count 3 · sum 12.5");
    expect(bucketsText(histogram.histogram)).toBe("≤ 5: 2 · ≤ 10: 1 · > 10: 0");
    expect(bucketsText({ count: 4, explicitBounds: [], bucketCounts: [4] })).toBe("all: 4");
  });

  it("answers the points of the sample as the sink does: the newest first, with the filters, the resource and the scope", async () => {
    const points = readPoints(await sampleQuery(NOW)("points", pointParams("nodejs.eventloop.time", range, "checkout")));
    expect(points).toHaveLength(POINT_LIMIT);
    expect(points.every((p, i) => p.service === "checkout" && p.metric === "nodejs.eventloop.time" && p.timeMs <= (points[i - 1]?.timeMs ?? NOW))).toBe(true);
    expect(points[0]).toMatchObject({ resource: { "service.name": "checkout" }, scope: { name: "@opentelemetry/instrumentation-runtime-node" } });
  });
});

describe("PromQL", () => {
  it("gives the parameters of the route promql, with the query trimmed and the limit of the series", () => {
    expect(promqlParams({ range, query: " up " })).toEqual({ query: "up", since: NOW - 3_600_000, until: NOW, limit: SERIES_LIMIT });
    expect(promqlParams({ range, query: "up", service: "api", limit: 5, stepMs: 60_000 })).toEqual({ query: "up", since: NOW - 3_600_000, until: NOW, limit: 5, service: "api", step: 60_000 });
  });

  it("reads the series of an answer, and gives undefined for an answer of another kind", () => {
    // An answer as the route promql of the sink gives it (PromqlSeries of @mark1russell7/otel-sink)
    const answer = {
      kind: "series",
      stepMs: 36_000,
      truncated: false,
      series: [{ labels: { __name__: "up", service: "api" }, points: [{ timeMs: NOW - 36_000, value: 1 }, { timeMs: NOW, value: 0 }] }],
    };
    expect(readPromql(answer)).toEqual({ ...answer, series: [{ labels: { __name__: "up", service: "api" }, points: [{ timeMs: NOW - 36_000, value: 1 }, { timeMs: NOW, value: 0 }] }] });
    expect(readPromql(answer)).toEqual(readSeries(answer));
    for (const other of [{ kind: "logs", records: [] }, [], "series", null, { problems: ["bad"] }]) expect(readPromql(other)).toBeUndefined();
  });

  it("names a series in the form of PromQL: the metric name, then the other labels", () => {
    expect(promqlSeriesName({ service: "api", __name__: "up", zone: "a" })).toBe('up{service="api", zone="a"}');
    expect(promqlSeriesName({ __name__: "up" })).toBe("up");
    expect(promqlSeriesName({ service: "api" })).toBe('{service="api"}');
    expect(promqlSeriesName({})).toBe("{}");
  });
});

describe("sample metrics", () => {
  const query = sampleQuery(NOW);
  const names = async (service = ""): Promise<readonly MetricName[]> => readMetricNames(await query("names", metricNameParams(range, service)));
  const run = async (text: string, service?: string): Promise<SeriesResult | undefined> => readPromql(await query("promql", promqlParams({ range, query: text, service })));
  const labelsOf = async (text: string, service?: string): Promise<unknown> => (await run(text, service))?.series.map((s) => s.labels);
  const SERVICES = [{ service: "checkout" }, { service: "gateway" }, { service: "inventory" }];

  it("answers the names of its metrics as the sink does: the order of the names, the counts, the newest time and the services", async () => {
    const all = await names();
    expect(all.map((m) => m.name)).toEqual(["nodejs.eventloop.delay.max", "nodejs.eventloop.time", "nodejs.eventloop.utilization", "v8js.memory.heap.used"]);
    // A point each 30 seconds of one hour, of 3 services. The time of a state and the heap of a space have 2 series for each service.
    expect(all.map((m) => m.count)).toEqual([360, 720, 360, 720]);
    expect(all.every((m) => m.lastMs === NOW - 30_000 && m.services.join() === "checkout,gateway,inventory")).toBe(true);
    expect(all.map((m) => m.unit)).toEqual(["s", "s", "1", "By"]);
    expect((await names("gateway")).map((m) => [m.count, m.services])).toEqual([
      [120, ["gateway"]],
      [240, ["gateway"]],
      [120, ["gateway"]],
      [240, ["gateway"]],
    ]);
    expect(await query("names", { of: "spans" })).toEqual([]);
  });

  it("gives one series of each service for the query of each of its metrics, and the picker finds the metric again", async () => {
    const all = await names();
    for (const metric of all) {
      const result = await run(metricQuery(metric.name));
      expect(result?.series.map((s) => s.labels)).toEqual(SERVICES);
      expect(result?.series.every((s) => s.points.length > 50)).toBe(true);
      expect(metricOfQuery(all, metricQuery(metric.name))).toBe(metric.name);
    }
  });

  it("runs a selector: the labels of the sink, matchers on them, and the service of the page", async () => {
    const heap = await run('v8js_memory_heap_used{service="checkout"}');
    expect(heap?.series.map((s) => promqlSeriesName(s.labels))).toEqual([
      'v8js.memory.heap.used{service="checkout", v8js_heap_space_name="new_space"}',
      'v8js.memory.heap.used{service="checkout", v8js_heap_space_name="old_space"}',
    ]);
    expect(await labelsOf("nodejs_eventloop_delay_max", "gateway")).toEqual([{ __name__: "nodejs.eventloop.delay.max", service: "gateway" }]);
    expect(await labelsOf('nodejs_eventloop_delay_max{service=~"check.*|gate.*"}')).toHaveLength(2);
    expect(await labelsOf('nodejs_eventloop_delay_max{service!="checkout"}')).toHaveLength(2);
    expect(await labelsOf('nodejs_eventloop_delay_max{service!~".+"}')).toEqual([]);
    // A series that does not have a label has the empty text there.
    expect(await labelsOf('nodejs_eventloop_delay_max{zone="", service="checkout"}')).toHaveLength(1);
    expect(await labelsOf('{"nodejs.eventloop.delay.max", service="checkout"}')).toHaveLength(1);
    expect(await run("up")).toEqual({ kind: "series", stepMs: 36_000, series: [], truncated: false });
  });

  it("runs rate: the active time of the event loop each second is its utilization, and the result has no metric name", async () => {
    const rate = await run('sum by (service) (rate(nodejs_eventloop_time{nodejs_eventloop_state="active"}[5m]))');
    expect(rate?.series.map((s) => s.labels)).toEqual(SERVICES);
    expect(rate?.series.every((s) => s.points.length > 50 && s.points.every((p) => p.value > 0.15 && p.value < 0.85))).toBe(true);
    expect(await labelsOf('rate(nodejs_eventloop_time{service="checkout"}[5m])')).toEqual([
      { nodejs_eventloop_state: "active", service: "checkout" },
      { nodejs_eventloop_state: "idle", service: "checkout" },
    ]);
    // The two states of one event loop are all of its time: 1 second each second.
    const whole = await run('sum by (service) (rate(nodejs_eventloop_time{service="checkout"}[5m]))');
    expect(whole?.series[0]?.points.every((p) => Math.abs(p.value - 1) < 1e-9)).toBe(true);
  });

  it("runs the aggregations, with the labels of by that the series have", async () => {
    const count = await run("count(nodejs_eventloop_utilization)");
    expect(count?.series.map((s) => s.labels)).toEqual([{}]);
    expect([...new Set(count?.series[0]?.points.map((p) => p.value))]).toEqual([3]);
    expect(await labelsOf("sum by (nodejs_eventloop_state, service) (nodejs_eventloop_time)")).toHaveLength(6);
    expect(await labelsOf("avg by (zone) (nodejs_eventloop_utilization)")).toEqual([{}]);
    const [least, mean, most] = await Promise.all(["min", "avg", "max"].map(async (op) => (await run(`${op}(nodejs_eventloop_utilization)`))?.series[0]?.points ?? []));
    expect(most?.length).toBe(101);
    expect(most?.every((p, i) => (least?.[i]?.value ?? 9) <= (mean?.[i]?.value ?? -9) && (mean?.[i]?.value ?? 9) <= p.value)).toBe(true);
  });

  it("keeps the limit and the step of a query", async () => {
    const few = readPromql(await query("promql", promqlParams({ range, query: "nodejs_eventloop_time", limit: 4 })));
    expect([few?.series.length, few?.truncated]).toEqual([4, true]);
    const steps = readPromql(await query("promql", promqlParams({ range, query: "max(nodejs_eventloop_delay_max)", stepMs: 600_000 })));
    expect([steps?.stepMs, steps?.series[0]?.points.map((p) => p.timeMs - range.fromMs)]).toEqual([600_000, [0, 600_000, 1_200_000, 1_800_000, 2_400_000, 3_000_000, 3_600_000]]);
  });

  it("runs each example query of the box", async () => {
    for (const example of PROMQL_EXAMPLES) expect((await run(example.query))?.series.length).toBeGreaterThan(0);
  });

  it("refuses a query out of its subset with a 400 answer that gives the position and says that the demo has no sink", async () => {
    const refused = async (text: string): Promise<unknown> => run(text).catch((e: unknown) => e);
    const offset = "max by (service) (nodejs_eventloop_delay_max offset 1h)";
    const error = await refused(offset);
    expect(positionOf(error)).toBe(offset.indexOf("offset"));
    expect(problemOf(error)).toMatch(/^The demo has no sink\./);
    expect(positionOf(await refused("topk(3, nodejs_eventloop_delay_max)"))).toBe(0);
    expect(positionOf(await refused("sum by (service) (histogram_quantile(0.95, x))"))).toBe(18);
    expect(positionOf(await refused("rate(nodejs_eventloop_time)"))).toBe(26);
    expect(positionOf(await refused('nodejs_eventloop_delay_max{service=~"("}'))).toBe(36);
    expect(positionOf(await refused("1 + 1"))).toBe(0);
    // A query that stops early has its problem at its end.
    expect(positionOf(await refused("max(nodejs_eventloop_delay_max"))).toBe(30);
    const empty = await refused("  ");
    expect([problemOf(empty), positionOf(empty)]).toEqual(["query must be a PromQL query of 1 to 4096 characters", undefined]);
  });
});
