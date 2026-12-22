/**
 * The LogQL mode of the logs view. It has one query box and the example queries. It shows the answer, or the problem
 * of a refused query with a mark at its position. A log query shows in the log list of the logs view. A metric query shows as series on
 * one chart, with a list of the labels of each series. The box, the problem and the chart are the parts of
 * `query-parts.tsx`, which the metrics view also uses. The button "Label browser" opens the label browser of
 * `label-browser.tsx`: it writes the stream selector of the query from the picked values.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { EmptyState } from "@grafana/ui";
import { useState, type ReactNode } from "react";
import { LabelBrowser } from "./label-browser.tsx";
import { withSelector } from "./labels.ts";
import { LOG_LIMIT, LOGQL_EXAMPLES, logqlParams, readLogql, seriesName, type LogqlResult, type LogRow, type SinkQuery, type TimeRange } from "./model.ts";
import { useQueryBox } from "./query-box.tsx";
import { QueryBox, SeriesChart, seriesCountText } from "./query-parts.tsx";
import { colorsOf, useLoad } from "./shared.ts";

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
  const box = useQueryBox({ language: "LogQL", first, onRun });
  const [browsing, setBrowsing] = useState(false);
  const load = useLoad(async (): Promise<LogqlResult | null> => {
    if (box.run.text.trim() === "") return null;
    const result = readLogql(await query("logql", logqlParams({ range, query: box.run.text, service })));
    if (result === undefined) throw new Error("The answer of the sink is not a LogQL answer.");
    return result;
  }, [query, range.fromMs, range.toMs, service, box.run, reload], "logql");
  const c = colorsOf(theme);
  const result = load.state === "done" ? load.data : null;
  return (
    <>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", margin: "12px 0 8px" }}>
        {modeSwitch}
        <button
          type="button"
          aria-expanded={browsing}
          onClick={() => setBrowsing(!browsing)}
          style={{ padding: "2px 8px", border: `1px solid ${c.border}`, borderRadius: 2, background: "none", color: c.text, cursor: "pointer" }}
        >
          Label browser
        </button>
        <span style={{ color: c.muted }} data-testid="log-count">
          {load.state === "loading" ? "Running…" : countText(result)}
        </span>
      </div>
      {browsing ? (
        <LabelBrowser query={query} range={range} service={service} theme={theme} reload={reload} onUse={(selector) => box.start(withSelector(box.draft, selector))} />
      ) : null}
      <QueryBox
        box={box}
        placeholder='{service="api"} |= "error"'
        examples={LOGQL_EXAMPLES}
        failed={load.state === "failed" ? load : undefined}
        tab="Logs"
        problemTestId="logql-problem"
        theme={theme}
      />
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
      {result?.kind === "series" ? <SeriesChart series={result.series} range={range} theme={theme} width={width} narrow={narrow} name={seriesName} testId="logql-series" /> : null}
    </>
  );
};

/** The text of the count of an answer */
const countText = (result: LogqlResult | null): string => {
  if (result === null) return "";
  if (result.kind === "logs") return `${result.rows.length} records${result.rows.length >= LOG_LIMIT ? ` (the newest ${LOG_LIMIT})` : ""}`;
  return seriesCountText(result);
};
