/**
 * The sample metrics of the demo and the tests, with the sample routes `names`, `points` and `promql`. Three services send four
 * metrics of the Node.js runtime: a point each 30 seconds of the last hour. A fixed rule makes the values, with no
 * random numbers. The route `promql` answers only a small part of PromQL. A sink answers a larger part.
 */
import type { SeriesPoint, SeriesRow, SinkParams } from "./model.ts";
import { nameMatches, SAMPLE_SERVICES, sampleWindow, scannerOf, seriesAnswer, type SampleProblem } from "./sample-parts.ts";

/** One sample series: the points of one metric of one service with one set of attributes, the oldest first */
export interface SampleSeries {
  /** The name of the metric as OpenTelemetry writes it, with dots */
  readonly name: string;
  /** The unit of the metric in the form of UCUM, as the semantic conventions of OpenTelemetry give it */
  readonly unit: string;
  readonly service: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly points: readonly SeriesPoint[];
}

/** The time between two sample points */
const POINT_MS = 30_000;

/** The count of the points of a sample series: one hour, with its two ends */
const POINTS = 121;

const MEBIBYTE = 1_048_576;

/** A wave of whole numbers from 0 to half of `period` */
const wave = (i: number, period: number): number => Math.abs((i % period) - period / 2);

/** The part of each 30 seconds that the event loop of service `s` is active at point `i`, in percent */
const activePercent = (s: number, i: number): number => 20 + s * 15 + wave(i + s * 7, 24) + ((i * 5) % 4);

/**
 * This function gives the sample series of the hour before `nowMs`. The metrics are the largest delay of the event
 * loop, its utilization, its time in each state as a counter, and the heap in use in each space.
 */
export const sampleSeries = (nowMs: number): SampleSeries[] => {
  const points = (value: (i: number) => number): SeriesPoint[] =>
    Array.from({ length: POINTS }, (_, i) => ({ timeMs: nowMs - (POINTS - 1 - i) * POINT_MS, value: value(i) }));
  /** A counter in seconds: the sum of the steps up to each point, after the time of a process that started before the hour */
  const counter = (startMs: number, stepMs: (i: number) => number): SeriesPoint[] => {
    const totals: number[] = [];
    for (let i = 0, timeMs = startMs; i < POINTS; i += 1) {
      timeMs += stepMs(i);
      totals.push(timeMs / 1000);
    }
    return points((i) => totals[i] ?? 0);
  };
  return SAMPLE_SERVICES.flatMap((service, s): SampleSeries[] => [
    { name: "nodejs.eventloop.delay.max", unit: "s", service, attributes: {}, points: points((i) => (4 + s * 3 + wave(i + s * 5, 30) + (i % 37 === 20 + s ? 60 : 0)) / 1000) },
    { name: "nodejs.eventloop.utilization", unit: "1", service, attributes: {}, points: points((i) => activePercent(s, i) / 100) },
    {
      name: "nodejs.eventloop.time",
      unit: "s",
      service,
      attributes: { "nodejs.eventloop.state": "active" },
      points: counter((s + 1) * 900_000, (i) => (POINT_MS / 100) * activePercent(s, i)),
    },
    {
      name: "nodejs.eventloop.time",
      unit: "s",
      service,
      attributes: { "nodejs.eventloop.state": "idle" },
      points: counter((s + 1) * 2_700_000, (i) => (POINT_MS / 100) * (100 - activePercent(s, i))),
    },
    { name: "v8js.memory.heap.used", unit: "By", service, attributes: { "v8js.heap.space.name": "new_space" }, points: points((i) => (4 + ((i * 3 + s) % 8)) * (MEBIBYTE / 2)) },
    // The old space grows, then a collection frees it.
    { name: "v8js.memory.heap.used", unit: "By", service, attributes: { "v8js.heap.space.name": "old_space" }, points: points((i) => (48 + s * 16) * MEBIBYTE + ((i + s * 11) % 45) * (MEBIBYTE / 4)) },
  ]);
};

/** The order of two texts by their characters, as the sink sorts names and labels */
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The route `names` of the sample, for the signal `metrics`: each metric name with the count of its points in the
 * window, the time of its newest point, its services and its unit. It has the filters `since`, `until`, `service` and `limit`
 * of the sink. Each other signal answers an empty array.
 */
export const sampleMetricNames = (nowMs: number, all: readonly SampleSeries[], params: SinkParams): unknown => {
  if (params["of"] !== "metrics") return [];
  const { since, until, limit, service } = sampleWindow(nowMs, params);
  const rows = new Map<string, { count: number; lastMs: number; readonly services: Set<string>; readonly unit: string }>();
  for (const series of all) {
    if (service !== undefined && series.service !== service) continue;
    const inWindow = series.points.filter((p) => p.timeMs >= since && p.timeMs < until);
    if (inWindow.length === 0) continue;
    const row = rows.get(series.name) ?? { count: 0, lastMs: 0, services: new Set<string>(), unit: series.unit };
    rows.set(series.name, row);
    row.count += inWindow.length;
    row.lastMs = Math.max(row.lastMs, ...inWindow.map((p) => p.timeMs));
    row.services.add(series.service);
  }
  return [...rows]
    .sort(([a], [b]) => byText(a, b))
    .slice(0, limit)
    .map(([name, row]) => ({ name, count: row.count, lastMs: row.lastMs, services: [...row.services].sort(byText), unit: row.unit }));
};

/** One point of the route `points` of the sample, with no resource and no scope: `sampleQuery` adds them */
export interface SamplePoint {
  readonly timeMs: number;
  readonly service: string;
  readonly metric: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly value: number;
  readonly histogram: null;
}

/**
 * The route `points` of the sample: the points whose metric name matches `name`, the newest first. It has the filters
 * `since`, `until`, `service` and `limit` of the sink.
 */
export const samplePoints = (nowMs: number, all: readonly SampleSeries[], params: SinkParams): readonly SamplePoint[] => {
  const { since, until, limit, service } = sampleWindow(nowMs, params);
  return all
    .filter((series) => nameMatches(series.name, String(params["name"] ?? "")) && (service === undefined || series.service === service))
    .flatMap((series) =>
      series.points
        .filter((p) => p.timeMs >= since && p.timeMs < until)
        .map((p) => ({ timeMs: p.timeMs, service: series.service, metric: series.name, attributes: series.attributes, value: p.value, histogram: null })),
    )
    .sort((a, b) => b.timeMs - a.timeMs)
    .slice(0, limit);
};

/** The part of PromQL that the sample answers. A sink answers a larger part. */
const PROMQL_SUBSET = "The demo has no sink. Its sample answers only a metric with label matchers, rate, and sum, avg, min, max or count with by (labels)";

/** The time before a step in which the newest point of a series is its value, as in the sink and in Prometheus */
const LOOKBACK_MS = 300_000;

const total = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);

/** The aggregations of the sample: each gives one value from the values of a group at one step */
const AGGREGATIONS: ReadonlyMap<string, (values: readonly number[]) => number> = new Map([
  ["sum", total],
  ["avg", (values: readonly number[]): number => total(values) / values.length],
  ["min", (values: readonly number[]): number => Math.min(...values)],
  ["max", (values: readonly number[]): number => Math.max(...values)],
  ["count", (values: readonly number[]): number => values.length],
]);

/** The parts of a query that the sample runs */
interface PromqlPlan {
  /** The metric name of the selector */
  readonly name: string;
  /** The tests of the labels of a series, from the matchers of the selector */
  readonly matchers: readonly { readonly label: string; readonly test: (value: string) => boolean }[];
  /** The range of `rate`, or null for the newest value at each step */
  readonly rateMs: number | null;
  /** The aggregation and its `by` labels in the order of their names, or null */
  readonly aggregation: { readonly op: (values: readonly number[]) => number; readonly by: readonly string[] } | null;
}

/** A name of PromQL: a metric, a label or a function */
const WORD = /[A-Za-z_:][A-Za-z0-9_:]*/;

const FIRST = "a metric name, rate, sum, avg, min, max or count";

/**
 * This function reads a query of the sample subset of PromQL. It throws a `SampleProblem` at the first part that the
 * sample does not answer. It is not the grammar of PromQL: a sink reads each query with the grammar of Grafana.
 */
const promqlPlan = (query: string): PromqlPlan => {
  const { at, take, need, quoted, matcher, range, refusal } = scannerOf(query, PROMQL_SUBSET);
  const word = (): { readonly text: string; readonly from: number } | undefined => {
    const from = at();
    const text = take(WORD)?.[0];
    return text === undefined ? undefined : { text, from };
  };
  let first = word();
  let aggregation: PromqlPlan["aggregation"] = null;
  const op = first === undefined ? undefined : AGGREGATIONS.get(first.text);
  if (op !== undefined) {
    const by: string[] = [];
    if (take(/by\b/) !== undefined) {
      need(/\(/, "(");
      for (let label = take(WORD); label !== undefined; label = take(/,/) === undefined ? undefined : need(WORD, "a label")) by.push(label[0]);
      need(/\)/, ")");
    }
    need(/\(/, "( or by (labels)");
    aggregation = { op, by: [...new Set(by)].sort(byText) };
    first = word();
  }
  const rate = first?.text === "rate";
  if (rate) {
    need(/\(/, "(");
    first = word();
  } else if (first !== undefined && take(/\(/) !== undefined) {
    // A function that the sample does not have: the refusal is at its name.
    throw refusal(FIRST, first.from);
  }
  const selectorAt = first?.from ?? at();
  let name = first?.text;
  const matchers: { label: string; test: (value: string) => boolean }[] = [];
  if (take(/\{/) !== undefined) {
    for (let more = take(/\}/) === undefined; more; ) {
      const label = take(WORD)?.[0];
      if (label !== undefined) matchers.push({ label, test: matcher() });
      else if (name === undefined && query[at()] === '"') name = quoted();
      else throw refusal("a label, or one metric name in quotes", at());
      more = take(/,/) !== undefined;
      if (!more) need(/\}/, ", or }");
    }
  }
  if (name === undefined) throw refusal(aggregation === null && !rate ? FIRST : "a metric name", selectorAt);
  const rateMs = rate ? range() : null;
  if (rate) need(/\)/, ")");
  if (aggregation !== null) need(/\)/, ")");
  if (at() < query.length) throw refusal("the end of the query", at());
  return { name, matchers, rateMs, aggregation };
};

/** This function tells if a metric name of a query reads a metric. As in the sink, each `_` of the query also reads a dot. */
const nameReads = (queryName: string, metric: string): boolean => {
  if (queryName.length !== metric.length) return false;
  for (let i = 0; i < metric.length; i += 1) {
    if (queryName[i] !== metric[i] && !(queryName[i] === "_" && metric[i] === ".")) return false;
  }
  return true;
};

type Labels = Readonly<Record<string, string>>;

/** The labels of a sample series as the sink gives them: the attributes, `service` and `__name__` */
const labelsOf = (series: SampleSeries): Labels => ({
  // As in the sink, each other character of a name is `_`, and an empty value is no label.
  ...Object.fromEntries(Object.entries(series.attributes).flatMap(([key, value]) => (value === "" ? [] : [[key.replace(/[^A-Za-z0-9_]/g, "_"), value] as const]))),
  service: series.service,
  __name__: series.name,
});

/** The value of a label of a series. As in Prometheus, a series that does not have the label has the empty text. */
const labelOf = (labels: Labels, name: string): string => (Object.hasOwn(labels, name) ? (labels[name] ?? "") : "");

/** The points of a series in the range from `fromMs` to `toMs`, without the start and with the end */
const pointsIn = (points: readonly SeriesPoint[], fromMs: number, toMs: number): SeriesPoint[] => points.filter((p) => p.timeMs > fromMs && p.timeMs <= toMs);

/**
 * The rate of a counter in a range, each second: the increase from the first point to the last point, by the time
 * between them. A drop of the value is a reset of the counter. A sink also extrapolates to the ends of the range, as
 * Prometheus does. The sample does not. Less than two points give no value.
 */
const rateOf = (points: readonly SeriesPoint[]): number | undefined => {
  const first = points[0];
  const last = points.at(-1);
  if (first === undefined || last === undefined || last.timeMs <= first.timeMs) return undefined;
  const resets = total(points.map((p, i) => ((points[i + 1]?.value ?? p.value) < p.value ? p.value : 0)));
  return (last.value - first.value + resets) / ((last.timeMs - first.timeMs) / 1000);
};

/** The values of one series at the steps of a query. A step with no value has `undefined`. */
interface Vector {
  readonly labels: Labels;
  readonly values: readonly (number | undefined)[];
}

/** This function gives one vector for each group of an aggregation: the `by` labels that the series of the group have. */
const aggregate = (vectors: readonly Vector[], aggregation: NonNullable<PromqlPlan["aggregation"]>): Vector[] => {
  const groups = new Map<string, { readonly labels: Labels; readonly members: Vector[] }>();
  for (const vector of vectors) {
    const labels = Object.fromEntries(aggregation.by.map((name) => [name, labelOf(vector.labels, name)] as const).filter(([, value]) => value !== ""));
    const key = JSON.stringify(labels);
    const group = groups.get(key) ?? { labels, members: [] };
    groups.set(key, group);
    group.members.push(vector);
  }
  return [...groups.values()].map((group) => ({
    labels: group.labels,
    values: (group.members[0]?.values ?? []).map((_, i) => {
      const values = group.members.flatMap((member) => {
        const value = member.values[i];
        return value === undefined ? [] : [value];
      });
      return values.length === 0 ? undefined : aggregation.op(values);
    }),
  }));
};

/**
 * The route `promql` of the sample. It answers only a small part of PromQL from the sample metrics. The part is one
 * metric with label matchers, `rate` of it over a range, and `sum`, `avg`, `min`, `max` or `count` of the result, with
 * `by (labels)` or with no labels. It refuses each other query with a 400 answer, as a sink does. The text of the
 * refusal says that the demo has no sink.
 */
export const samplePromql = (nowMs: number, all: readonly SampleSeries[], params: SinkParams): unknown => {
  const query = String(params["query"] ?? "");
  if (query.trim() === "") throw { problems: ["query must be a PromQL query of 1 to 4096 characters"] } satisfies SampleProblem;
  const plan = promqlPlan(query);
  const window = sampleWindow(nowMs, params);
  const { rateMs } = plan;
  const vectors: Vector[] = all
    .filter((series) => (window.service === undefined || series.service === window.service) && nameReads(plan.name, series.name))
    .map((series) => ({ labels: labelsOf(series), points: series.points }))
    .filter((series) => plan.matchers.every((m) => m.test(labelOf(series.labels, m.label))))
    .map((series) => {
      // As in the sink, the result of `rate` does not have the metric name.
      const { __name__: _name, ...rest } = series.labels;
      return {
        labels: rateMs === null ? series.labels : rest,
        values: window.times.map((t) => (rateMs === null ? pointsIn(series.points, t - LOOKBACK_MS, t).at(-1)?.value : rateOf(pointsIn(series.points, t - rateMs, t)))),
      };
    });
  const series: SeriesRow[] = (plan.aggregation === null ? vectors : aggregate(vectors, plan.aggregation))
    .map((vector) => ({
      labels: Object.fromEntries(
        Object.keys(vector.labels)
          .sort(byText)
          .map((name) => [name, labelOf(vector.labels, name)] as const),
      ),
      points: window.times.flatMap((timeMs, i) => {
        const value = vector.values[i];
        return value === undefined ? [] : [{ timeMs, value }];
      }),
    }))
    .filter((one) => one.points.length > 0)
    .sort((a, b) => byText(JSON.stringify(a.labels), JSON.stringify(b.labels)));
  return seriesAnswer(window, series);
};

/** The time between two sample exemplars of one series: one exemplar each 8 points */
const EXEMPLAR_EACH = 8;

/**
 * The route `exemplars` of the sample. It reads the query as the route `promql` of the sample does, and refuses the
 * same queries. Each series of the query has an exemplar each 4 minutes, with the value of its point. The exemplar is 5
 * seconds before the point, and 6 seconds more for each next service, so two services do not name one request. `traceAt` gives the trace and the span of a sample request at a time, so a click on a mark opens a sample
 * trace.
 */
export const sampleExemplars = (
  nowMs: number,
  all: readonly SampleSeries[],
  params: SinkParams,
  traceAt: (timeMs: number) => { readonly traceId: string; readonly spanId: string },
): unknown => {
  const query = String(params["query"] ?? "");
  if (query.trim() === "") throw { problems: ["query must be a PromQL query of 1 to 4096 characters"] } satisfies SampleProblem;
  const plan = promqlPlan(query);
  const window = sampleWindow(nowMs, params);
  const series = all
    .filter((one) => (window.service === undefined || one.service === window.service) && nameReads(plan.name, one.name))
    .map((one) => ({ labels: labelsOf(one), points: one.points }))
    .filter((one) => plan.matchers.every((m) => m.test(labelOf(one.labels, m.label))))
    .map((one) => ({
      labels: Object.fromEntries(Object.keys(one.labels).sort(byText).map((name) => [name, labelOf(one.labels, name)] as const)),
      exemplars: one.points
        .filter((_, i) => i % EXEMPLAR_EACH === EXEMPLAR_EACH - 1)
        .map((p) => p.timeMs - 5_000 - 6_000 * Math.max(0, (SAMPLE_SERVICES as readonly string[]).indexOf(labelOf(one.labels, "service"))))
        .map((timeMs, k) => ({ timeMs, value: one.points[k * EXEMPLAR_EACH + EXEMPLAR_EACH - 1]?.value ?? 0, ...traceAt(timeMs), attributes: {} }))
        .filter((e) => e.timeMs >= window.since && e.timeMs <= window.until),
    }))
    .filter((one) => one.exemplars.length > 0)
    .sort((a, b) => byText(JSON.stringify(a.labels), JSON.stringify(b.labels)));
  return { kind: "exemplars", series: series.slice(0, window.limit), truncated: series.length > window.limit };
};
