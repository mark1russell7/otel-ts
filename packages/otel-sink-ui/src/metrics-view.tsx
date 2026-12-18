/**
 * The metrics view. It has a picker of the metric names of the sink and one PromQL query box with example queries. A
 * picked metric fills the box with its query and runs it. The answer shows as series on one chart, with a list of the
 * labels of each series. Under them are the newest points of each metric of the query, each with its full record. A refused query shows its problem with a mark at its position. The box, the problem and the
 * chart are the parts of `query-parts.tsx`, which the LogQL mode of the logs view also uses.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { Alert, Combobox } from "@grafana/ui";
import { useMemo, type ReactNode } from "react";
import {
  histogramQueries,
  metricDetail,
  metricNameParams,
  metricOfQuery,
  metricQuery,
  metricsOfQuery,
  POINT_METRICS,
  PROMQL_EXAMPLES,
  promqlParams,
  promqlSeriesName,
  readMetricNames,
  readPromql,
  type MetricName,
} from "./metrics.ts";
import type { SeriesResult, SinkQuery, TimeRange } from "./model.ts";
import { PointsList } from "./points-view.tsx";
import { QueryBox, QueryButtons, SeriesChart, seriesCountText, useQueryBox } from "./query-parts.tsx";
import { colorsOf, useLoad, useWidth } from "./shared.ts";

interface MetricsProps {
  readonly query: SinkQuery;
  readonly range: TimeRange;
  readonly service: string;
  readonly theme: GrafanaTheme2;
  readonly reload: number;
  /** The PromQL query that runs first, when it is given */
  readonly first?: string | undefined;
  /** This function gets each query that runs, so the page keeps it when its tab changes */
  readonly onRun?: ((text: string) => void) | undefined;
}

/** The metric names before their load ends: one list, so the options do not change at each render */
const NO_METRICS: readonly MetricName[] = [];

/** The metrics view: the metric picker, the PromQL box and the series of the answer */
export const MetricsView = ({ query, range, service, theme, reload, first, onRun }: MetricsProps): ReactNode => {
  const [ref, width] = useWidth();
  const narrow = width > 0 && width < 640;
  const box = useQueryBox(first, onRun);
  const names = useLoad(async () => readMetricNames(await query("names", metricNameParams(range, service))), [query, range.fromMs, range.toMs, service, reload]);
  const load = useLoad(async (): Promise<SeriesResult | null> => {
    if (box.run.text.trim() === "") return null;
    const result = readPromql(await query("promql", promqlParams({ range, query: box.run.text, service })));
    if (result === undefined) throw new Error("The answer of the sink is not a PromQL answer.");
    return result;
  }, [query, range.fromMs, range.toMs, service, box.run, reload]);
  const metrics = names.state === "done" ? names.data : NO_METRICS;
  const options = useMemo(() => metrics.map((metric) => ({ label: metric.name, value: metric.name, description: metricDetail(metric) })), [metrics]);
  // The metric of the running query, so the picker shows it also for a query from an example or from the address.
  const picked = metricOfQuery(metrics, box.run.text);
  // A series of PromQL has labels but no resource, so the view lists the points of the metrics that the query reads.
  const read = useMemo(() => metricsOfQuery(metrics, box.run.text).slice(0, POINT_METRICS), [metrics, box.run.text]);
  const c = colorsOf(theme);
  const result = load.state === "done" ? load.data : null;
  const count = load.state === "loading" ? "Running…" : result !== null ? seriesCountText(result) : names.state === "done" ? `${metrics.length} metrics` : "";
  return (
    <div ref={ref} data-view="metrics">
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", margin: "12px 0 8px" }}>
        {/* The Combobox fills its box: a box of a set width keeps it inside the view. */}
        <div data-testid="metric-picker" style={{ width: narrow ? "100%" : 360, minWidth: 0, maxWidth: "100%" }}>
          <Combobox
            aria-label="Metric"
            placeholder="Pick a metric"
            noOptionsMessage="No metric in this range"
            options={options}
            value={picked ?? null}
            onChange={(option) => box.start(metricQuery(option.value))}
            loading={names.state === "loading"}
          />
        </div>
        <span style={{ color: c.muted }} data-testid="metric-count">
          {count}
        </span>
      </div>
      {names.state === "failed" ? (
        <Alert severity="warning" title="The sink gave no metric names">
          {names.problem}
        </Alert>
      ) : null}
      <QueryBox
        box={box}
        language="PromQL"
        placeholder="max by (service) (nodejs_eventloop_delay_max)"
        examples={PROMQL_EXAMPLES}
        failed={load.state === "failed" ? load : undefined}
        problemTestId="promql-problem"
        theme={theme}
      />
      {load.state === "done" && result === null ? <p style={{ color: c.muted, margin: "12px 0" }}>Pick a metric, or type a PromQL query and press Enter, or pick an example.</p> : null}
      {result === null ? null : (
        <SeriesChart series={result.series} range={range} theme={theme} width={width} narrow={narrow} name={promqlSeriesName} testId="promql-series">
          {/* The sink has points of the picked metric in this range, and its plain name gives no series: it is a histogram. */}
          {picked === undefined ? null : <QueryButtons label="A histogram has its series under other names. Try:" queries={histogramQueries(picked)} theme={theme} onPick={box.start} />}
        </SeriesChart>
      )}
      {result === null
        ? null
        : read.map((metric, i) => <PointsList key={metric} metric={metric} first={i === 0} query={query} range={range} service={service} theme={theme} narrow={narrow} reload={reload} />)}
    </div>
  );
};
