import { describe, expect, it } from "vitest";
import type { PointRow } from "./otlp.ts";
import { compilePromql, promql, PromqlError, promqlSql, promqlWindowProblems, type PromqlWindow } from "./promql.ts";
import { openStore, type Store } from "./store.ts";

const T0 = 1_700_000_000_000;
const NOW = T0 + 60_000;
const S = 1000;

/** A point row of the store. The time is in seconds from T0. */
const row = (seconds: number, service: string, metric: string, attributes: Record<string, string>, value: number | null, histogram: object | null = null): PointRow => ({
  timeNs: BigInt(T0 + seconds * S) * 1_000_000n,
  service,
  metric,
  attributes: JSON.stringify(attributes),
  value,
  histogram: histogram === null ? null : JSON.stringify(histogram),
});

const EVERY_10S = [10, 20, 30, 40, 50, 60];

/**
 * A store with fixed points:
 * - the counter `http.requests` of the service `api` on two routes. The route `/` has a reset at 40 s.
 * - the same counter of the service `hidden-voice`. The tests of the guest cut read it.
 * - the gauge `queue_depth` of the services `api` and `billing`.
 * - the histogram `latency` of the service `api`, with the bounds 0.1 and 1, at 20 s and 50 s.
 */
function seeded(): Store {
  const store = openStore(":memory:");
  const root = [0, 10, 20, 5, 15, 25];
  const pay = [100, 110, 120, 130, 140, 150];
  store.insert({
    points: [
      ...EVERY_10S.map((at, i) => row(at, "api", "http.requests", { route: "/", "http.method": "GET" }, root[i]!)),
      ...EVERY_10S.map((at, i) => row(at, "api", "http.requests", { route: "/pay", "http.method": "GET" }, pay[i]!)),
      ...EVERY_10S.map((at, i) => row(at, "hidden-voice", "http.requests", { route: "/voice" }, i)),
      row(10, "api", "queue_depth", {}, 3),
      row(30, "api", "queue_depth", {}, 7),
      row(50, "api", "queue_depth", {}, 5),
      row(20, "billing", "queue_depth", {}, 9),
      row(20, "api", "latency", {}, 2, { count: 4, explicitBounds: [0.1, 1], bucketCounts: [1, 2, 1] }),
      row(50, "api", "latency", {}, 5, { count: 10, explicitBounds: [0.1, 1], bucketCounts: [4, 4, 2] }),
    ],
  });
  return store;
}

/** Two steps: 30 s and 60 s after T0 */
const WINDOW = { sinceMs: T0 + 30 * S, limit: 50, stepMs: 30 * S };

const ROOT = { __name__: "http.requests", http_method: "GET", route: "/", service: "api" };
const PAY = { ...ROOT, route: "/pay" };
const { __name__: _root, ...ROOT_RATE } = ROOT;
const { __name__: _pay, ...PAY_RATE } = PAY;
const QUEUE_API = { __name__: "queue_depth", service: "api" };
const QUEUE_BILLING = { __name__: "queue_depth", service: "billing" };
const BUCKET = { __name__: "latency_bucket", service: "api" };

/** A row of the table: the query, the window when it is not `WINDOW`, and the series (times in seconds from T0) */
interface Case {
  readonly query: string;
  readonly window?: Partial<PromqlWindow>;
  readonly series: readonly { readonly labels: Record<string, string>; readonly points: readonly (readonly [number, number])[] }[];
}

// The extrapolated rate of the route `/` at 30 s: 3 points in (0 s, 30 s], from 0 to 20. The zero of the counter is at
// the first point, thus the increase is 20 over 30 s.
const CASES: readonly Case[] = [
  // An instant selector: the newest point of each series. `_` in a name also matches `.`.
  { query: 'http_requests{route="/"}', series: [{ labels: ROOT, points: [[30, 20], [60, 25]] }] },
  { query: '{__name__="http.requests", route="/pay"}', series: [{ labels: PAY, points: [[30, 120], [60, 150]] }] },
  { query: '{"http.requests", route="/pay"}', series: [{ labels: PAY, points: [[30, 120], [60, 150]] }] },
  // A label matcher with a regular expression matches the whole value.
  { query: 'http_requests{route=~"/p.*"}', series: [{ labels: PAY, points: [[30, 120], [60, 150]] }] },
  { query: 'http_requests{route!~"/p.*", service="api"}', series: [{ labels: ROOT, points: [[30, 20], [60, 25]] }] },
  { query: 'http_requests{http_method!="GET"}', series: [{ labels: { __name__: "http.requests", route: "/voice", service: "hidden-voice" }, points: [[30, 2], [60, 5]] }] },
  {
    query: '{__name__=~"queue.*"}',
    series: [
      { labels: QUEUE_API, points: [[30, 7], [60, 5]] },
      { labels: QUEUE_BILLING, points: [[30, 9], [60, 9]] },
    ],
  },
  // rate: 20 in 20 s, extrapolated to the zero of the counter at the start, then over the range of 30 s
  {
    query: 'rate(http_requests{service="api"}[30s])',
    series: [
      { labels: ROOT_RATE, points: [[30, 20 / 30], [60, 25 / 30]] },
      { labels: PAY_RATE, points: [[30, 1], [60, 1]] },
    ],
  },
  // increase with the reset at 40 s: 20 + 25 - 20 = 25 in 30 s, extrapolated by 10 s to the start of the range
  { query: 'increase(http_requests{route="/"}[40s])', series: [{ labels: ROOT_RATE, points: [[30, 20], [60, (25 * 40) / 30]] }] },
  // irate: the last two points. At 40 s, the drop from 20 to 5 is a reset.
  {
    query: 'irate(http_requests{route="/"}[15s])',
    window: { sinceMs: T0 + 40 * S, stepMs: 10 * S },
    series: [{ labels: ROOT_RATE, points: [[40, 0.5], [50, 1], [60, 1]] }],
  },
  {
    query: "sum by (service) (rate(http_requests[30s]))",
    series: [
      { labels: { service: "api" }, points: [[30, 20 / 30 + 1], [60, 25 / 30 + 1]] },
      { labels: { service: "hidden-voice" }, points: [[30, 2 / 30], [60, 3 / 30]] },
    ],
  },
  {
    query: 'sum(rate(http_requests{service="api"}[30s])) by (route)',
    series: [
      { labels: { route: "/" }, points: [[30, 20 / 30], [60, 25 / 30]] },
      { labels: { route: "/pay" }, points: [[30, 1], [60, 1]] },
    ],
  },
  { query: 'sum without (route, http_method) (rate(http_requests{service="api"}[30s]))', series: [{ labels: { service: "api" }, points: [[30, 20 / 30 + 1], [60, 25 / 30 + 1]] }] },
  // Aggregations of a gauge. The lookback of 5 minutes keeps the point of billing at 20 s.
  { query: "max(queue_depth)", series: [{ labels: {}, points: [[30, 9], [60, 9]] }] },
  {
    query: "min by (service) (queue_depth)",
    series: [
      { labels: { service: "api" }, points: [[30, 7], [60, 5]] },
      { labels: { service: "billing" }, points: [[30, 9], [60, 9]] },
    ],
  },
  { query: "avg(queue_depth)", series: [{ labels: {}, points: [[30, 8], [60, 7]] }] },
  { query: "count(queue_depth)", series: [{ labels: {}, points: [[30, 2], [60, 2]] }] },
  { query: "sum without (service) (queue_depth)", series: [{ labels: {}, points: [[30, 16], [60, 14]] }] },
  // offset moves the read back in time. At 30 s - 20 s, billing has no point yet.
  {
    query: "queue_depth offset 20s",
    series: [
      { labels: QUEUE_API, points: [[30, 3], [60, 7]] },
      { labels: QUEUE_BILLING, points: [[60, 9]] },
    ],
  },
  { query: 'rate(http_requests{route="/pay"}[30s] offset 30s)', series: [{ labels: PAY_RATE, points: [[60, 1]] }] },
  // Operations with scalars. Arithmetic drops the metric name. A comparison without bool keeps the points that it holds for.
  {
    query: "queue_depth * 2 + 1",
    series: [
      { labels: { service: "api" }, points: [[30, 15], [60, 11]] },
      { labels: { service: "billing" }, points: [[30, 19], [60, 19]] },
    ],
  },
  {
    query: "queue_depth > 6",
    series: [
      { labels: QUEUE_API, points: [[30, 7]] },
      { labels: QUEUE_BILLING, points: [[30, 9], [60, 9]] },
    ],
  },
  {
    query: "queue_depth > bool 6",
    series: [
      { labels: { service: "api" }, points: [[30, 1], [60, 0]] },
      { labels: { service: "billing" }, points: [[30, 1], [60, 1]] },
    ],
  },
  { query: "18 / queue_depth{service='billing'} % 4", series: [{ labels: { service: "billing" }, points: [[30, 2], [60, 2]] }] },
  { query: '-queue_depth{service="billing"}', series: [{ labels: { service: "billing" }, points: [[30, -9], [60, -9]] }] },
  { query: "2 ^ 3 - -1", series: [{ labels: {}, points: [[30, 9], [60, 9]] }] },
  { query: "(1 < bool 2) * 0x10", series: [{ labels: {}, points: [[30, 16], [60, 16]] }] },
  // A histogram gives the series _count, _sum and _bucket. A bucket has the cumulative count up to its bound.
  { query: "latency_count", series: [{ labels: { __name__: "latency_count", service: "api" }, points: [[30, 4], [60, 10]] }] },
  { query: "latency_sum", series: [{ labels: { __name__: "latency_sum", service: "api" }, points: [[30, 2], [60, 5]] }] },
  {
    query: "latency_bucket",
    series: [
      { labels: { ...BUCKET, le: "+Inf" }, points: [[30, 4], [60, 10]] },
      { labels: { ...BUCKET, le: "0.1" }, points: [[30, 1], [60, 4]] },
      { labels: { ...BUCKET, le: "1" }, points: [[30, 3], [60, 8]] },
    ],
  },
  { query: 'latency_bucket{le="1"}', series: [{ labels: { ...BUCKET, le: "1" }, points: [[30, 3], [60, 8]] }] },
  // histogram_quantile: a linear value in the bucket of the rank, the bound below the +Inf bucket, or a part of the first bucket
  { query: "histogram_quantile(0.5, latency_bucket)", series: [{ labels: { service: "api" }, points: [[30, 0.1 + 0.9 * (1 / 2)], [60, 0.1 + 0.9 * (1 / 4)]] }] },
  { query: "histogram_quantile(0.9, latency_bucket)", series: [{ labels: { service: "api" }, points: [[30, 1], [60, 1]] }] },
  { query: "histogram_quantile(0.1, latency_bucket)", series: [{ labels: { service: "api" }, points: [[30, 0.04], [60, 0.1 * (1 / 4)]] }] },
  // The rate of each bucket in (0 s, 60 s]: two points, extrapolated to the zero of each bucket and by 10 s to the end
  {
    query: "histogram_quantile(0.5, sum by (le) (rate(latency_bucket[1m])))",
    series: [{ labels: {}, points: [[60, 0.1 + (0.9 * 3) / 14]] }],
  },
  // A value with SQL in it is a parameter: it does not change the statement.
  { query: "queue_depth{service=\"x' OR 1=1 --\"}", series: [] },
];

const rounded = (value: number): number => Math.round(value * 1e9) / 1e9;

describe("PromQL queries", () => {
  for (const row of CASES) {
    it(`runs ${row.query}`, () => {
      const store = seeded();
      try {
        const answer = promql(store.db, { ...WINDOW, ...row.window, query: row.query }, NOW);
        expect([answer.kind, answer.stepMs, answer.truncated]).toEqual(["series", row.window?.stepMs ?? WINDOW.stepMs, false]);
        const got = answer.series.map((s) => ({ labels: s.labels, points: s.points.map((p) => [(p.timeMs - T0) / S, rounded(p.value)]) }));
        expect(got).toEqual(row.series.map((s) => ({ labels: s.labels, points: s.points.map(([at, value]) => [at, rounded(value)]) })));
      } finally {
        store.close();
      }
    });
  }

  it("binds each value of the query as a parameter", () => {
    const plan = compilePromql("queue_depth{service=\"x' OR 1=1 --\", route=~\"a.*\"}");
    const sql = promqlSql(plan, { ...WINDOW, query: "" }, NOW, WINDOW.stepMs);
    expect(sql.sql).not.toContain("OR 1=1");
    expect(sql.sql).not.toContain("a.*");
    expect(sql.params).toContain("x' OR 1=1 --");
  });

  it("gives one point of each series at the time of an instant query", () => {
    const store = seeded();
    try {
      const answer = promql(store.db, { ...WINDOW, timeMs: T0 + 40 * S, query: "queue_depth" }, NOW);
      expect(answer).toEqual({
        kind: "series",
        stepMs: 0,
        truncated: false,
        series: [
          { labels: QUEUE_API, points: [{ timeMs: T0 + 40 * S, value: 7 }] },
          { labels: QUEUE_BILLING, points: [{ timeMs: T0 + 40 * S, value: 9 }] },
        ],
      });
    } finally {
      store.close();
    }
  });

  it("keeps the first `limit` series, and gives a default step of about 100 points", () => {
    const store = seeded();
    try {
      const answer = promql(store.db, { sinceMs: T0, limit: 1, query: "queue_depth" }, T0 + 200_000);
      expect([answer.series.map((s) => s.labels), answer.truncated, answer.stepMs]).toEqual([[QUEUE_API], true, 2000]);
    } finally {
      store.close();
    }
  });

  it("refuses a bad window", () => {
    expect(promqlWindowProblems({ ...WINDOW, query: "x", stepMs: 1 }, NOW)).toEqual(["step must give at most 1000 points in the window"]);
    expect(promqlWindowProblems({ ...WINDOW, query: " ", stepMs: 0, timeMs: -1 }, NOW)).toEqual([
      "query must be a PromQL query of 1 to 4096 characters",
      "time must be a time in milliseconds from 0",
    ]);
    expect(promqlWindowProblems({ ...WINDOW, query: "x", stepMs: 0 }, NOW)).toEqual(["step must be a whole number of milliseconds from 1"]);
  });
});

describe("the guest cut", () => {
  // The route has no guest cut: a consumer of the sink cuts the series of hidden services, for example hidden-voice.
  it("gives the series of each service in the raw answer", () => {
    const store = seeded();
    try {
      const answer = promql(store.db, { ...WINDOW, query: "count by (service) (http_requests)" }, NOW);
      expect(answer.series.map((s) => s.labels["service"])).toEqual(["api", "hidden-voice"]);
    } finally {
      store.close();
    }
  });

  it("gives no series of another service to a matcher or a window of one service", () => {
    const store = seeded();
    try {
      const matched = promql(store.db, { ...WINDOW, query: 'rate(http_requests{service="api"}[30s])' }, NOW);
      const windowed = promql(store.db, { ...WINDOW, service: "api", query: "sum by (service) (http_requests)" }, NOW);
      expect(matched.series.map((s) => s.labels["service"])).toEqual(["api", "api"]);
      expect(windowed.series.map((s) => s.labels)).toEqual([{ service: "api" }]);
    } finally {
      store.close();
    }
  });
});

/** A row of the table of refusals: the query, the position of the problem, and a part of the problem text */
const REFUSALS: readonly (readonly [string, number, RegExp])[] = [
  ["sum(x", 5, /not valid PromQL/],
  ["", 0, /not valid PromQL/],
  ["x / y", 2, /"\/" between two vectors/],
  ["x > on(a) y", 4, /"on"/],
  ["x and y", 2, /"and"/],
  ["x atan2 1", 2, /"atan2"/],
  ["topk(2, x)", 0, /"topk"/],
  ["quantile(0.5, x)", 0, /"quantile"/],
  ["delta(x[5m])", 0, /"delta"/],
  ["label_replace(x, 'a', 'b', 'c', 'd')", 0, /"label_replace"/],
  ["x[5m]", 0, /range selector must be the argument/],
  ["x[5m] offset 1m", 0, /range selector must be the argument/],
  ["rate(x)", 5, /argument must be a range selector/],
  ["rate(x[5m]) offset 1m", 0, /"rate"/],
  ["x @ 100", 2, /"@"/],
  ["x[5m:1m]", 0, /subquery/],
  ["rate(x[0s])", 7, /range must be a duration/],
  ["rate(x[31d])", 7, /range must be a duration/],
  ["x offset 31d", 9, /offset must be a duration/],
  ['x{a=~"(b"}', 5, /regular expression is not valid/],
  ['{a=""}', 0, /must have a metric name/],
  ['{a=~".*"}', 0, /must have a metric name/],
  ["histogram_quantile(1.5, x)", 19, /quantile must be a number from 0 to 1/],
  ["histogram_quantile(x, x)", 19, /quantile must be a number/],
  ['"text"', 0, /"text"/],
  ["1 > 2", 2, /needs bool/],
  ["x + bool 1", 2, /bool is only for a comparison/],
  ['x{a="\\q"}', 5, /escape/],
];

describe("PromQL refusals", () => {
  for (const [query, position, message] of REFUSALS) {
    it(`refuses ${query} at position ${position}`, () => {
      let error: unknown;
      try {
        compilePromql(query);
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toBeInstanceOf(PromqlError);
      expect([(error as PromqlError).position, (error as PromqlError).message]).toEqual([position, expect.stringMatching(message)]);
    });
  }

  it("reads the escapes of Go in a string", () => {
    const store = seeded();
    try {
      const answer = promql(store.db, { ...WINDOW, query: 'queue_depth{service="\\x62illing"}' }, NOW);
      expect(answer.series.map((s) => s.labels["service"])).toEqual(["billing"]);
    } finally {
      store.close();
    }
  });
});
