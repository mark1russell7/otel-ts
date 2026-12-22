/**
 * The model of the metrics view: the metric names of the sink, the PromQL query of a metric, the parameters of the
 * route `promql` and the decoder of its answer. It has no React and no browser API, so the tests run it in Node.js.
 */
import { arrayOf, fieldOf, numberOf, readArray, readNumber, readText, recordOf, textOf } from "@mark1russell7/optional/read";
import {
  logqlParams,
  readResource,
  readScope,
  readSeries,
  seriesName,
  valueText,
  type QueryExample,
  type QueryFilter,
  type Resource,
  type Scope,
  type SeriesResult,
  type SinkParams,
  type TimeRange,
} from "./model.ts";

/** The most metric names that the picker asks for. The sink answers at most 1000 rows. */
export const METRIC_NAME_LIMIT = 1000;

/** The most series that the metrics view asks for. The chart has one line for each series. */
export const SERIES_LIMIT = 100;

/** One metric name of the sink, as the route `names` gives it */
export interface MetricName {
  readonly name: string;
  /** The count of the points with this name in the time range */
  readonly count: number;
  /** The time of the newest point, in milliseconds since the epoch */
  readonly lastMs: number;
  /** The services that sent the metric, in the order of their names */
  readonly services: readonly string[];
  /** The unit of the metric in the form of UCUM, for example `s` or `By`. A sink of 0.4.17 or earlier gives no unit. */
  readonly unit?: string;
}

/** This function gives the parameters of the route `names` for the metric names of a time range. */
export const metricNameParams = (range: TimeRange, service = ""): SinkParams => ({
  of: "metrics",
  since: Math.floor(range.fromMs),
  until: Math.ceil(range.toMs),
  limit: METRIC_NAME_LIMIT,
  ...(service === "" ? {} : { service }),
});

const readMetricName = (value: unknown): MetricName | undefined => {
  const name = textOf(value, "name");
  if (name === undefined) return undefined;
  const unit = textOf(value, "unit");
  return {
    name,
    count: numberOf(value, "count") ?? 0,
    lastMs: numberOf(value, "lastMs") ?? 0,
    services: arrayOf(value, "services", readText) ?? [],
    ...(unit === undefined || unit === "" ? {} : { unit }),
  };
};

/**
 * This function decodes the answer of the route `names`. The sink answers an array, and a procedure host answers an
 * object with the field `names`. It skips a row with no name. A row with no unit or an empty unit gives no unit.
 */
export const readMetricNames = (answer: unknown): readonly MetricName[] => readArray(answer, readMetricName) ?? arrayOf(answer, "names", readMetricName) ?? [];

/** This function gives the detail of a metric in the picker: the count of its points, its unit, then its services. */
export const metricDetail = (metric: MetricName): string =>
  [`points: ${metric.count}`, ...(metric.unit === undefined ? [] : [`unit: ${metric.unit}`]), ...(metric.services.length === 0 ? [] : [metric.services.join(", ")])].join(" · ");

/** A name that PromQL reads with no quotes */
const PLAIN_NAME = /^[A-Za-z_:][A-Za-z0-9_:]*$/;

/** The words of PromQL that are not a metric name with no quotes: the operators, the modifiers and the aggregations */
const RESERVED: ReadonlySet<string> = new Set(
  "and atan2 avg bool bottomk by count count_values end group group_left group_right ignoring inf limit_ratio limitk max min nan offset on or quantile start stddev stdvar sum topk unless without".split(" "),
);

/**
 * This function gives the PromQL selector of a metric of the sink. The name has `_` for each dot, because the sink
 * reads each `_` of a name as `_` or a dot. Thus `nodejs.eventloop.delay.max` gives `nodejs_eventloop_delay_max`. A
 * name that PromQL does not read with no quotes gives the quoted form, for example `{"queue-depth"}`. `suffix` is a
 * text after the name, for example `_count` for the count of a histogram.
 */
export const metricSelector = (name: string, suffix = ""): string => {
  const plain = `${name.replaceAll(".", "_")}${suffix}`;
  return PLAIN_NAME.test(plain) && !RESERVED.has(plain.toLowerCase()) ? plain : `{${JSON.stringify(`${name}${suffix}`)}}`;
};

/**
 * This function gives the query that the metrics view runs for a picked metric: the largest value of each service.
 * Each series of the sink has the label `service`.
 */
export const metricQuery = (name: string): string => `max by (service) (${metricSelector(name)})`;

/**
 * This function gives the queries of a metric that is a histogram. A histogram has no series under its plain name. It
 * has the series `<name>_count`, `<name>_sum` and `<name>_bucket`.
 */
export const histogramQueries = (name: string): readonly QueryExample[] => [
  { label: "Values each second, by service", query: `sum by (service) (rate(${metricSelector(name, "_count")}[5m]))` },
  { label: "95th percentile, by service", query: `histogram_quantile(0.95, sum by (le, service) (rate(${metricSelector(name, "_bucket")}[5m])))` },
];

/**
 * This function gives the metric whose query is `query`: the metric that the picker shows for a running query. A query
 * of another form gives `undefined`.
 */
export const metricOfQuery = (names: readonly MetricName[], query: string): string | undefined => {
  const text = query.trim();
  return names.find((metric) => metricQuery(metric.name) === text)?.name;
};

/**
 * This function gives the unit of the series of a query: the unit of the metric whose query is `query`. The query of a
 * picked metric keeps the unit of the metric. A query of another form gives `undefined`, because a function such as
 * `rate` changes the unit.
 */
export const unitOfQuery = (names: readonly MetricName[], query: string): string | undefined => {
  const name = metricOfQuery(names, query);
  return name === undefined ? undefined : names.find((metric) => metric.name === name)?.unit;
};

/** The most metrics of one query whose points the metrics view lists */
export const POINT_METRICS = 3;

/** The series of a histogram, which have the name of the metric and one of these suffixes */
const SUFFIXES = ["", "_count", "_sum", "_bucket"] as const;

/**
 * This function gives a PromQL query without its quoted texts. A quoted text with no end hides the rest of the query.
 * It reads each character one time, because a regular expression is slow on a long text with no end quote.
 */
const withoutQuoted = (query: string): string => {
  let outside = "";
  let quoted = false;
  for (let at = 0; at < query.length; at += 1) {
    const char = query.charAt(at);
    if (char === '"') {
      quoted = !quoted;
      outside += " ";
    } else if (!quoted) outside += char;
    else if (char === "\\") at += 1;
  }
  return outside;
};

/**
 * This function gives the metrics that a PromQL query reads, in the order of `names`. It finds the plain name with `_`
 * for each dot, the quoted name, and each series of a histogram. It is not the grammar of PromQL: it looks for names.
 */
export const metricsOfQuery = (names: readonly MetricName[], query: string): readonly string[] => {
  // The words of the query outside its quoted texts, so the value of a label is not a metric
  const words = new Set(withoutQuoted(query).match(/[A-Za-z_:][A-Za-z0-9_:]*/g) ?? []);
  const reads = (name: string): boolean => {
    const selector = metricSelector(name);
    const text = JSON.stringify(name);
    return words.has(selector) || query.includes(`{${text}`) || query.includes(`__name__=${text}`);
  };
  return names.filter((metric) => SUFFIXES.some((suffix) => reads(`${metric.name}${suffix}`))).map((metric) => metric.name);
};

/** The most points of one metric that the metrics view lists */
export const POINT_LIMIT = 20;

/** The count and the buckets of a histogram point */
export interface PointHistogram {
  readonly count: number;
  readonly explicitBounds: readonly number[];
  readonly bucketCounts: readonly number[];
}

/** A metric point as the metrics view shows it: the full record of the sink */
export interface PointRow {
  readonly timeMs: number;
  readonly service: string;
  readonly metric: string;
  readonly attributes: Readonly<Record<string, unknown>>;
  /** The value of a sum or a gauge, or the sum of a histogram */
  readonly value: number | null;
  /** The count and the buckets of a histogram, or null for a sum or a gauge */
  readonly histogram: PointHistogram | null;
  /** The resource of the point, or null for a point from a sink before 0.4.10 */
  readonly resource: Resource | null;
  /** The instrumentation scope of the point, or null when it has none */
  readonly scope: Scope | null;
}

/** This function gives the parameters of the route `points` for the newest points of a metric in a time range. */
export const pointParams = (name: string, range: TimeRange, service = ""): SinkParams => ({
  name,
  since: Math.floor(range.fromMs),
  until: Math.ceil(range.toMs),
  limit: POINT_LIMIT,
  ...(service === "" ? {} : { service }),
});

const readHistogram = (value: unknown): PointHistogram | null => {
  const count = numberOf(value, "count");
  if (count === undefined) return null;
  return { count, explicitBounds: arrayOf(value, "explicitBounds", readNumber) ?? [], bucketCounts: arrayOf(value, "bucketCounts", readNumber) ?? [] };
};

const readPoint = (value: unknown): PointRow | undefined => {
  const timeMs = numberOf(value, "timeMs");
  const service = textOf(value, "service");
  const metric = textOf(value, "metric");
  if (timeMs === undefined || service === undefined || metric === undefined) return undefined;
  return {
    timeMs,
    service,
    metric,
    attributes: recordOf(value, "attributes") ?? {},
    value: numberOf(value, "value") ?? null,
    histogram: readHistogram(fieldOf(value, "histogram")),
    resource: readResource(value),
    scope: readScope(value),
  };
};

/**
 * This function decodes the answer of the route `points`: an array, or an object with the field `rows`. It skips a row
 * that is not a metric point.
 */
export const readPoints = (answer: unknown): readonly PointRow[] => readArray(answer, readPoint) ?? arrayOf(answer, "rows", readPoint) ?? [];

/** This function gives the value of a point as a text. A histogram gives its count and its sum. */
export const pointText = (point: PointRow): string => {
  const value = point.value === null ? "none" : valueText(point.value);
  return point.histogram === null ? value : `count ${point.histogram.count} · sum ${value}`;
};

/** This function gives the buckets of a histogram as a text, for example `≤ 5: 2 · ≤ 10: 1 · > 10: 0`. */
export const bucketsText = ({ explicitBounds, bucketCounts }: PointHistogram): string =>
  bucketCounts
    .map((count, i) => {
      const bound = explicitBounds[i];
      const last = explicitBounds.at(-1);
      return bound !== undefined ? `≤ ${bound}: ${count}` : last === undefined ? `all: ${count}` : `> ${last}: ${count}`;
    })
    .join(" · ");

/** The inputs of a PromQL query. The routes `promql` and `logql` take the same parameters. */
export type PromqlFilter = QueryFilter;

/** This function gives the parameters of the route `promql` for a query. The default limit is `SERIES_LIMIT` series. */
export const promqlParams = (filter: PromqlFilter): SinkParams => logqlParams({ ...filter, limit: filter.limit ?? SERIES_LIMIT });

/** This function decodes the answer of the route `promql`. It gives `undefined` for an answer that has no series. */
export const readPromql = (answer: unknown): SeriesResult | undefined => (textOf(answer, "kind") === "series" ? readSeries(answer) : undefined);

/**
 * This function gives the name of a series in the form of PromQL: the metric name, then the other labels in the order
 * of their names. For example `up{service="api"}`. A series with no metric name gives only its labels.
 */
export const promqlSeriesName = (labels: Readonly<Record<string, string>>): string => {
  const { __name__: name, ...rest } = labels;
  if (name === undefined) return seriesName(labels);
  return Object.keys(rest).length === 0 ? name : `${name}${seriesName(rest)}`;
};

/** The example queries of the PromQL box. Each one runs on a sink and on the sample data. */
export const PROMQL_EXAMPLES: readonly QueryExample[] = [
  { label: "Largest event loop delay, by service", query: "max by (service) (nodejs_eventloop_delay_max)" },
  { label: "Heap in use of checkout, by space", query: 'v8js_memory_heap_used{service="checkout"}' },
  { label: "Active event loop time each second, by service", query: 'sum by (service) (rate(nodejs_eventloop_time{nodejs_eventloop_state="active"}[5m]))' },
];
