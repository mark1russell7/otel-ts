/**
 * The model of the metrics view: the metric names of the sink, the PromQL query of a metric, the parameters of the
 * route `promql` and the decoder of its answer. It has no React and no browser API, so the tests run it in Node.js.
 */
import { arrayOf, numberOf, readArray, readText, textOf } from "@mark1russell7/optional/read";
import { logqlParams, readSeries, seriesName, type QueryExample, type QueryFilter, type SeriesResult, type SinkParams, type TimeRange } from "./model.ts";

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
