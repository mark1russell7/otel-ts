/**
 * The parts that the two query views share: the LogQL mode of the logs view and the metrics view. They are the query
 * box with its example queries, the problem of a refused query with a mark at its position, and the chart of the
 * series with the list of their labels, their smallest, largest and last values, and their unit.
 */
import { applyFieldOverrides, dateTime, FieldColorModeId, FieldType, toDataFrame, type DataFrame, type GrafanaTheme2 } from "@grafana/data";
import { GraphDrawStyle, LegendDisplayMode, VisibilityMode } from "@grafana/schema";
import { Button, EmptyState, Input, TimeSeries } from "@grafana/ui";
import { useCallback, useContext, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { seriesStats, seriesTable, type QueryExample, type SeriesResult, type SeriesRow, type TimeRange } from "./model.ts";
import { colorsOf, ZoneContext } from "./shared.ts";
import { DownloadButtons } from "./download-buttons.tsx";
import { seriesDownloadTable } from "./download.ts";
import { durationText } from "./traces.ts";
import { EventsOnChart } from "./chart-events-view.tsx";
import { ChartZoom } from "./zoom.tsx";
import { ExemplarMarks } from "./exemplar-marks.tsx";
import { exemplarText, type ExemplarMark } from "./exemplars.ts";
import { grafanaUnit, unitValueText } from "./units.ts";

/** This function gives the name of a series from its labels, in the form of the query language of a view. */
export type SeriesNamer = (labels: Readonly<Record<string, string>>) => string;

/** The colors of the series, by their place in the answer */
export const SERIES_COLORS = ["blue", "green", "purple", "orange", "yellow", "red", "#8ab8ff", "#73bf69"] as const;

export const colorOf = (i: number): string => SERIES_COLORS[i % SERIES_COLORS.length] ?? "blue";

/** The style of a series: a line with no points */
const LINE_STYLE = { drawStyle: GraphDrawStyle.Line, lineWidth: 2, fillOpacity: 8, showPoints: VisibilityMode.Never, spanNulls: false };

/** The style of the series of a chart, as the field config of Grafana reads it */
export type SeriesStyle = Readonly<Record<string, unknown>>;

/**
 * This function gives the frame of a chart: one time field and one number field for each series. The default style is
 * a line with no points. `unit` is an id of the units of Grafana, for the axis and the tooltip. `zone` is the time zone
 * of the times: an IANA name or `browser`, the default.
 */
export const seriesFrames = (series: readonly SeriesRow[], theme: GrafanaTheme2, name: SeriesNamer, style: SeriesStyle = LINE_STYLE, unit?: string, zone = "browser"): DataFrame[] => {
  const table = seriesTable(series);
  const frame = toDataFrame({
    name: "series",
    fields: [
      { name: "time", type: FieldType.time, values: [...table.times] },
      ...series.map((s, i) => ({
        name: name(s.labels),
        type: FieldType.number,
        values: [...(table.values[i] ?? [])],
        config: { displayName: name(s.labels), color: { mode: FieldColorModeId.Fixed, fixedColor: colorOf(i) }, custom: style, ...(unit === undefined ? {} : { unit }) },
      })),
    ],
  });
  return applyFieldOverrides({ data: [frame], fieldConfig: { defaults: {}, overrides: [] }, replaceVariables: (v: string) => v, theme, timeZone: zone });
};

/** This function gives the text of the count of the series of an answer, with its step. */
export const seriesCountText = (result: SeriesResult): string => {
  const step = result.stepMs > 0 ? `, a point each ${durationText(result.stepMs)}` : "";
  return `${result.series.length} series${step}${result.truncated ? ` (the first ${result.series.length})` : ""}`;
};

/** The state of a query box: the text in the box, and the query that runs */
export interface QueryBoxState {
  /** The text in the box */
  readonly draft: string;
  readonly setDraft: (text: string) => void;
  /** The query that runs. Each run is a new object, so the same query runs again. Give it to the keys of the load. */
  readonly run: { readonly text: string };
  /** This function puts a query in the box and runs it. */
  readonly start: (text: string) => void;
  readonly input: RefObject<HTMLInputElement | null>;
  /** This function puts the last query back in the box, and selects the character at a position. */
  readonly showPosition: (position: number) => void;
}

/**
 * This hook gives the state of a query box. `first` is the query that runs first, when it is given. `onRun` gets each
 * query that runs.
 */
export const useQueryBox = (first: string | undefined, onRun?: (text: string) => void): QueryBoxState => {
  const [draft, setDraft] = useState(first ?? "");
  const [run, setRun] = useState({ text: first ?? "" });
  const input = useRef<HTMLInputElement | null>(null);
  const start = (text: string): void => {
    setDraft(text);
    setRun({ text });
    onRun?.(text);
  };
  const showPosition = (position: number): void => {
    setDraft(run.text);
    requestAnimationFrame(() => {
      const element = input.current;
      if (element === null) return;
      element.focus();
      element.setSelectionRange(position, Math.min(position + 1, element.value.length));
    });
  };
  return { draft, setDraft, run, start, input, showPosition };
};

interface QueryButtonsProps {
  /** The text before the buttons */
  readonly label: string;
  readonly queries: readonly QueryExample[];
  readonly theme: GrafanaTheme2;
  readonly onPick: (query: string) => void;
}

/** A row of queries as buttons. A button runs its query. */
export const QueryButtons = ({ label, queries, theme, onPick }: QueryButtonsProps): ReactNode => {
  const c = colorsOf(theme);
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", margin: "8px 0", fontSize: theme.typography.bodySmall.fontSize }}>
      <span style={{ color: c.muted }}>{label}</span>
      {queries.map((example) => (
        <button
          key={example.query}
          type="button"
          title={example.label}
          onClick={() => onPick(example.query)}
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
  );
};

interface QueryBoxProps {
  readonly box: QueryBoxState;
  /** The name of the query language, for example "LogQL" */
  readonly language: string;
  readonly placeholder: string;
  readonly examples: readonly QueryExample[];
  /** The problem of the query that ran, when the sink refused it */
  readonly failed: { readonly problem: string; readonly position: number | undefined } | undefined;
  /** The test id of the problem */
  readonly problemTestId: string;
  readonly theme: GrafanaTheme2;
}

/**
 * The query box of a view: one input, a run button and the example queries. Under them, it shows the problem of a
 * refused query with a mark at its position.
 */
export const QueryBox = ({ box, language, placeholder, examples, failed, problemTestId, theme }: QueryBoxProps): ReactNode => {
  const problemId = useId();
  const position = failed?.position;
  return (
    <>
      <form
        role="search"
        aria-label={language}
        style={{ display: "flex", gap: 8, alignItems: "center" }}
        onSubmit={(event) => {
          event.preventDefault();
          box.start(box.draft);
        }}
      >
        <div style={{ flex: "1 1 0", minWidth: 0 }}>
          <Input
            ref={box.input}
            aria-label={`${language} query`}
            aria-describedby={problemId}
            invalid={failed !== undefined}
            placeholder={placeholder}
            spellCheck={false}
            autoComplete="off"
            value={box.draft}
            onChange={(e) => box.setDraft(e.currentTarget.value)}
          />
        </div>
        <Button size="md" type="submit">
          Run
        </Button>
      </form>
      <QueryButtons label="Examples:" queries={examples} theme={theme} onPick={box.start} />
      {/* The live region stays in the page, so a screen reader reads each new problem. */}
      <div id={problemId} aria-live="polite" aria-atomic="true">
        {failed === undefined ? null : (
          <Problem
            title={`The ${language} query failed`}
            testId={problemTestId}
            problem={failed.problem}
            position={position}
            text={box.run.text}
            theme={theme}
            onShow={() => (position === undefined ? undefined : box.showPosition(position))}
          />
        )}
      </div>
    </>
  );
};

interface ProblemProps {
  readonly title: string;
  readonly testId: string;
  readonly problem: string;
  readonly position: number | undefined;
  /** The query that the view sent */
  readonly text: string;
  readonly theme: GrafanaTheme2;
  readonly onShow: () => void;
}

/** The problem of a refused query, and the query with a mark on the character at the position of the problem */
const Problem = ({ title, testId, problem, position, text, theme, onShow }: ProblemProps): ReactNode => {
  const red = theme.visualization.getColorByName("red");
  const mono: CSSProperties = { fontFamily: theme.typography.fontFamilyMonospace, whiteSpace: "pre-wrap", overflowWrap: "anywhere" };
  const at = position === undefined ? undefined : Math.min(position, text.length);
  return (
    <div data-testid={testId} style={{ borderLeft: `3px solid ${red}`, padding: "8px 12px", margin: "8px 0", display: "grid", gap: 6 }}>
      <strong>{title}</strong>
      <span style={{ overflowWrap: "anywhere" }}>{problem}</span>
      {at === undefined ? null : (
        <>
          <code style={mono} aria-label={`The query, with a mark at position ${at}`}>
            {text.slice(0, at)}
            <mark style={{ background: red, color: "white", borderRadius: 2 }} title={at < text.length ? `Position ${at}` : "The end of the query"}>
              {at < text.length ? text.slice(at, at + 1) : " "}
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
  readonly name: SeriesNamer;
  /** The test id of the chart with its list */
  readonly testId: string;
  /** The unit of the values in the form of UCUM, for example `s` or `By`, when the view knows it */
  readonly unit?: string | undefined;
  /** More help under the text of an answer with no series */
  readonly children?: ReactNode;
  /** The controls at the end of the line of a series, for example the links to its traces and its logs */
  readonly actions?: ((series: SeriesRow) => ReactNode) | undefined;
  /** The marks of the exemplars on the chart, when the view shows them */
  readonly exemplars?: readonly ExemplarMark[] | undefined;
  /** This function gets the trace and the span of a mark that the user clicks. With no function, the chart shows no marks. */
  readonly onExemplar?: ((traceId: string, spanId?: string) => void) | undefined;
}

/**
 * The series of a query: one chart, and the list of the series as its legend. Each series shows its color, its labels,
 * and its smallest, largest and last values. With a unit, the axis and each value show it. The `actions` of a series
 * follow its values. With exemplars, a diamond in the color of its series marks each one, and a click on it opens
 * its trace.
 */
export const SeriesChart = ({ series, range, theme, width, narrow, name, testId, unit, children, actions, exemplars, onExemplar }: SeriesProps): ReactNode => {
  const zone = useContext(ZoneContext);
  const frames = useMemo(
    () => seriesFrames(series, theme, name, LINE_STYLE, unit === undefined ? undefined : grafanaUnit(unit), zone),
    [series, theme, name, unit, zone],
  );
  const c = colorsOf(theme);
  const markColor = useCallback((i: number) => (i < 0 ? c.text : theme.visualization.getColorByName(colorOf(i))), [theme, c.text]);
  const markText = useCallback((mark: ExemplarMark) => {
    const labels = series[mark.series]?.labels;
    return exemplarText(mark, unit, labels === undefined ? undefined : name(labels), zone);
  }, [series, unit, name, zone]);
  const openMark = useCallback((mark: ExemplarMark) => onExemplar?.(mark.traceId, mark.spanId), [onExemplar]);
  if (series.length === 0) {
    return (
      <>
        <EmptyState variant="not-found" message="The query gives no series" hideImage={narrow}>
          Pick a longer range, or change the query.
        </EmptyState>
        {children}
      </>
    );
  }
  return (
    <div data-testid={testId}>
      {width > 0 ? (
        <EventsOnChart range={range} theme={theme}>
          <TimeSeries
            frames={frames}
            width={width}
            height={narrow ? 180 : 240}
            timeRange={{ from: dateTime(range.fromMs), to: dateTime(range.toMs), raw: { from: dateTime(range.fromMs), to: dateTime(range.toMs) } }}
            timeZone={zone}
            legend={{ showLegend: false, displayMode: LegendDisplayMode.List, placement: "bottom", calcs: [] }}
          >
            {(config) => (
              <>
                <ChartZoom config={config} />
                {exemplars === undefined || exemplars.length === 0 || onExemplar === undefined ? null : (
                  <ExemplarMarks config={config} marks={exemplars} color={markColor} text={markText} onOpen={openMark} />
                )}
              </>
            )}
          </TimeSeries>
        </EventsOnChart>
      ) : null}
      <DownloadButtons name="series" table={() => seriesDownloadTable(series, name)} json={() => series} />
      {unit === undefined ? null : (
        <p data-testid="series-unit" style={{ margin: "8px 0 0", color: c.muted, fontSize: theme.typography.bodySmall.fontSize }}>
          Unit: <code style={{ fontFamily: theme.typography.fontFamilyMonospace }}>{unit}</code>
        </p>
      )}
      <ul aria-label="Series" style={{ listStyle: "none", margin: "8px 0 0", padding: 0, fontSize: theme.typography.bodySmall.fontSize }}>
        {series.map((s, i) => {
          const stats = seriesStats(s.points);
          return (
            <li
              key={name(s.labels)}
              data-series={name(s.labels)}
              style={{ display: "flex", flexWrap: "wrap", gap: "2px 12px", alignItems: "center", padding: "4px 8px", borderBottom: `1px solid ${c.border}` }}
            >
              <span style={{ display: "flex", gap: 6, alignItems: "center", minWidth: 0, flex: "1 1 200px" }}>
                <span aria-hidden="true" style={{ width: 12, height: 3, borderRadius: 1, flex: "0 0 auto", background: theme.visualization.getColorByName(colorOf(i)) }} />
                <span style={{ fontFamily: theme.typography.fontFamilyMonospace, overflowWrap: "anywhere", minWidth: 0 }}>{name(s.labels)}</span>
              </span>
              <span data-series-stats="" style={{ color: c.muted, fontFamily: theme.typography.fontFamilyMonospace }}>
                {stats === undefined
                  ? "no points"
                  : `min ${unitValueText(stats.min, unit)} · max ${unitValueText(stats.max, unit)} · last ${unitValueText(stats.last, unit)}`}
              </span>
              {actions?.(s)}
            </li>
          );
        })}
      </ul>
    </div>
  );
};
