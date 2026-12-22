/**
 * The saved view "TraceQL" of the traces tab. It has one query box with example queries, and the list of the results.
 * Each result is a trace with its root, the count of its matched spans and the first of these spans. A matched span
 * opens its trace with the details of the span. A refused query shows its problem with a mark at its position. The box
 * and the problem are the parts of `query-parts.tsx`, which the LogQL and PromQL views also use.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { Alert, Badge, type BadgeColor, EmptyState } from "@grafana/ui";
import type { CSSProperties, ReactNode } from "react";
import { DownloadButtons } from "./download-buttons.tsx";
import { traceqlTable } from "./download.ts";
import type { SinkQuery, TimeRange } from "./model.ts";
import { useQueryBox } from "./query-box.tsx";
import { QueryBox } from "./query-parts.tsx";
import { colorsOf, useLoad } from "./shared.ts";
import { readTraceql, selectedEntries, spanSetText, TRACEQL_EXAMPLES, traceqlCountText, traceqlParams, type TraceqlResult, type TraceqlRow, type TraceqlSpanRow } from "./traceql.ts";
import { durationText, SPAN_STATUS, type TraceRow } from "./traces.ts";

/** The line box of the badge of a failed span, so a row with a badge has the height of the other rows */
const BADGE: CSSProperties = { lineHeight: "16px" };

interface TraceqlProps {
  readonly query: SinkQuery;
  readonly range: TimeRange;
  readonly service: string;
  readonly theme: GrafanaTheme2;
  readonly reload: number;
  readonly narrow: boolean;
  /** The query that runs first, when it is given */
  readonly first?: string | undefined;
  /** This function gets each query that runs, so the page keeps it while a trace is open */
  readonly onRun: (text: string) => void;
  /** This function opens a trace, with the details of one of its spans */
  readonly onTrace: (traceId: string, spanId: string) => void;
  /** The trace list of the search. `below` gives the part under the line of each trace. */
  readonly traceList: <R extends TraceRow>(rows: readonly R[], below: (row: R) => ReactNode) => ReactNode;
}

/** The saved view "TraceQL": the query box and the traces with a span set */
export const TraceqlView = ({ query, range, service, theme, reload, narrow, first, onRun, onTrace, traceList }: TraceqlProps): ReactNode => {
  const box = useQueryBox({ language: "TraceQL", first, onRun });
  const load = useLoad(async (): Promise<TraceqlResult | null> => {
    if (box.run.text.trim() === "") return null;
    const result = readTraceql(await query("traceql", traceqlParams({ range, query: box.run.text, service })));
    if (result === undefined) throw new Error("The answer of the sink is not a TraceQL answer.");
    return result;
  }, [query, range.fromMs, range.toMs, service, box.run, reload], "traceql");
  const c = colorsOf(theme);
  const result = load.state === "done" ? load.data : null;
  return (
    <div data-view="traceql">
      <div style={{ color: c.muted, margin: "12px 0 8px", minHeight: "1.5em" }} role="status" data-testid="traceql-count">
        {load.state === "loading" ? "Running…" : result === null ? "" : traceqlCountText(result)}
      </div>
      <QueryBox
        box={box}
        placeholder="{ status = error }"
        examples={TRACEQL_EXAMPLES}
        failed={load.state === "failed" ? load : undefined}
        tab="TraceQL"
        problemTestId="traceql-problem"
        theme={theme}
      />
      {load.state === "done" && result === null ? <p style={{ color: c.muted, margin: "12px 0" }}>Type a TraceQL query and press Enter, or pick an example.</p> : null}
      {result === null || result.complete ? null : (
        <Alert severity="warning" title="The answer is not complete">
          The sink stopped at its limit, after {result.scannedSpans} spans and {result.scannedTraces} traces. Pick a shorter range or one service.
        </Alert>
      )}
      {result === null ? null : result.traces.length === 0 ? (
        <EmptyState variant="not-found" message="No traces match this query" hideImage={narrow}>
          Pick a longer range, or change the query.
        </EmptyState>
      ) : (
        <>
          <DownloadButtons name="traceql" table={() => traceqlTable(result.traces)} json={() => result.traces} />
          {traceList(result.traces, (row) => <SpanSet row={row} theme={theme} onOpen={(spanId) => onTrace(row.traceId, spanId)} />)}
        </>
      )}
    </div>
  );
};

interface SpanSetProps {
  readonly row: TraceqlRow;
  readonly theme: GrafanaTheme2;
  readonly onOpen: (spanId: string) => void;
}

/** The span set of one trace: the count of its matched spans, and the first of them */
const SpanSet = ({ row, theme, onOpen }: SpanSetProps): ReactNode => (
  <div data-testid="span-set" data-matched={row.matched} style={{ padding: "0 8px 6px 20px" }}>
    <span style={{ color: colorsOf(theme).muted }}>{spanSetText(row)}</span>
    <ul aria-label="Matched spans" style={{ listStyle: "none", margin: 0, padding: 0 }}>
      {row.spanSet.map((span) => (
        <SetSpan key={span.spanId} span={span} startMs={row.startMs} theme={theme} onOpen={() => onOpen(span.spanId)} />
      ))}
    </ul>
  </div>
);

interface SetSpanProps {
  readonly span: TraceqlSpanRow;
  /** The start of the trace */
  readonly startMs: number;
  readonly theme: GrafanaTheme2;
  readonly onOpen: () => void;
}

/** One matched span: its service, its name, its time in the trace, its duration and the fields of `select` */
const SetSpan = ({ span, startMs, theme, onOpen }: SetSpanProps): ReactNode => {
  const c = colorsOf(theme);
  const part: CSSProperties = { overflowWrap: "anywhere", minWidth: 0 };
  return (
    <li data-set-span={span.spanId}>
      <button
        type="button"
        onClick={onOpen}
        title={`Open span ${span.spanId} in its trace`}
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "0 12px",
          alignItems: "center",
          width: "100%",
          padding: "2px 0",
          lineHeight: "20px",
          background: "none",
          border: 0,
          cursor: "pointer",
          textAlign: "left",
          fontFamily: theme.typography.fontFamilyMonospace,
        }}
      >
        <span style={{ ...part, color: c.muted }}>{span.service}</span>
        <span style={{ ...part, color: c.link }}>{span.name}</span>
        <span style={{ color: c.muted }}>
          +{durationText(Math.max(0, span.startMs - startMs))} · {durationText(span.durationMs)}
        </span>
        {span.status === SPAN_STATUS.error ? <Badge color={"red" as BadgeColor} text="error" style={BADGE} /> : null}
        {selectedEntries(span.selected).map(([field, value]) => (
          <span key={field} data-selected={field} style={part}>
            <span style={{ color: c.muted }}>{field}=</span>
            {value}
          </span>
        ))}
      </button>
    </li>
  );
};
