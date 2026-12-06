/**
 * The traces view. It searches the traces by span name, least duration and status, and shows a bar of each duration.
 * One trace shows as a waterfall of its spans. A span opens its details: its times, its attributes and its log records.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { Alert, Badge, type BadgeColor, Button, EmptyState, Input, RadioButtonGroup } from "@grafana/ui";
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { readTrace, readTraces, SPAN_KINDS, SPAN_STATUS, TRACE_LIMIT, traceParams, waterfall, durationText, type SpanRow, type TraceRow, type WaterfallRow } from "./traces.ts";
import { severityName, type LogRow, type SinkQuery, type TimeRange } from "./model.ts";
import { colorsOf, timeText, useLoad, useWidth } from "./shared.ts";

/** The status filters of the search */
const STATUS_FILTERS = [
  { label: "All", value: -1 },
  { label: "Errors", value: SPAN_STATUS.error },
  { label: "OK", value: SPAN_STATUS.ok },
];

/** The colors of the services, by their place in the sorted list of the services of a view */
const SERVICE_COLORS = ["blue", "green", "purple", "orange", "yellow", "red", "#8ab8ff", "#73bf69"] as const;

/** This function gives the color of each service of a list: one color by its place in the sorted list. */
const serviceColors = (services: readonly string[], theme: GrafanaTheme2): ReadonlyMap<string, string> =>
  new Map([...new Set(services)].sort().map((s, i) => [s, theme.visualization.getColorByName(SERVICE_COLORS[i % SERVICE_COLORS.length] ?? "blue")]));

interface TracesProps {
  readonly query: SinkQuery;
  readonly range: TimeRange;
  readonly service: string;
  readonly theme: GrafanaTheme2;
  readonly reload: number;
  /** The open trace, or undefined for the search */
  readonly traceId: string | undefined;
  readonly onTrace: (traceId: string | undefined) => void;
  /** The span whose details are open first */
  readonly span?: string | undefined;
}

/** The traces view: the search, or the open trace */
export const TracesView = (props: TracesProps): ReactNode =>
  props.traceId === undefined ? <TraceSearch {...props} /> : <TraceDetailView {...props} traceId={props.traceId} />;

/** The search: the filters and the traces, newest first */
const TraceSearch = ({ query, range, service, theme, reload, onTrace }: TracesProps): ReactNode => {
  const [draft, setDraft] = useState({ name: "", minMs: "" });
  const [filter, setFilter] = useState({ name: "", minMs: "" });
  const [status, setStatus] = useState(-1);
  const [ref, width] = useWidth();
  const minMs = filter.minMs === "" ? undefined : Number(filter.minMs);
  const load = useLoad(
    async () => readTraces(await query("traces", traceParams({ range, service, name: filter.name, minMs, status: status < 0 ? undefined : status }))),
    [query, range.fromMs, range.toMs, service, filter.name, filter.minMs, status, reload],
  );
  const narrow = width > 0 && width < 640;
  const rows = load.state === "done" ? load.data : [];
  const longest = Math.max(1, ...rows.map((r) => r.durationMs));
  const colors = useMemo(() => serviceColors(rows.flatMap((r) => r.services), theme), [rows, theme]);
  const apply = (): void => setFilter(draft);
  const muted: CSSProperties = { color: colorsOf(theme).muted };
  return (
    <div ref={ref} data-view="traces">
      <form
        style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", margin: "12px 0" }}
        onSubmit={(event) => {
          event.preventDefault();
          apply();
        }}
      >
        <div style={{ width: narrow ? "100%" : 240 }}>
          <Input aria-label="Span name" placeholder="Span name, or a prefix with *" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.currentTarget.value })} onBlur={apply} />
        </div>
        <div style={{ width: 120 }}>
          <Input aria-label="Least duration in ms" placeholder="Min ms" type="number" min={0} value={draft.minMs} onChange={(e) => setDraft({ ...draft, minMs: e.currentTarget.value })} onBlur={apply} />
        </div>
        <RadioButtonGroup aria-label="Span status" options={STATUS_FILTERS} value={status} onChange={setStatus} size="sm" />
        <Button size="sm" type="submit" variant="secondary">
          Search
        </Button>
        <span style={muted} data-testid="trace-count">
          {load.state === "loading" ? "Loading…" : load.state === "done" ? `${rows.length} traces${rows.length >= TRACE_LIMIT ? ` (the newest ${TRACE_LIMIT})` : ""}` : ""}
        </span>
      </form>
      {load.state === "failed" ? <Alert severity="error" title="The trace search failed">{load.problem}</Alert> : null}
      {load.state === "done" && rows.length === 0 ? (
        <EmptyState variant="not-found" message="No traces in this range" hideImage={narrow}>
          Pick a longer range, another service or fewer filters.
        </EmptyState>
      ) : null}
      <ol style={{ listStyle: "none", margin: 0, padding: 0, fontSize: theme.typography.bodySmall.fontSize }} aria-label="Traces">
        {rows.map((row) => (
          <TraceLine key={row.traceId} row={row} longest={longest} theme={theme} narrow={narrow} color={colors.get(row.service) ?? colorsOf(theme).muted} onOpen={() => onTrace(row.traceId)} />
        ))}
      </ol>
    </div>
  );
};

interface TraceLineProps {
  readonly row: TraceRow;
  readonly longest: number;
  readonly theme: GrafanaTheme2;
  readonly narrow: boolean;
  readonly color: string;
  readonly onOpen: () => void;
}

/**
 * The line box of a row and of its badge. A badge of Grafana is 22 px high and a line of text is less, so a row with a
 * badge grew 8 px. With these values, the badge (16 px, its padding and its border) fills the 20 px line of its row.
 */
const ROW_LINE = "20px";
const BADGE: CSSProperties = { lineHeight: "16px" };

/** One trace of the search: the time, the root span, a bar of its duration and its counts */
const TraceLine = ({ row, longest, theme, narrow, color, onOpen }: TraceLineProps): ReactNode => {
  const c = colorsOf(theme);
  const failed = row.failed > 0;
  const grid: CSSProperties = narrow
    ? { display: "grid", gridTemplateColumns: "auto 1fr auto", gap: "2px 8px", alignItems: "center" }
    : { display: "grid", gridTemplateColumns: "110px 120px minmax(0, 1fr) 200px 150px", gap: 12, alignItems: "center" };
  return (
    <li style={{ borderBottom: `1px solid ${c.border}` }} data-trace={row.traceId} data-failed={failed ? "" : undefined}>
      <button
        type="button"
        onClick={onOpen}
        title={`Trace ${row.traceId}`}
        style={{ ...grid, width: "100%", padding: "6px 8px", lineHeight: ROW_LINE, background: "none", border: 0, borderLeft: `3px solid ${failed ? theme.visualization.getColorByName("red") : color}`, cursor: "pointer", textAlign: "left" }}
      >
        <span style={{ fontFamily: theme.typography.fontFamilyMonospace, color: c.muted }}>{timeText(row.startMs)}</span>
        {narrow ? null : <span style={{ color: c.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.service}</span>}
        <span style={{ fontFamily: theme.typography.fontFamilyMonospace, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.name}</span>
        <span style={{ display: "flex", alignItems: "center", gap: 6, ...(narrow ? { gridRow: 2, gridColumn: "1 / -1" } : {}) }}>
          <span style={{ flex: 1, height: 6, background: c.border, borderRadius: 3 }}>
            <span style={{ display: "block", height: 6, width: `${Math.max(1, (row.durationMs / longest) * 100)}%`, background: color, borderRadius: 3 }} />
          </span>
          <span style={{ fontFamily: theme.typography.fontFamilyMonospace, minWidth: 64, textAlign: "right" }}>{durationText(row.durationMs)}</span>
        </span>
        <span style={{ display: "flex", gap: 6, alignItems: "center", justifyContent: "flex-end", whiteSpace: "nowrap" }}>
          {failed ? <Badge color={"red" as BadgeColor} text={`${row.failed} failed`} style={BADGE} /> : null}
          <span style={{ color: c.muted, flex: "0 0 auto" }}>{row.spans} spans</span>
        </span>
      </button>
    </li>
  );
};

/** One trace: its header, its waterfall and the details of the open span */
const TraceDetailView = ({ query, theme, reload, traceId, onTrace, span: firstSpan }: TracesProps & { readonly traceId: string }): ReactNode => {
  const load = useLoad(async () => readTrace(await query("trace", { id: traceId })), [query, traceId, reload]);
  const [open, setOpen] = useState<string | undefined>(firstSpan);
  const [ref, width] = useWidth();
  const narrow = width > 0 && width < 640;
  const spans = load.state === "done" ? load.data.spans : [];
  const logs = load.state === "done" ? load.data.logs : [];
  const fall = useMemo(() => waterfall(spans), [spans]);
  const colors = useMemo(() => serviceColors(spans.map((s) => s.service), theme), [spans, theme]);
  const c = colorsOf(theme);
  const root = fall.rows[0]?.span;
  const failed = spans.filter((s) => s.status === SPAN_STATUS.error).length;
  return (
    <div ref={ref} data-view="trace">
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", margin: "12px 0" }}>
        <Button size="sm" variant="secondary" icon="arrow-left" onClick={() => onTrace(undefined)}>
          Traces
        </Button>
        <strong style={{ fontFamily: theme.typography.fontFamilyMonospace }}>{root?.name ?? "Trace"}</strong>
        <span style={{ color: c.muted, fontFamily: theme.typography.fontFamilyMonospace, overflowWrap: "anywhere" }}>{traceId}</span>
        {load.state === "done" ? (
          <span style={{ color: c.muted }} data-testid="trace-summary">
            {durationText(fall.durationMs)} · {spans.length} spans · {colors.size} services{failed > 0 ? ` · ${failed} failed` : ""}
          </span>
        ) : null}
      </div>
      {load.state === "loading" ? <span style={{ color: c.muted }}>Loading…</span> : null}
      {load.state === "failed" ? <Alert severity="error" title="The trace query failed">{load.problem}</Alert> : null}
      {load.state === "done" && spans.length === 0 ? (
        <EmptyState variant="not-found" message="The store has no spans of this trace" hideImage={narrow}>
          Its spans can be older than the retention of the store, or not yet exported.
        </EmptyState>
      ) : null}
      {spans.length > 0 ? (
        <div role="tree" aria-label="Span waterfall" style={{ fontSize: theme.typography.bodySmall.fontSize }}>
          <Ruler durationMs={fall.durationMs} theme={theme} narrow={narrow} />
          {fall.rows.map((row) => (
            <SpanLine
              key={row.span.spanId}
              row={row}
              theme={theme}
              narrow={narrow}
              color={colors.get(row.span.service) ?? c.muted}
              open={open === row.span.spanId}
              onToggle={() => setOpen(open === row.span.spanId ? undefined : row.span.spanId)}
              logs={logs.filter((l) => l.spanId === row.span.spanId)}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
};

/** The time axis over the waterfall: 0, a quarter, a half, three quarters and the end of the trace */
const Ruler = ({ durationMs, theme, narrow }: { readonly durationMs: number; readonly theme: GrafanaTheme2; readonly narrow: boolean }): ReactNode => {
  const c = colorsOf(theme);
  return (
    <div style={{ display: "grid", gridTemplateColumns: narrow ? "1fr" : "minmax(0, 2fr) minmax(0, 3fr)", gap: 8, color: c.muted, borderBottom: `1px solid ${c.border}`, padding: "2px 8px" }}>
      {narrow ? null : <span>Span</span>}
      <span style={{ display: "flex", justifyContent: "space-between", fontFamily: theme.typography.fontFamilyMonospace }}>
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <span key={f}>{durationText(durationMs * f)}</span>
        ))}
      </span>
    </div>
  );
};

interface SpanLineProps {
  readonly row: WaterfallRow;
  readonly theme: GrafanaTheme2;
  readonly narrow: boolean;
  readonly color: string;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly logs: readonly LogRow[];
}

/** One span of the waterfall: its name under its parent, its bar on the time axis, and its details when it is open */
const SpanLine = ({ row, theme, narrow, color, open, onToggle, logs }: SpanLineProps): ReactNode => {
  const c = colorsOf(theme);
  const { span } = row;
  const failed = span.status === SPAN_STATUS.error;
  const indent = Math.min(row.depth, 12) * (narrow ? 8 : 14);
  return (
    <div role="treeitem" aria-level={row.depth + 1} aria-expanded={open} aria-selected={open} data-span={span.spanId} style={{ borderBottom: `1px solid ${c.border}` }}>
      <button
        type="button"
        onClick={onToggle}
        style={{
          display: "grid",
          gridTemplateColumns: narrow ? "1fr" : "minmax(0, 2fr) minmax(0, 3fr)",
          gap: narrow ? 2 : 8,
          alignItems: "center",
          width: "100%",
          padding: "4px 8px",
          lineHeight: ROW_LINE,
          background: open ? c.border : "none",
          border: 0,
          cursor: "pointer",
          textAlign: "left",
        }}
      >
        <span style={{ paddingLeft: indent, display: "flex", gap: 6, alignItems: "center", overflow: "hidden", whiteSpace: "nowrap" }}>
          <span style={{ width: 8, height: 8, borderRadius: 4, background: color, flex: "0 0 auto" }} />
          <span style={{ color: c.muted }}>{span.service}</span>
          <span style={{ fontFamily: theme.typography.fontFamilyMonospace, overflow: "hidden", textOverflow: "ellipsis" }}>{span.name}</span>
          {row.orphan ? <span style={{ color: c.muted }}>(no parent)</span> : null}
          {failed ? <Badge color={"red" as BadgeColor} text="error" style={BADGE} /> : null}
          {/* The duration stays in the name column, so no label of a bar can go past an edge of the screen. */}
          <span style={{ marginLeft: "auto", paddingLeft: 8, flex: "0 0 auto", color: c.muted, fontFamily: theme.typography.fontFamilyMonospace }}>{durationText(span.durationMs)}</span>
        </span>
        <span style={{ position: "relative", height: 14 }}>
          <span
            style={{
              position: "absolute",
              left: `${row.left * 100}%`,
              width: `max(2px, ${row.width * 100}%)`,
              top: 3,
              height: 8,
              borderRadius: 2,
              background: failed ? theme.visualization.getColorByName("red") : color,
            }}
          />
        </span>
      </button>
      {open ? <SpanDetails span={span} offsetMs={row.offsetMs} theme={theme} narrow={narrow} logs={logs} /> : null}
    </div>
  );
};

/** The details of one span: its times and ids, its attributes and its log records */
const SpanDetails = ({ span, offsetMs, theme, narrow, logs }: { readonly span: SpanRow; readonly offsetMs: number; readonly theme: GrafanaTheme2; readonly narrow: boolean; readonly logs: readonly LogRow[] }): ReactNode => {
  const c = colorsOf(theme);
  const facts: readonly (readonly [string, string])[] = [
    ["Service", span.service],
    ["Kind", span.kind === null ? "?" : (SPAN_KINDS[span.kind] ?? String(span.kind))],
    ["Status", span.status === SPAN_STATUS.error ? "error" : span.status === SPAN_STATUS.ok ? "ok" : "unset"],
    ["Start", `${timeText(span.startMs)} (+${durationText(offsetMs)})`],
    ["Duration", durationText(span.durationMs)],
    ["Span id", span.spanId],
    ["Parent id", span.parentId ?? "none"],
  ];
  const attributes = Object.entries(span.attributes).sort(([a], [b]) => a.localeCompare(b));
  // A narrow screen puts each key over its value, so a long key such as http.response.status_code is not cut in a word.
  const pairs = [...facts, ...attributes.map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)] as const)];
  return (
    <div data-testid="span-details" style={{ padding: "8px 8px 12px", display: "grid", gap: 8 }}>
      <dl style={{ display: "grid", gridTemplateColumns: narrow ? "minmax(0, 1fr)" : "minmax(0, 35%) minmax(0, 1fr)", gap: narrow ? "0 8px" : "2px 8px", margin: 0 }}>
        {pairs.map(([k, v]) => (
          <div key={k} style={{ display: "contents" }}>
            <dt style={{ color: c.muted, overflowWrap: "break-word", paddingTop: narrow ? 4 : 0 }}>{k}</dt>
            <dd style={{ margin: 0, fontFamily: theme.typography.fontFamilyMonospace, overflowWrap: "anywhere" }}>{v}</dd>
          </div>
        ))}
      </dl>
      {logs.length > 0 ? (
        <ol aria-label="Log records of the span" style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {logs.map((log, i) => (
            <li key={`${log.timeMs}-${i}`} style={{ display: "flex", gap: 8, padding: "2px 8px", fontFamily: theme.typography.fontFamilyMonospace }}>
              <span style={{ color: c.muted }}>{timeText(log.timeMs)}</span>
              <span>{severityName(log.severity)}</span>
              <span style={{ overflowWrap: "anywhere" }}>{log.body}</span>
            </li>
          ))}
        </ol>
      ) : (
        <span style={{ color: c.muted }}>No log records of this span.</span>
      )}
    </div>
  );
};
