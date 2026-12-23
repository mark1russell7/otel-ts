/**
 * The metrics view. It has a picker of the metric names of the sink and one PromQL query box with example queries. A
 * picked metric fills the box with its query and runs it. The answer shows as series on one chart, with a legend of the
 * labels and the smallest, largest and last values of each series. The query of a picked metric shows its unit. Under
 * them are the newest points of each metric of the query, each with its full record. A refused query shows its problem
 * with a mark at its position. The box, the problem and the chart are the parts of `query-parts.tsx`, which the LogQL
 * mode of the logs view also uses. With the switch "Exemplars" on, the chart marks the exemplars of the query, and a
 * click on a mark opens its trace.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { Button, Combobox, InlineSwitch } from "@grafana/ui";
import { useMemo, useState, type ReactNode } from "react";
import { exemplarCountText, exemplarMarks, exemplarParams, readExemplars, thinMarks, type ExemplarResult } from "./exemplars.ts";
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
  unitOfQuery,
  type MetricName,
} from "./metrics.ts";
import type { SeriesResult, SeriesRow, SinkQuery, TimeRange } from "./model.ts";
import { PointsList } from "./points-view.tsx";
import { useQueryBox } from "./query-box.tsx";
import { QueryBox, QueryButtons, SeriesChart, seriesCountText } from "./query-parts.tsx";
import { colorsOf, useLoad, useWidth } from "./shared.ts";
import { seriesLink, seriesService } from "./correlations.ts";
import type { ViewLink } from "./link.ts";
import { LoadProblem } from "./too-old-view.tsx";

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
  /** This function opens the view of a link: the traces or the logs of the service of a series near its largest value */
  readonly onOpen?: ((link: ViewLink) => void) | undefined;
  /** This function opens a trace and its span: a click on the mark of an exemplar calls it. With no function, the chart shows no exemplars. */
  readonly onTrace?: ((traceId: string, spanId?: string) => void) | undefined;
}

/** The metric names before their load ends: one list, so the options do not change at each render */
const NO_METRICS: readonly MetricName[] = [];

/** The metrics view: the metric picker, the PromQL box and the series of the answer */
export const MetricsView = ({ query, range, service, theme, reload, first, onRun, onOpen, onTrace }: MetricsProps): ReactNode => {
  const [ref, width] = useWidth();
  const narrow = width > 0 && width < 640;
  const box = useQueryBox({ language: "PromQL", first, onRun });
  const names = useLoad(async () => readMetricNames(await query("names", metricNameParams(range, service))), [query, range.fromMs, range.toMs, service, reload], "metric names");
  const load = useLoad(async (): Promise<SeriesResult | null> => {
    if (box.run.text.trim() === "") return null;
    const result = readPromql(await query("promql", promqlParams({ range, query: box.run.text, service })));
    if (result === undefined) throw new Error("The answer of the sink is not a PromQL answer.");
    return result;
  }, [query, range.fromMs, range.toMs, service, box.run, reload], "promql");
  // The exemplars of the query, as Grafana shows them: a separate load, so an older sink with no route keeps its chart.
  const [showExemplars, setShowExemplars] = useState(true);
  const wantExemplars = showExemplars && onTrace !== undefined;
  const exemplars = useLoad(async (): Promise<ExemplarResult | null> => {
    if (!wantExemplars || box.run.text.trim() === "") return null;
    return readExemplars(await query("exemplars", exemplarParams({ range, query: box.run.text, service })));
  }, [query, range.fromMs, range.toMs, service, box.run, reload, wantExemplars], "exemplars");
  const metrics = names.state === "done" ? names.data : NO_METRICS;
  const options = useMemo(() => metrics.map((metric) => ({ label: metric.name, value: metric.name, description: metricDetail(metric) })), [metrics]);
  // The metric of the running query, so the picker shows it also for a query from an example or from the address.
  const picked = metricOfQuery(metrics, box.run.text);
  // The query of a picked metric keeps its unit. The unit of another query is not known.
  const unit = unitOfQuery(metrics, box.run.text);
  // A series of PromQL has labels but no resource, so the view lists the points of the metrics that the query reads.
  const read = useMemo(() => metricsOfQuery(metrics, box.run.text).slice(0, POINT_METRICS), [metrics, box.run.text]);
  const c = colorsOf(theme);
  const result = load.state === "done" ? load.data : null;
  /** The buttons of a series: the traces and the logs of its service near its largest value */
  const signals = (series: SeriesRow): ReactNode => {
    if (onOpen === undefined || result === null) return null;
    const traces = seriesLink(series, result.stepMs, service, "traces");
    const logs = seriesLink(series, result.stepMs, service, "logs");
    if (traces === undefined || logs === undefined) return null;
    const of = seriesService(series.labels, service) || "each service";
    return (
      <span role="group" aria-label="Signals of the series" style={{ display: "flex", gap: 4 }}>
        <Button size="sm" variant="secondary" fill="text" icon="link" onClick={() => onOpen(traces)} title={`The traces of ${of} near the largest value of the series`}>
          Traces
        </Button>
        <Button size="sm" variant="secondary" fill="text" icon="align-left" onClick={() => onOpen(logs)} title={`The log records of ${of} near the largest value of the series`}>
          Logs
        </Button>
      </span>
    );
  };
  const found = exemplars.state === "done" ? exemplars.data : null;
  const all = useMemo(() => (result === null || found === null ? [] : exemplarMarks(result.series, found)), [result, found]);
  const marks = useMemo(() => thinMarks(all), [all]);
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
        {onTrace === undefined ? null : (
          <span style={{ display: "flex", gap: 8, alignItems: "center", marginLeft: narrow ? 0 : "auto" }}>
            <InlineSwitch label="Exemplars" showLabel value={showExemplars} onChange={(event) => setShowExemplars(event.currentTarget.checked)} />
            <span style={{ color: c.muted }} data-testid="exemplar-count" aria-live="polite">
              {!showExemplars || result === null
                ? ""
                : exemplars.state === "loading"
                  ? "Exemplars…"
                  : exemplars.state === "failed"
                    ? `No exemplars: ${exemplars.tooOld?.needs === undefined ? exemplars.problem : `the sink needs version ${exemplars.tooOld.needs}`}`
                    : `${exemplarCountText(all.length, found?.truncated === true)}${marks.length < all.length ? `, ${marks.length} marks` : ""}`}
            </span>
          </span>
        )}
      </div>
      {names.state === "failed" ? (
        <LoadProblem tab="The list of metric names" title="The sink gave no metric names" severity="warning" load={names} theme={theme} />
      ) : null}
      <QueryBox
        box={box}
        placeholder="max by (service) (nodejs_eventloop_delay_max)"
        examples={PROMQL_EXAMPLES}
        failed={load.state === "failed" ? load : undefined}
        tab="Metrics"
        problemTestId="promql-problem"
        theme={theme}
      />
      {load.state === "done" && result === null ? <p style={{ color: c.muted, margin: "12px 0" }}>Pick a metric, or type a PromQL query and press Enter, or pick an example.</p> : null}
      {result === null ? null : (
        <SeriesChart series={result.series} range={range} theme={theme} width={width} narrow={narrow} name={promqlSeriesName} testId="promql-series" unit={unit} actions={signals} exemplars={showExemplars ? marks : undefined} onExemplar={onTrace}>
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
