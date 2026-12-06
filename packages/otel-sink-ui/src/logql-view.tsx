/**
 * The LogQL mode of the logs view. It has one query box and the example queries. It shows the answer, or the problem
 * of a refused query with a mark at its position. A log query shows in the log list of the logs view. A metric query shows as series on
 * one chart, with a list of the labels of each series.
 */
import { applyFieldOverrides, dateTime, FieldColorModeId, FieldType, toDataFrame, type DataFrame, type GrafanaTheme2 } from "@grafana/data";
import { GraphDrawStyle, LegendDisplayMode, VisibilityMode } from "@grafana/schema";
import { Button, EmptyState, Input, TimeSeries } from "@grafana/ui";
import { useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  LOG_LIMIT,
  LOGQL_EXAMPLES,
  logqlParams,
  readLogql,
  seriesName,
  seriesTable,
  type LogqlResult,
  type LogRow,
  type SeriesRow,
  type SinkQuery,
  type TimeRange,
} from "./model.ts";
import { colorsOf, useLoad } from "./shared.ts";
import { durationText } from "./traces.ts";

/** The colors of the series, by their place in the answer */
const SERIES_COLORS = ["blue", "green", "purple", "orange", "yellow", "red", "#8ab8ff", "#73bf69"] as const;

const colorOf = (i: number): string => SERIES_COLORS[i % SERIES_COLORS.length] ?? "blue";

/** The style of a series: a line with no points */
const LINE_STYLE = { drawStyle: GraphDrawStyle.Line, lineWidth: 2, fillOpacity: 8, showPoints: VisibilityMode.Never, spanNulls: false };

/** The frame of the chart: one time field and one number field for each series */
const seriesFrames = (series: readonly SeriesRow[], theme: GrafanaTheme2): DataFrame[] => {
  const table = seriesTable(series);
  const frame = toDataFrame({
    name: "logql",
    fields: [
      { name: "time", type: FieldType.time, values: [...table.times] },
      ...series.map((s, i) => ({
        name: seriesName(s.labels),
        type: FieldType.number,
        values: [...(table.values[i] ?? [])],
        config: { displayName: seriesName(s.labels), color: { mode: FieldColorModeId.Fixed, fixedColor: colorOf(i) }, custom: LINE_STYLE },
      })),
    ],
  });
  return applyFieldOverrides({ data: [frame], fieldConfig: { defaults: {}, overrides: [] }, replaceVariables: (v: string) => v, theme, timeZone: "browser" });
};

/** This function gives the text of a value of a series: a whole number as it is, other numbers with 3 digits. */
const valueText = (value: number): string => (Number.isInteger(value) ? String(value) : value.toPrecision(3));

interface LogqlProps {
  readonly query: SinkQuery;
  readonly range: TimeRange;
  readonly service: string;
  readonly theme: GrafanaTheme2;
  readonly reload: number;
  readonly width: number;
  readonly narrow: boolean;
  /** The query that runs first, when it is given */
  readonly first?: string | undefined;
  /** This function gets each query that runs, so the logs view keeps it when its mode changes */
  readonly onRun: (text: string) => void;
  /** The switch of the modes of the logs view, at the start of the tool bar */
  readonly modeSwitch: ReactNode;
  /** The log list of the logs view, for the answer of a log query */
  readonly logList: (rows: readonly LogRow[]) => ReactNode;
}

/** The LogQL mode of the logs view */
export const LogqlView = ({ query, range, service, theme, reload, width, narrow, first, onRun, modeSwitch, logList }: LogqlProps): ReactNode => {
  const [draft, setDraft] = useState(first ?? "");
  // Each run is a new object, so the same query runs again.
  const [run, setRun] = useState({ text: first ?? "" });
  const input = useRef<HTMLInputElement | null>(null);
  const problemId = useId();
  const load = useLoad(async (): Promise<LogqlResult | null> => {
    if (run.text.trim() === "") return null;
    const result = readLogql(await query("logql", logqlParams({ range, query: run.text, service })));
    if (result === undefined) throw new Error("The answer of the sink is not a LogQL answer.");
    return result;
  }, [query, range.fromMs, range.toMs, service, run, reload]);
  const start = (text: string): void => {
    setDraft(text);
    setRun({ text });
    onRun(text);
  };
  const c = colorsOf(theme);
  const result = load.state === "done" ? load.data : null;
  const position = load.state === "failed" ? load.position : undefined;
  /** This function puts the last query back in the box, and selects the character at the position of its problem. */
  const showPosition = (): void => {
    if (position === undefined) return;
    setDraft(run.text);
    requestAnimationFrame(() => {
      const element = input.current;
      if (element === null) return;
      element.focus();
      element.setSelectionRange(position, Math.min(position + 1, element.value.length));
    });
  };
  return (
    <>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", margin: "12px 0 8px" }}>
        {modeSwitch}
        <span style={{ color: c.muted }} data-testid="log-count">
          {load.state === "loading" ? "Running…" : countText(result)}
        </span>
      </div>
      <form
        role="search"
        aria-label="LogQL"
        style={{ display: "flex", gap: 8, alignItems: "center" }}
        onSubmit={(event) => {
          event.preventDefault();
          start(draft);
        }}
      >
        <div style={{ flex: "1 1 0", minWidth: 0 }}>
          <Input
            ref={input}
            aria-label="LogQL query"
            aria-describedby={problemId}
            aria-invalid={load.state === "failed"}
            invalid={load.state === "failed"}
            placeholder='{service="api"} |= "error"'
            spellCheck={false}
            autoComplete="off"
            value={draft}
            onChange={(e) => setDraft(e.currentTarget.value)}
            style={{ fontFamily: theme.typography.fontFamilyMonospace }}
          />
        </div>
        <Button size="md" type="submit">
          Run
        </Button>
      </form>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", margin: "8px 0", fontSize: theme.typography.bodySmall.fontSize }}>
        <span style={{ color: c.muted }}>Examples:</span>
        {LOGQL_EXAMPLES.map((example) => (
          <button
            key={example.query}
            type="button"
            title={example.label}
            onClick={() => start(example.query)}
            style={{
              maxWidth: "100%",
              padding: "2px 8px",
              border: `1px solid ${c.border}`,
              borderRadius: 2,
              background: "none",
              cursor: "pointer",
              textAlign: "left",
              fontFamily: theme.typography.fontFamilyMonospace,
              overflowWrap: "anywhere",
            }}
          >
            {example.query}
          </button>
        ))}
      </div>
      {/* The live region stays in the page, so a screen reader reads each new problem. */}
      <div id={problemId} aria-live="polite" aria-atomic="true">
        {load.state === "failed" ? <Problem problem={load.problem} position={position} text={run.text} theme={theme} onShow={showPosition} /> : null}
      </div>
      {load.state === "done" && result === null ? <p style={{ color: c.muted, margin: "12px 0" }}>Type a LogQL query and press Enter, or pick an example.</p> : null}
      {result?.kind === "logs" ? (
        result.rows.length === 0 ? (
          <EmptyState variant="not-found" message="No log records match this query" hideImage={narrow}>
            Pick a longer range, or change the query.
          </EmptyState>
        ) : (
          logList(result.rows)
        )
      ) : null}
      {result?.kind === "series" ? <SeriesChart series={result.series} range={range} theme={theme} width={width} narrow={narrow} /> : null}
    </>
  );
};

/** The text of the count of an answer */
const countText = (result: LogqlResult | null): string => {
  if (result === null) return "";
  if (result.kind === "logs") return `${result.rows.length} records${result.rows.length >= LOG_LIMIT ? ` (the newest ${LOG_LIMIT})` : ""}`;
  const step = result.stepMs > 0 ? `, a point each ${durationText(result.stepMs)}` : "";
  return `${result.series.length} series${step}${result.truncated ? ` (the first ${result.series.length})` : ""}`;
};

interface ProblemProps {
  readonly problem: string;
  readonly position: number | undefined;
  /** The query that the view sent */
  readonly text: string;
  readonly theme: GrafanaTheme2;
  readonly onShow: () => void;
}

/** The problem of a refused query, and the query with a mark on the character at the position of the problem */
const Problem = ({ problem, position, text, theme, onShow }: ProblemProps): ReactNode => {
  const red = theme.visualization.getColorByName("red");
  const mono: CSSProperties = { fontFamily: theme.typography.fontFamilyMonospace, whiteSpace: "pre-wrap", overflowWrap: "anywhere" };
  const at = position === undefined ? undefined : Math.min(position, text.length);
  return (
    <div data-testid="logql-problem" style={{ borderLeft: `3px solid ${red}`, padding: "8px 12px", margin: "8px 0", display: "grid", gap: 6 }}>
      <strong>The LogQL query failed</strong>
      <span style={{ overflowWrap: "anywhere" }}>{problem}</span>
      {at === undefined ? null : (
        <>
          <code style={mono} aria-label={`The query, with a mark at position ${at}`}>
            {text.slice(0, at)}
            <mark style={{ background: red, color: "white", borderRadius: 2 }} title={at < text.length ? `Position ${at}` : "The end of the query"}>
              {at < text.length ? text.slice(at, at + 1) : " "}
            </mark>
            {text.slice(at + 1)}
          </code>
          <span>
            <Button size="sm" variant="secondary" fill="outline" onClick={onShow}>
              Show position {at} in the box
            </Button>
          </span>
        </>
      )}
    </div>
  );
};

interface SeriesProps {
  readonly series: readonly SeriesRow[];
  readonly range: TimeRange;
  readonly theme: GrafanaTheme2;
  readonly width: number;
  readonly narrow: boolean;
}

/** The series of a metric query: one chart, and the list of the series with their labels, colors and largest values */
const SeriesChart = ({ series, range, theme, width, narrow }: SeriesProps): ReactNode => {
  const frames = useMemo(() => seriesFrames(series, theme), [series, theme]);
  const c = colorsOf(theme);
  if (series.length === 0) {
    return (
      <EmptyState variant="not-found" message="The query gives no series" hideImage={narrow}>
        Pick a longer range, or change the query.
      </EmptyState>
    );
  }
  return (
    <div data-testid="logql-series">
      {width > 0 ? (
        <TimeSeries
          frames={frames}
          width={width}
          height={narrow ? 180 : 240}
          timeRange={{ from: dateTime(range.fromMs), to: dateTime(range.toMs), raw: { from: dateTime(range.fromMs), to: dateTime(range.toMs) } }}
          timeZone="browser"
          legend={{ showLegend: false, displayMode: LegendDisplayMode.List, placement: "bottom", calcs: [] }}
        />
      ) : null}
      <ul aria-label="Series" style={{ listStyle: "none", margin: "8px 0 0", padding: 0, fontSize: theme.typography.bodySmall.fontSize }}>
        {series.map((s, i) => {
          const values = s.points.map((p) => p.value);
          const largest = values.length === 0 ? 0 : Math.max(...values);
          const last = values.at(-1);
          return (
            <li
              key={seriesName(s.labels)}
              data-series={seriesName(s.labels)}
              style={{ display: "flex", flexWrap: "wrap", gap: "2px 12px", alignItems: "center", padding: "4px 8px", borderBottom: `1px solid ${c.border}` }}
            >
              <span style={{ display: "flex", gap: 6, alignItems: "center", minWidth: 0, flex: "1 1 200px" }}>
                <span aria-hidden="true" style={{ width: 12, height: 3, borderRadius: 1, flex: "0 0 auto", background: theme.visualization.getColorByName(colorOf(i)) }} />
                <span style={{ fontFamily: theme.typography.fontFamilyMonospace, overflowWrap: "anywhere", minWidth: 0 }}>{seriesName(s.labels)}</span>
              </span>
              <span style={{ color: c.muted, fontFamily: theme.typography.fontFamilyMonospace }}>
                last {last === undefined ? "none" : valueText(last)} · max {valueText(largest)}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
};
