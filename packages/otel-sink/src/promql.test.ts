import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import fc from "fast-check";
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
  // A negative offset moves the read forward in time.
  {
    query: "queue_depth offset -20s",
    series: [
      { labels: QUEUE_API, points: [[30, 5], [60, 5]] },
      { labels: QUEUE_BILLING, points: [[30, 9], [60, 9]] },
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
  // Operations between two vectors. With no modifier, two series make a pair when each label except the name is equal.
  { query: 'queue_depth + latency_count', series: [{ labels: { service: "api" }, points: [[30, 11], [60, 15]] }] },
  { query: "latency_sum / latency_count", series: [{ labels: { service: "api" }, points: [[30, 0.5], [60, 0.5]] }] },
  // on: the result has the labels of the list only. A step with a point on one side only gives no point.
  {
    query: 'http_requests{route="/"} - on (service) queue_depth offset 20s',
    series: [{ labels: { service: "api" }, points: [[30, 17], [60, 18]] }],
  },
  // An offset is for the selector before it, not for the operation.
  { query: "queue_depth - queue_depth offset 20s", series: [{ labels: { service: "api" }, points: [[30, 4], [60, -2]] }, { labels: { service: "billing" }, points: [[60, 0]] }] },
  { query: "1 - -queue_depth{service='api'} offset 20s", series: [{ labels: { service: "api" }, points: [[30, 4], [60, 8]] }] },
  { query: "sum(queue_depth) / on () sum(latency_count)", series: [{ labels: {}, points: [[30, 4], [60, 1.4]] }] },
  // ignoring: the result has the other labels.
  { query: 'http_requests{route="/pay"} / ignoring (route, http_method) queue_depth', series: [{ labels: { service: "api" }, points: [[30, 120 / 7], [60, 30]] }] },
  // group_left: many series of the left side for one series of the right side. The list adds labels of the right side.
  {
    query: 'http_requests{service="api"} * on (service) group_left queue_depth',
    series: [
      { labels: ROOT_RATE, points: [[30, 140], [60, 125]] },
      { labels: PAY_RATE, points: [[30, 840], [60, 750]] },
    ],
  },
  {
    query: 'queue_depth{service="api"} - on (service) group_right (le) http_requests{route="/pay"}',
    series: [{ labels: PAY_RATE, points: [[30, -113], [60, -145]] }],
  },
  {
    query: 'queue_depth * on (service) group_left (le, http_method) latency_bucket{le="1"}',
    series: [{ labels: { le: "1", service: "api" }, points: [[30, 21], [60, 40]] }],
  },
  // A comparison gives the value of the left side, and it keeps the name. With bool, it gives 1 or 0 with no name.
  { query: "queue_depth > latency_count", series: [{ labels: QUEUE_API, points: [[30, 7]] }] },
  { query: "queue_depth > bool latency_count", series: [{ labels: { service: "api" }, points: [[30, 1], [60, 0]] }] },
  { query: "latency_count < on (service) group_right queue_depth", series: [{ labels: QUEUE_API, points: [[30, 4]] }] },
  { query: "queue_depth > on (service) latency_count", series: [{ labels: { service: "api" }, points: [[30, 7]] }] },
  // Set operators: many to many, and the left side keeps its labels and its values.
  { query: "queue_depth and latency_count", series: [{ labels: QUEUE_API, points: [[30, 7], [60, 5]] }] },
  { query: "queue_depth unless latency_count", series: [{ labels: QUEUE_BILLING, points: [[30, 9], [60, 9]] }] },
  { query: "queue_depth and on () (latency_count > 5)", series: [{ labels: QUEUE_API, points: [[60, 5]] }, { labels: QUEUE_BILLING, points: [[60, 9]] }] },
  {
    query: "(queue_depth > 8) or latency_count",
    series: [
      { labels: { __name__: "latency_count", service: "api" }, points: [[30, 4], [60, 10]] },
      { labels: QUEUE_BILLING, points: [[30, 9], [60, 9]] },
    ],
  },
  { query: "sum(missing) or vector(0)", series: [{ labels: {}, points: [[30, 0], [60, 0]] }] },
  // The rest of an error budget of 50 %: 1 - 20 / (30 * 0.5) = -1/3 at 30 s, and 1 - 25 / (30 * 0.5) = -2/3 at 60 s
  {
    query: '1 - sum(increase(http_requests{route="/"}[30s])) / (sum(increase(http_requests{route="/pay"}[30s])) * 0.5)',
    series: [{ labels: {}, points: [[30, -1 / 3], [60, -2 / 3]] }],
  },
  // A division of 0 by 0 is no number, and a vector with no series gives no pair.
  { query: "(queue_depth - queue_depth) / (queue_depth - queue_depth)", series: [] },
  { query: "queue_depth / missing", series: [] },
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
  ["x + on(a) 1", 4, /"on" needs a vector on each side/],
  ["x + y offset 5m * z", 4, /put the selector and its offset in parentheses/],
  ["x + sum(y) offset 5m", 4, /"sum"/],
  ["x and 1", 2, /"and" needs a vector on each side/],
  ["x and on(a) group_left y", 6, /"and" takes no group_left/],
  ["x and bool y", 2, /bool is only for a comparison/],
  ["x * on(a) group_left(a) y", 21, /the label "a" cannot be in the list of on/],
  ["vector(x)", 6, /vector needs one argument/],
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
  // The grammar knows arithmetic of durations, the sink does not.
  ["rate(x[5m+1m])", 7, /range must be a duration/],
  ["rate(x[-5m])", 7, /range must be a duration/],
  ["x offset 31d", 9, /offset must be a duration/],
  ["x offset (5m)", 9, /offset must be a duration/],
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

  // The labels of the store decide if a match is one to one, thus the error comes when the query runs.
  for (const [query, position, message] of [
    ['queue_depth / on (service) http_requests{service="api"}', 12, /the right side has more than one series for \{"service":"api"\}/],
    ['http_requests{service="api"} / on (service) queue_depth', 29, /the left side has more than one series, and the query has no group_left, for \{"service":"api"\}/],
    ['http_requests * on (service) group_right queue_depth', 14, /the left side has more than one series for/],
    ['http_requests{service="api"} * on (service) group_left (route) latency_count', 29, undefined],
    ['sum by (route, service) (http_requests{service="api"}) * on (service) group_left (route) latency_count', 55, /the labels of the group give more than one series for \{"service":"api"\}/],
  ] as const) {
    it(`refuses the match of ${query} when it runs`, () => {
      const store = seeded();
      try {
        const read = () => promql(store.db, { ...WINDOW, query }, NOW);
        // The two routes have the same method, so without the route the group has two equal series.
        let error: unknown;
        try {
          read();
        } catch (thrown) {
          error = thrown;
        }
        expect(error).toBeInstanceOf(PromqlError);
        expect([(error as PromqlError).position, (error as PromqlError).message]).toEqual([position, expect.stringMatching(message ?? /the labels of the group give more than one series/)]);
        // The connection still runs the next query.
        expect(promql(store.db, { ...WINDOW, query: "count(queue_depth)" }, NOW).series).toHaveLength(1);
      } finally {
        store.close();
      }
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

describe("the telemetry of a query", () => {
  it("makes one client span with the names of the database conventions, and an error record with the position for a refused query", async () => {
    const capture = captureTelemetry();
    const unregister = capture.register();
    const store = seeded();
    try {
      promql(store.db, { ...WINDOW, query: "sum by (service) (queue_depth)" }, NOW);
      expect(() => promql(store.db, { ...WINDOW, query: "sum(queue_depth) + topk(1, queue_depth)" }, NOW)).toThrow(PromqlError);
      const spans = (await capture.spans()).filter((span) => span.name === "promql points");
      expect(
        spans.map((span) => [
          span.kind,
          span.attributes["db.system.name"],
          span.attributes["db.operation.name"],
          span.attributes["db.collection.name"],
          span.attributes["db.query.summary"],
          span.attributes["otel_sink.promql.series"],
          span.attributes["otel_sink.promql.points"],
          span.attributes["otel_sink.promql.step_ms"],
          span.attributes["otel_sink.promql.truncated"],
          span.attributes["error.type"],
          span.attributes["otel_sink.promql.error_position"],
          span.status.code,
          span.events.map((event) => event.name),
        ]),
      ).toEqual([
        [SpanKind.CLIENT, "sqlite", "promql", "points", "promql points", 2, 4, 30_000, false, undefined, undefined, SpanStatusCode.UNSET, []],
        [SpanKind.CLIENT, "sqlite", "promql", "points", "promql points", undefined, undefined, undefined, undefined, "PromqlError", 19, SpanStatusCode.ERROR, ["exception"]],
      ]);
    } finally {
      store.close();
      unregister();
      await capture.shutdown();
    }
  });
});

// The model: a small evaluator of PromQL in TypeScript, over the same points. The property tests compare the sink with it.

/** A generated series of the gauge `g`: its service, its route and its points (time in seconds from T0, value) */
interface GaugeSeries {
  readonly service: string;
  readonly route: string;
  readonly points: readonly (readonly [number, number])[];
}

type Aggregation = "sum" | "avg" | "min" | "max" | "count";
type Grouping = { readonly by: boolean; readonly labels: readonly ("service" | "route")[] } | null;
type ScalarOp = { readonly op: "*" | "+" | "-" | ">" | "<="; readonly k: number } | null;

/** One generated query: an instant selector of `g`, an optional matcher and offset, an optional aggregation and an optional operation with a scalar */
interface ModelQuery {
  readonly service: string | null;
  readonly offsetS: 0 | 30;
  readonly aggregation: { readonly op: Aggregation; readonly grouping: Grouping } | null;
  readonly scalar: ScalarOp;
}

/** The steps of the window of the property tests, in seconds from T0 */
const MODEL_STEPS = [30, 60, 90, 120];
const MODEL_WINDOW = { sinceMs: T0 + 30 * S, untilMs: T0 + 120 * S, limit: 50, stepMs: 30 * S };

const queryTextOf = (q: ModelQuery): string => {
  let text = q.service === null ? "g" : `g{service="${q.service}"}`;
  if (q.offsetS > 0) text += ` offset ${q.offsetS}s`;
  if (q.aggregation !== null) {
    const { op, grouping } = q.aggregation;
    const modifier = grouping === null ? "" : ` ${grouping.by ? "by" : "without"} (${grouping.labels.join(", ")})`;
    text = `${op}${modifier} (${text})`;
  }
  if (q.scalar !== null) text = `${text} ${q.scalar.op} ${q.scalar.k}`;
  return text;
};

const sortedLabels = (labels: Record<string, string>): string => JSON.stringify(Object.fromEntries(Object.keys(labels).sort().map((k) => [k, labels[k]])));

/** The answer of the model: the series in the order of the text of their labels, each point as (seconds from T0, value) */
const modelAnswer = (data: readonly GaugeSeries[], q: ModelQuery): { labels: Record<string, string>; points: [number, number][] }[] => {
  const out = new Map<string, Map<number, number>>();
  const put = (labels: Record<string, string>, t: number, value: number): void => {
    const key = sortedLabels(labels);
    if (!out.has(key)) out.set(key, new Map());
    out.get(key)!.set(t, value);
  };
  for (const t of MODEL_STEPS) {
    // The instant selector: the newest point of each series in (t - offset - 5m, t - offset]
    const end = t - q.offsetS;
    const selected: { labels: Record<string, string>; value: number }[] = [];
    for (const series of data) {
      if (q.service !== null && series.service !== q.service) continue;
      const inLookback = series.points.filter(([at]) => at > end - PROMQL_LOOKBACK_S && at <= end);
      if (inLookback.length === 0) continue;
      const newest = inLookback.reduce((a, b) => (b[0] > a[0] ? b : a));
      selected.push({ labels: { __name__: "g", route: series.route, service: series.service }, value: newest[1] });
    }
    let vector = selected;
    if (q.aggregation !== null) {
      const { op, grouping } = q.aggregation;
      const groups = new Map<string, { labels: Record<string, string>; values: number[] }>();
      for (const { labels, value } of vector) {
        const { __name__: _name, ...rest } = labels;
        let key: Record<string, string> = {};
        if (grouping?.by === true) key = Object.fromEntries(grouping.labels.filter((l) => rest[l] !== undefined).map((l) => [l, rest[l]!]));
        else if (grouping?.by === false) key = Object.fromEntries(Object.entries(rest).filter(([l]) => !grouping.labels.includes(l as "service" | "route")));
        const text = sortedLabels(key);
        if (!groups.has(text)) groups.set(text, { labels: key, values: [] });
        groups.get(text)!.values.push(value);
      }
      vector = [...groups.values()].map(({ labels, values }) => {
        const sum = values.reduce((a, b) => a + b, 0);
        const value = op === "sum" ? sum : op === "avg" ? sum / values.length : op === "min" ? Math.min(...values) : op === "max" ? Math.max(...values) : values.length;
        return { labels, value };
      });
    }
    if (q.scalar !== null) {
      const { op, k } = q.scalar;
      if (op === ">" || op === "<=") vector = vector.filter(({ value }) => (op === ">" ? value > k : value <= k));
      else
        vector = vector.map(({ labels: { __name__: _name, ...rest }, value }) => ({ labels: rest, value: op === "*" ? value * k : op === "+" ? value + k : value - k }));
    }
    for (const { labels, value } of vector) put(labels, t, value);
  }
  return [...out.keys()].sort().map((key) => ({
    labels: JSON.parse(key) as Record<string, string>,
    points: [...out.get(key)!.entries()].sort((a, b) => a[0] - b[0]),
  }));
};

const PROMQL_LOOKBACK_S = 300;
const MODEL_SEEDS = seedsFrom(process.env["SEED"], [seedOf("promql-model"), seedOf("promql-model-2")]);

const gaugeData: fc.Arbitrary<GaugeSeries[]> = fc.uniqueArray(
  fc.record({
    service: fc.constantFrom("a", "b", "c"),
    route: fc.constantFrom("/", "/pay", "/x"),
    points: fc.uniqueArray(fc.tuple(fc.integer({ min: 1, max: 120 }), fc.integer({ min: -50, max: 50 })), { maxLength: 6, selector: ([at]) => at }),
  }),
  { maxLength: 6, selector: (s) => `${s.service} ${s.route}` },
);

const grouping: fc.Arbitrary<Grouping> = fc.oneof(
  fc.constant(null),
  fc.record({ by: fc.boolean(), labels: fc.subarray(["route", "service"] as ("service" | "route")[], { minLength: 1 }) }),
);

const modelQuery: fc.Arbitrary<ModelQuery> = fc.record({
  service: fc.constantFrom(null, "a", "b"),
  offsetS: fc.constantFrom(0 as const, 30 as const),
  aggregation: fc.oneof(fc.constant(null), fc.record({ op: fc.constantFrom<Aggregation>("sum", "avg", "min", "max", "count"), grouping })),
  scalar: fc.oneof(fc.constant(null), fc.record({ op: fc.constantFrom("*" as const, "+" as const, "-" as const, ">" as const, "<=" as const), k: fc.integer({ min: -3, max: 3 }) })),
});

const storeOf = (data: readonly GaugeSeries[], metric = "g"): Store => {
  const store = openStore(":memory:");
  store.insert({ points: data.flatMap((s) => s.points.map(([at, value]) => row(at, s.service, metric, { route: s.route }, value))) });
  return store;
};

describe("PromQL against a model", () => {
  it("gives the answer of the model for selectors, matchers, offsets, aggregations and operations with a scalar", () => {
    for (const seed of MODEL_SEEDS)
      fc.assert(
        fc.property(gaugeData, modelQuery, (data, q) => {
          const store = storeOf(data);
          try {
            const answer = promql(store.db, { ...MODEL_WINDOW, query: queryTextOf(q) }, NOW);
            const got = answer.series.map((s) => ({ labels: s.labels, points: s.points.map((p) => [(p.timeMs - T0) / S, rounded(p.value)]) }));
            const want = modelAnswer(data, q).map((s) => ({ labels: s.labels, points: s.points.map(([at, value]) => [at, rounded(value)]) }));
            expect(got).toEqual(want);
          } finally {
            store.close();
          }
        }),
        { seed, numRuns: 150 },
      );
  });

  it("gives increase(c[r]) = rate(c[r]) * r, and sum(c) = sum(sum by (route) (c))", () => {
    // A counter: values that do not go down, thus with no reset
    const counters = gaugeData.map((data) =>
      data.map((s) => {
        let total = 0;
        return { ...s, points: [...s.points].sort((a, b) => a[0] - b[0]).map(([at, step]): [number, number] => [at, (total += Math.abs(step))]) };
      }),
    );
    const run = (store: Store, query: string) =>
      promql(store.db, { ...MODEL_WINDOW, query }, NOW).series.map((s) => ({ labels: s.labels, points: s.points.map((p) => [p.timeMs, rounded(p.value)]) }));
    for (const seed of MODEL_SEEDS)
      fc.assert(
        fc.property(counters, fc.constantFrom(30, 60, 90), (data, rangeS) => {
          const store = storeOf(data, "c");
          try {
            expect(run(store, `increase(c[${rangeS}s])`)).toEqual(run(store, `rate(c[${rangeS}s]) * ${rangeS}`));
            expect(run(store, "sum(c)")).toEqual(run(store, "sum(sum by (route) (c))"));
          } finally {
            store.close();
          }
        }),
        { seed, numRuns: 100 },
      );
  });

  it("answers each text with series or a PromqlError with a position in the text", () => {
    const pieces = fc.constantFrom("g", "c", "{", "}", "(", ")", "[", "]", " ", ",", "service", "=", "!=", "=~", '"a"', "sum", "by", "without", "rate", "offset", "5m", "30s", "1", "*", "+", ">", "bool", "histogram_quantile", "topk", "@", ":");
    const store = storeOf([{ service: "a", route: "/", points: [[10, 1], [40, 3]] }]);
    try {
      for (const seed of MODEL_SEEDS)
        fc.assert(
          fc.property(fc.array(pieces, { maxLength: 12 }), (parts) => {
            const query = parts.join("");
            try {
              promql(store.db, { ...MODEL_WINDOW, query }, NOW);
            } catch (error) {
              expect(error).toBeInstanceOf(PromqlError);
              const { position } = error as PromqlError;
              expect(position >= 0 && position <= query.length).toBe(true);
            }
          }),
          { seed, numRuns: 400 },
        );
    } finally {
      store.close();
    }
  });
});
