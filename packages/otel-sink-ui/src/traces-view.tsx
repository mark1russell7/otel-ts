/**
 * The traces view. It searches the traces by span name, least duration and status, and shows a bar of each duration.
 * A person menu shows when the traces carry persons (`enduser.id`): it keeps the traces of one person, for example the errors of one reader.
 * One trace shows as a waterfall of its spans, with a mark at each event of a span. A span opens its details: its times,
 * its attributes, its resource, its events, its links and its log records. A link opens the trace that it names, and the
 * trace view lists the spans of other traces that link to it. A span that another trace continues expands in place, and
 * the switch "Stitched" expands each one. The saved view "TraceQL" shows the traces of a query,
 * the saved view "Shape" shows the daily checks of the shape, and the saved view "Service graph" shows the calls between the services.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { Badge, type BadgeColor, Button, Combobox, EmptyState, Input, RadioButtonGroup, Tooltip } from "@grafana/ui";
import { useCallback, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  durationText,
  eventPlace,
  linkedTraces,
  linkTarget,
  personChoices,
  personText,
  readTrace,
  queryTracePage,
  TRACE_LIMIT,
  shortId,
  SPAN_KINDS,
  SPAN_STATUS,
  waterfall,
  type LinkedBy,
  type OpenTrace,
  type SpanEvent,
  type SpanRow,
  type TraceRow,
} from "./traces.ts";
import { attributeEntries, countText, scopeText, type LogRow, type SavedView, type SinkQuery, type TimeRange } from "./model.ts";
import { DetailHeading, LinkTo, Pairs, RecordBlocks, RelatedButtons, SpanLogs, type Pair } from "./details.tsx";
import { spanFields } from "./data-links.ts";
import { WithLinks } from "./data-links-view.tsx";
import { colorsOf, useTimeText, useLoad, usePages, useWidth, type Load } from "./shared.ts";
import { callerOf, callSpans, isExpanded, junctionText, readStitched, spanKey, stitchedWaterfall, toggled, type Expanded, type Junction, type Stitched, type StitchedRow } from "./stitch.ts";
import { openTraceAction } from "./telemetry.ts";
import { OlderButton } from "./older-button.tsx";
import { CoverageView } from "./coverage-view.tsx";
import { DownloadButtons } from "./download-buttons.tsx";
import { spanTable, traceTable } from "./download.ts";
import { ServiceGraphPanel } from "./service-graph-view.tsx";
import { spanFlameLink, spanLogsLink, spanSignalLink, traceLogsLink } from "./correlations.ts";
import type { ViewLink } from "./link.ts";
import { VirtualList } from "./virtual-list.tsx";
import { ShapeView } from "./shape-view.tsx";
import { TraceqlView } from "./traceql-view.tsx";
import { LoadProblem } from "./too-old-view.tsx";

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
  /** The clock of the age of the record of the shape checks. The default is `Date.now`. */
  readonly now?: (() => number) | undefined;
  /** The saved view. The page keeps it while a trace is open. */
  readonly saved: SavedView;
  readonly onSaved: (saved: SavedView) => void;
  /** The TraceQL query that the view "TraceQL" runs first, when it is given */
  readonly traceql?: string | undefined;
  /** This function gets each TraceQL query that runs, so the page keeps it while a trace is open */
  readonly onTraceql: (text: string) => void;
  /** The open trace, or undefined for the search */
  readonly traceId: string | undefined;
  /** This function opens a trace, with the details of one of its spans when `spanId` is given, or the search for undefined. */
  readonly onTrace: (traceId: string | undefined, spanId?: string) => void;
  /** The span whose details are open first */
  readonly span?: string | undefined;
  /** This function opens the view of a link: the logs, the metrics or the profiles of a trace or a span */
  readonly onOpen?: ((link: ViewLink) => void) | undefined;
}

const SAVED_VIEWS: { readonly label: string; readonly value: SavedView }[] = [
  { label: "Search", value: "search" },
  { label: "TraceQL", value: "traceql" },
  { label: "Shape", value: "shape" },
  { label: "Coverage", value: "coverage" },
  { label: "Service graph", value: "service-graph" },
];

/** The traces view: the search, or the open trace */
export const TracesView = (props: TracesProps): ReactNode =>
  props.traceId === undefined ? <TraceSearch {...props} /> : <TraceDetailView key={props.traceId} {...props} traceId={props.traceId} />;

/** The traces view with no open trace: the switch of the saved views, and the selected one */
const TraceSearch = (props: TracesProps): ReactNode => {
  const { saved, theme } = props;
  // The open of a trace from a row of a list is a link open with its own span.
  const fromList = (traceId: string | undefined, spanId?: string): void => {
    if (traceId !== undefined) openTraceAction("list", traceId, spanId);
    props.onTrace(traceId, spanId);
  };
  const [ref, width] = useWidth();
  const narrow = width > 0 && width < 640;
  return (
    <div ref={ref}>
      <div style={{ marginTop: 12 }}>
        <RadioButtonGroup aria-label="Saved view" options={SAVED_VIEWS} value={saved} onChange={props.onSaved} size="sm" />
      </div>
      {saved === "service-graph" ? (
        <ServiceGraphPanel query={props.query} range={props.range} service={props.service} theme={theme} reload={props.reload} narrow={narrow} />
      ) : saved === "shape" ? (
        <ShapeView query={props.query} theme={theme} reload={props.reload} now={props.now ?? Date.now} narrow={narrow} />
      ) : saved === "coverage" ? (
        <CoverageView query={props.query} theme={theme} reload={props.reload} now={props.now ?? Date.now} narrow={narrow} />
      ) : saved === "traceql" ? (
        <TraceqlView
          query={props.query}
          range={props.range}
          service={props.service}
          theme={theme}
          reload={props.reload}
          narrow={narrow}
          first={props.traceql}
          onRun={props.onTraceql}
          onTrace={fromList}
          traceList={(rows, below) => <TraceRows rows={rows} theme={theme} narrow={narrow} onTrace={fromList} below={below} />}
        />
      ) : (
        <TraceList {...props} onTrace={fromList} narrow={narrow} />
      )}
    </div>
  );
};

/** The search of the traces: the filters and the traces, newest first */
const TraceList = ({ query, range, service, theme, reload, onTrace, narrow }: TracesProps & { readonly narrow: boolean }): ReactNode => {
  const [draft, setDraft] = useState({ name: "", minMs: "" });
  const [filter, setFilter] = useState({ name: "", minMs: "" });
  const [status, setStatus] = useState(-1);
  const [person, setPerson] = useState("");
  const minMs = filter.minMs === "" ? undefined : Number(filter.minMs);
  // A page of the newest traces first, then an older page at each "Load older traces"
  const pages = usePages(
    (cursor) => queryTracePage(query, { range, service, name: filter.name, minMs, status: status < 0 ? undefined : status, enduser: person }, cursor),
    [query, range.fromMs, range.toMs, service, filter.name, filter.minMs, status, person, reload],
    "trace list",
  );
  const load = pages.load;
  const rows = pages.rows;
  // The menu keeps each person that a search found, so a pick does not empty the list of the other persons.
  const known = useRef<readonly string[]>([]);
  const persons = useMemo(() => (known.current = personChoices(known.current, rows)), [rows]);
  const personOptions = useMemo(() => [{ label: "All persons", value: "" }, ...persons.map((id) => ({ label: id, value: id }))], [persons]);
  const apply = (): void => setFilter(draft);
  const muted: CSSProperties = { color: colorsOf(theme).muted };
  return (
    <div data-view="traces">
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
        {persons.length > 0 || person !== "" ? (
          <div style={{ width: narrow ? "100%" : 180 }} data-testid="person-menu">
            <Combobox aria-label="Person" options={personOptions} value={person} onChange={(option) => setPerson(option.value)} />
          </div>
        ) : null}
        <Button size="sm" type="submit" variant="secondary">
          Search
        </Button>
        <span style={muted} data-testid="trace-count">
          {load.state === "loading" ? "Loading…" : load.state === "done" ? countText(rows.length, pages.total, "traces", TRACE_LIMIT) : ""}
        </span>
      </form>
      {load.state === "failed" ? <LoadProblem tab="Traces" title="The trace search failed" load={load} theme={theme} /> : null}
      {load.state === "done" && rows.length === 0 ? (
        <EmptyState variant="not-found" message="No traces in this range" hideImage={narrow}>
          Pick a longer range, another service or fewer filters.
        </EmptyState>
      ) : null}
      {rows.length > 0 ? <DownloadButtons name="traces" table={() => traceTable(rows)} json={() => rows} /> : null}
      {/* The list loads the next page near its end. After a failed load, only the button tries again. */}
      <TraceRows rows={rows} theme={theme} narrow={narrow} onTrace={onTrace} onMore={pages.older.state === "idle" ? pages.loadOlder : undefined} />
      <OlderButton pages={pages} noun="traces" />
    </div>
  );
};

interface TraceRowsProps<R extends TraceRow> {
  readonly rows: readonly R[];
  readonly theme: GrafanaTheme2;
  readonly narrow: boolean;
  readonly onTrace: (traceId: string) => void;
  /** This function gives the part under the line of a trace, for example its matched spans */
  readonly below?: ((row: R) => ReactNode) | undefined;
  /** This function loads the next page of the traces. The list calls it near its end. */
  readonly onMore?: (() => void) | undefined;
}

/** The height estimate of a trace line before its first render, in px: the row of 20 px, its padding and its border. A narrow line has a second row. */
const TRACE_ROW_ESTIMATE = 33;
const NARROW_TRACE_ROW_ESTIMATE = 56;

/** The key object of a line: its row. A new page keeps the rows of the pages before, so their heights stay. */
const rowKey = (row: TraceRow): object => row;

/**
 * The list of traces of the search and of a TraceQL query. The bars of the durations have one scale. The list is a
 * virtual list: the page has only the lines near the scroll place, so many pages of traces stay fast.
 */
const TraceRows = <R extends TraceRow>({ rows, theme, narrow, onTrace, below, onMore }: TraceRowsProps<R>): ReactNode => {
  const longest = Math.max(1, ...rows.map((r) => r.durationMs));
  const colors = useMemo(() => serviceColors(rows.flatMap((r) => r.services), theme), [rows, theme]);
  return (
    <VirtualList
      items={rows}
      keyOf={rowKey}
      label="Traces"
      style={{ listStyle: "none", margin: 0, padding: 0, fontSize: theme.typography.bodySmall.fontSize }}
      estimate={narrow ? NARROW_TRACE_ROW_ESTIMATE : TRACE_ROW_ESTIMATE}
      layout={narrow}
      onNearEnd={onMore}
      render={(row, i) => (
        <TraceLine key={row.traceId} row={row} position={i + 1} setSize={rows.length} longest={longest} theme={theme} narrow={narrow} color={colors.get(row.service) ?? colorsOf(theme).muted} onOpen={() => onTrace(row.traceId)}>
          {below?.(row)}
        </TraceLine>
      )}
    />
  );
};

interface TraceLineProps {
  readonly row: TraceRow;
  readonly longest: number;
  readonly theme: GrafanaTheme2;
  readonly narrow: boolean;
  readonly color: string;
  readonly onOpen: () => void;
  /** The place of the line in the list, from 1, and the count of the lines. A screen reader reads them, because the list renders only some lines. */
  readonly position: number;
  readonly setSize: number;
  /** The part under the line */
  readonly children?: ReactNode;
}

/**
 * The line box of a row and of its badge. A badge of Grafana is 22 px high and a line of text is less, so a row with a
 * badge grew 8 px. With these values, the badge (16 px, its padding and its border) fills the 20 px line of its row.
 */
const ROW_LINE = "20px";
const BADGE: CSSProperties = { lineHeight: "16px" };

/** One trace of the search: the time, the root span, a bar of its duration and its counts */
const TraceLine = ({ row, position, setSize, longest, theme, narrow, color, onOpen, children }: TraceLineProps): ReactNode => {
  const at = useTimeText();
  const c = colorsOf(theme);
  const failed = row.failed > 0;
  const grid: CSSProperties = narrow
    ? { display: "grid", gridTemplateColumns: "auto 1fr auto", gap: "2px 8px", alignItems: "center" }
    : { display: "grid", gridTemplateColumns: "110px 120px minmax(0, 1fr) 200px 150px", gap: 12, alignItems: "center" };
  return (
    <li aria-posinset={position} aria-setsize={setSize} style={{ borderBottom: `1px solid ${c.border}` }} data-trace={row.traceId} data-failed={failed ? "" : undefined}>
      <button
        type="button"
        onClick={onOpen}
        title={`Trace ${row.traceId}`}
        style={{ ...grid, width: "100%", padding: "6px 8px", lineHeight: ROW_LINE, background: "none", border: 0, borderLeft: `3px solid ${failed ? theme.visualization.getColorByName("red") : color}`, cursor: "pointer", textAlign: "left" }}
      >
        <span style={{ fontFamily: theme.typography.fontFamilyMonospace, color: c.muted }}>{at(row.startMs)}</span>
        {narrow ? null : <span style={{ color: c.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.service}</span>}
        <span style={{ fontFamily: theme.typography.fontFamilyMonospace, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.name}</span>
        <span style={{ display: "flex", alignItems: "center", gap: 6, ...(narrow ? { gridRow: 2, gridColumn: "1 / -1" } : {}) }}>
          <span style={{ flex: 1, height: 6, background: c.border, borderRadius: 3 }}>
            <span style={{ display: "block", height: 6, width: `${Math.max(1, (row.durationMs / longest) * 100)}%`, background: color, borderRadius: 3 }} />
          </span>
          <span style={{ fontFamily: theme.typography.fontFamilyMonospace, minWidth: 64, textAlign: "right" }}>{durationText(row.durationMs)}</span>
        </span>
        <span style={{ display: "flex", gap: 6, alignItems: "center", justifyContent: "flex-end", whiteSpace: "nowrap" }}>
          {row.endusers.length > 0 ? (
            <span style={{ color: c.muted, overflow: "hidden", textOverflow: "ellipsis" }} title={`Person: ${row.endusers.join(", ")}`} data-persons={row.endusers.join(" ")}>
              {personText(row.endusers)}
            </span>
          ) : null}
          {failed ? <Badge color={"red" as BadgeColor} text={`${row.failed} failed`} style={BADGE} /> : null}
          <span style={{ color: c.muted, flex: "0 0 auto" }}>{row.spans} spans</span>
        </span>
      </button>
      {children}
    </li>
  );
};

/** No answer of the store yet: no trace is known */
const NO_CHECKS: ReadonlyMap<string, boolean> = new Map();

/** No span is expanded: each trace is on its own */
const SPLIT: Expanded = new Set();

const STITCH_CHOICES: { readonly label: string; readonly value: "split" | "stitched"; readonly description: string }[] = [
  { label: "Split", value: "split", description: "Only the spans of this trace" },
  { label: "Stitched", value: "stitched", description: "The spans of this trace, with each trace that continues its work in place" },
];

interface StitchedLoadProps {
  readonly query: SinkQuery;
  readonly traceId: string;
  readonly reload: number;
  readonly children: (load: Load<Stitched>) => ReactNode;
}

/** The read of the stitched trace. The view mounts it at the first expand, so a view of one trace makes no such read. */
const StitchedLoad = ({ query, traceId, reload, children }: StitchedLoadProps): ReactNode =>
  children(useLoad(async () => readStitched(await query("trace/stitched", { id: traceId })), [query, traceId, reload], "stitched trace"));

/**
 * One trace: its header, its waterfall, the details of the open span and the links into the trace. A span that another
 * trace continues has a button that expands that trace in place.
 */
const TraceDetailView = ({ query, theme, reload, traceId, onTrace, span: firstSpan, onOpen }: TracesProps & { readonly traceId: string }): ReactNode => {
  const load = useLoad(async () => readTrace(await query("trace", { id: traceId })), [query, traceId, reload], "trace");
  const [open, setOpen] = useState<string | undefined>(firstSpan === undefined ? undefined : spanKey({ traceId, spanId: firstSpan }));
  const [expanded, setExpanded] = useState<Expanded>(SPLIT);
  // The first expand reads the stitched trace. The view then keeps the answer.
  const [stitching, setStitching] = useState(false);
  const [ref, width] = useWidth();
  const narrow = width > 0 && width < 640;
  const spans = load.state === "done" ? load.data.spans : [];
  const logs = load.state === "done" ? load.data.logs : [];
  const linkedBy = load.state === "done" ? load.data.linkedBy : [];
  const fall = useMemo(() => waterfall(spans), [spans]);
  const services = useMemo(() => new Set(spans.map((s) => s.service)), [spans]);
  const calls = useMemo(() => callSpans({ spans, linkedBy }, traceId), [spans, linkedBy, traceId]);
  const own: Stitched = useMemo(() => ({ traces: [{ traceId, depth: 0, spans, logs }], junctions: [], truncated: false }), [traceId, spans, logs]);
  const here: OpenTrace = useMemo(() => ({ traceId, spanIds: new Set(spans.map((s) => s.spanId)) }), [traceId, spans]);
  // The view asks the store for each other trace that a link names, so a link to a trace that it does not have is text.
  const others = useMemo(() => linkedTraces(spans, traceId), [spans, traceId]);
  const checks = useLoad(async () => {
    const answers = await Promise.all(others.map(async (id) => [id, await query("trace", { id }).then((a) => readTrace(a).spans.length > 0, () => undefined)] as const));
    return new Map(answers.flatMap(([id, known]) => (known === undefined ? [] : [[id, known] as const])));
  }, [query, others.join(","), reload], "trace link checks");
  const stored = checks.state === "done" ? checks.data : NO_CHECKS;
  const c = colorsOf(theme);
  const root = fall.rows[0]?.span;
  const failed = spans.filter((s) => s.status === SPAN_STATUS.error).length;
  const caller = callerOf(spans);
  const callerStored = caller !== undefined && linkTarget(caller.traceId, caller.spanId, here, stored) === "trace";
  const expand = useCallback((next: Expanded): void => {
    setStitching(true);
    setExpanded(next);
  }, []);
  const startMs = spans.length === 0 ? 0 : Math.min(...spans.map((s) => s.startMs));
  /** This function opens the target of a link: a span of this trace in place, or another trace with its span open. */
  const follow = (toTrace: string, toSpan: string): void => {
    if (toTrace.toLowerCase() !== traceId.toLowerCase()) {
      openTraceAction("span", toTrace.toLowerCase(), toSpan);
      return onTrace(toTrace.toLowerCase(), toSpan);
    }
    setOpen(spanKey({ traceId, spanId: toSpan }));
    requestAnimationFrame(() => {
      const line = ref.current?.querySelector<HTMLElement>(`[data-span="${CSS.escape(toSpan)}"]`);
      line?.scrollIntoView({ block: "nearest" });
      line?.querySelector<HTMLElement>("button")?.focus();
    });
  };
  const tree = (stitched?: Load<Stitched>): ReactNode => (
    <TraceTree
      own={own}
      stitched={stitched}
      calls={calls}
      expanded={expanded}
      onExpand={expand}
      theme={theme}
      narrow={narrow}
      open={open}
      onOpenSpan={setOpen}
      here={here}
      stored={stored}
      onFollow={follow}
      onOpen={onOpen}
    />
  );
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
            {durationText(fall.durationMs)} · {spans.length} spans · {services.size} services{failed > 0 ? ` · ${failed} failed` : ""}
            {linkedBy.length > 0 ? ` · linked by ${linkedBy.length}` : ""}
          </span>
        ) : null}
        {onOpen !== undefined && spans.length > 0 ? (
          <Button size="sm" variant="secondary" icon="align-left" onClick={() => onOpen(traceLogsLink({ traceId, startMs, durationMs: fall.durationMs }))} title="The log records of this trace, of each service">
            Logs
          </Button>
        ) : null}
        {caller !== undefined && callerStored ? (
          <Button size="sm" variant="secondary" icon="arrow-up" onClick={() => follow(caller.traceId, caller.spanId)} title={`The trace ${caller.traceId} started this one`}>
            Caller
          </Button>
        ) : null}
        {calls.size > 0 ? (
          <RadioButtonGroup
            size="sm"
            aria-label="The traces of this work"
            options={STITCH_CHOICES}
            value={expanded === "all" ? "stitched" : expanded.size === 0 ? "split" : undefined}
            onChange={(value) => expand(value === "stitched" ? "all" : SPLIT)}
          />
        ) : null}
      </div>
      {load.state === "loading" ? <span style={{ color: c.muted }}>Loading…</span> : null}
      {load.state === "failed" ? <LoadProblem tab="Trace" title="The trace query failed" load={load} theme={theme} /> : null}
      {load.state === "done" && spans.length === 0 ? (
        <EmptyState variant="not-found" message="The store has no spans of this trace" hideImage={narrow}>
          Its spans can be older than the retention of the store, or not yet exported.
        </EmptyState>
      ) : null}
      {load.state === "done" && spans.length > 0 ? <DownloadButtons name="trace" table={() => spanTable(spans)} json={() => load.data} /> : null}
      {spans.length === 0 ? null : stitching ? (
        <StitchedLoad query={query} traceId={traceId} reload={reload}>
          {tree}
        </StitchedLoad>
      ) : (
        tree()
      )}
      {linkedBy.length > 0 ? <LinkedByList linkedBy={linkedBy} spans={spans} here={here} theme={theme} onFollow={follow} /> : null}
    </div>
  );
};

interface TraceTreeProps extends LinkProps {
  /** The open trace alone, as the route `trace` gives it */
  readonly own: Stitched;
  /** The read of the stitched trace, or undefined before the first expand */
  readonly stitched: Load<Stitched> | undefined;
  /** The keys of the spans of the open trace that another trace continues */
  readonly calls: ReadonlySet<string>;
  readonly expanded: Expanded;
  readonly onExpand: (expanded: Expanded) => void;
  readonly theme: GrafanaTheme2;
  readonly narrow: boolean;
  /** The key of the span with its details open */
  readonly open: string | undefined;
  readonly onOpenSpan: (key: string | undefined) => void;
  readonly onOpen?: ((link: ViewLink) => void) | undefined;
}

/**
 * The waterfall of the open trace, with each expanded trace under its span. Before the answer of the stitched read, and
 * after a read that failed, it shows the open trace alone.
 */
const TraceTree = ({ own, stitched, calls, expanded, onExpand, theme, narrow, open, onOpenSpan, here, stored, onFollow, onOpen }: TraceTreeProps): ReactNode => {
  const read = stitched?.state === "done" && stitched.data.traces.length > 0 ? stitched.data : undefined;
  const shown = read ?? own;
  const fall = useMemo(() => stitchedWaterfall(shown, expanded), [shown, expanded]);
  const colors = useMemo(() => serviceColors(fall.rows.map((row) => row.span.service), theme), [fall, theme]);
  const logs = useMemo(() => new Map(shown.traces.map((trace) => [trace.traceId.toLowerCase(), trace.logs])), [shown]);
  const known = useMemo(() => new Map([...stored, ...(read?.traces ?? []).map((trace) => [trace.traceId.toLowerCase(), true] as const)]), [stored, read]);
  const c = colorsOf(theme);
  const every = (): string[] => [...calls, ...fall.rows.filter((row) => row.junctions.length > 0).map((row) => spanKey(row.span))];
  return (
    <>
      {stitched?.state === "failed" ? <LoadProblem tab="Stitched trace" title="The read of the stitched trace failed" load={stitched} theme={theme} /> : null}
      {fall.traces > 1 || (read?.truncated === true && expanded !== SPLIT) ? (
        <div role="status" data-testid="stitched-summary" style={{ color: c.muted, margin: "0 0 8px", fontSize: theme.typography.bodySmall.fontSize }}>
          {fall.traces} traces · {fall.rows.length} spans · {durationText(fall.durationMs)}
          {read?.truncated === true ? " · The sink stopped at a limit, so some traces are not here." : ""}
        </div>
      ) : null}
      <div role="tree" aria-label="Span waterfall" style={{ fontSize: theme.typography.bodySmall.fontSize }}>
        <Ruler durationMs={fall.durationMs} theme={theme} narrow={narrow} />
        {fall.rows.map((row) => {
          const key = spanKey(row.span);
          return (
            <SpanLine
              key={key}
              row={row}
              theme={theme}
              narrow={narrow}
              color={colors.get(row.span.service) ?? c.muted}
              open={open === key}
              onToggle={() => onOpenSpan(open === key ? undefined : key)}
              onShow={() => onOpenSpan(key)}
              logs={(logs.get(row.span.traceId.toLowerCase()) ?? []).filter((l) => l.spanId === row.span.spanId)}
              here={here}
              stored={known}
              onFollow={onFollow}
              onOpen={onOpen}
            >
              {calls.has(key) || row.junctions.length > 0 ? (
                <JunctionLine
                  junctions={row.junctions}
                  state={stitched?.state}
                  expanded={isExpanded(expanded, key)}
                  onToggle={() => onExpand(toggled(expanded, key, every()))}
                  onFollow={onFollow}
                  indent={indentOf(row.depth + 1, narrow)}
                  theme={theme}
                />
              ) : null}
            </SpanLine>
          );
        })}
      </div>
    </>
  );
};

/** The indent of a row of the waterfall in px, from its depth. The depth 12 has the most indent. */
const indentOf = (depth: number, narrow: boolean): number => Math.min(depth, 12) * (narrow ? 8 : 14);

interface JunctionLineProps {
  /** The junctions at the span. It is empty before the answer of the stitched read. */
  readonly junctions: readonly Junction[];
  /** The state of the stitched read, or undefined before the first expand */
  readonly state: Load<Stitched>["state"] | undefined;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly onFollow: (traceId: string, spanId: string) => void;
  readonly indent: number;
  readonly theme: GrafanaTheme2;
}

/**
 * The line under a span that another trace continues. It has the button that expands that trace in place, a link to each
 * trace, and the reason of each trace that cannot show. A trace that the reader does not see shows as a closed call.
 */
const JunctionLine = ({ junctions, state, expanded, onToggle, onFollow, indent, theme }: JunctionLineProps): ReactNode => {
  const c = colorsOf(theme);
  const count = junctions.filter((junction) => junction.state === "open").length;
  const what = count > 1 ? `the ${count} traces of this call` : "the trace of this call";
  // After the answer, a span with no open trace has nothing to expand.
  const canExpand = state !== "done" || count > 0;
  return (
    <div data-testid="junction" style={{ display: "flex", flexWrap: "wrap", gap: "0 12px", alignItems: "center", padding: "0 8px 4px", paddingLeft: 8 + indent, color: c.muted }}>
      {canExpand ? (
        <Button size="sm" fill="text" variant="secondary" icon={expanded ? "angle-down" : "angle-right"} aria-expanded={expanded} onClick={onToggle}>
          {expanded ? `Hide ${what}` : `Show ${what}`}
        </Button>
      ) : null}
      {expanded && state === "loading" ? <span>Loading…</span> : null}
      {state === "done" && junctions.length === 0 ? <span>No other trace continues this span.</span> : null}
      {junctions.map(({ to, state: end }) => (
        <span key={spanKey(to)} data-junction={end} style={{ display: "flex", gap: 6, alignItems: "center" }}>
          {junctionText(end)}
          {end === "closed" || end === "missing" ? null : (
            <LinkTo target="trace" theme={theme} onOpen={() => onFollow(to.traceId, to.spanId)} title={`Trace ${to.traceId}`}>
              trace {shortId(to.traceId)}
            </LinkTo>
          )}
        </span>
      ))}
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

/** The links of the details: the open trace, the answers of the store, and the function that opens a target */
interface LinkProps {
  readonly here: OpenTrace;
  readonly stored: ReadonlyMap<string, boolean>;
  readonly onFollow: (traceId: string, spanId: string) => void;
}

interface SpanLineProps extends LinkProps {
  readonly row: StitchedRow;
  readonly theme: GrafanaTheme2;
  readonly narrow: boolean;
  readonly color: string;
  readonly open: boolean;
  readonly onToggle: () => void;
  /** This function opens the details of the span, and does not close them */
  readonly onShow: () => void;
  readonly logs: readonly LogRow[];
  readonly onOpen?: ((link: ViewLink) => void) | undefined;
  /** The line of the traces that continue the span, between the span and its details */
  readonly children?: ReactNode;
}

/** The most event marks on the bar of one span. The details list each event. */
const MARK_LIMIT = 20;

/** The text of an event: its name and its time from the start of its span */
const eventText = (event: SpanEvent, span: SpanRow): string => `${event.name || "event"} at +${durationText(Math.max(0, event.timeMs - span.startMs))}`;

/**
 * One span of the waterfall: its name under its parent, its bar on the time axis with a mark at each event, and its
 * details when it is open. The name is the button that opens the details. Each mark is a button too: a pointer or the
 * focus shows its name and time, and a press opens the details with the list of the events.
 */
const SpanLine = ({ row, theme, narrow, color, open, onToggle, onShow, logs, here, stored, onFollow, onOpen, children }: SpanLineProps): ReactNode => {
  const c = colorsOf(theme);
  const { span } = row;
  const failed = span.status === SPAN_STATUS.error;
  const indent = indentOf(row.depth, narrow);
  return (
    <div role="treeitem" aria-level={row.depth + 1} aria-expanded={open} aria-selected={open} data-span={span.spanId} data-trace-id={span.traceId} style={{ borderBottom: `1px solid ${c.border}` }}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: narrow ? "1fr" : "minmax(0, 2fr) minmax(0, 3fr)",
          gap: narrow ? 2 : 8,
          alignItems: "center",
          padding: "4px 8px",
          lineHeight: ROW_LINE,
          background: open ? c.border : "none",
        }}
      >
        <button
          type="button"
          onClick={onToggle}
          style={{ paddingLeft: indent, display: "flex", gap: 6, alignItems: "center", overflow: "hidden", whiteSpace: "nowrap", minWidth: 0, width: "100%", paddingTop: 0, paddingBottom: 0, paddingRight: 0, background: "none", border: 0, cursor: "pointer", textAlign: "left", lineHeight: ROW_LINE }}
        >
          <span style={{ width: 8, height: 8, borderRadius: 4, background: color, flex: "0 0 auto" }} />
          <span style={{ color: c.muted }}>{span.service}</span>
          <span style={{ fontFamily: theme.typography.fontFamilyMonospace, overflow: "hidden", textOverflow: "ellipsis" }}>{span.name}</span>
          {row.orphan ? <span style={{ color: c.muted }}>(no parent)</span> : null}
          {failed ? <Badge color={"red" as BadgeColor} text="error" style={BADGE} /> : null}
          {/* The duration stays in the name column, so no label of a bar can go past an edge of the screen. */}
          <span style={{ marginLeft: "auto", paddingLeft: 8, flex: "0 0 auto", color: c.muted, fontFamily: theme.typography.fontFamilyMonospace }}>{durationText(span.durationMs)}</span>
        </button>
        {/* A press on the bar also opens the details. The keyboard uses the button of the name. */}
        <span style={{ position: "relative", height: 14, cursor: "pointer" }} onClick={onToggle}>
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
          {span.events.slice(0, MARK_LIMIT).map((event, i) => (
            <Tooltip key={`${event.timeMs}-${i}`} content={eventText(event, span)} placement="top">
              <button
                type="button"
                data-event-mark=""
                aria-label={`Event ${eventText(event, span)}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onShow();
                }}
                style={{
                  position: "absolute",
                  left: `calc(${(row.left + eventPlace(span, event.timeMs) * row.width) * 100}% - 5px)`,
                  top: 0,
                  width: 10,
                  height: 14,
                  padding: 0,
                  border: 0,
                  background: "none",
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <span aria-hidden="true" style={{ width: 7, height: 7, transform: "rotate(45deg)", background: c.text, border: `1px solid ${c.canvas}` }} />
              </button>
            </Tooltip>
          ))}
        </span>
      </div>
      {children}
      {open ? <SpanDetails span={span} offsetMs={row.offsetMs} theme={theme} narrow={narrow} logs={logs} here={here} stored={stored} onFollow={onFollow} onOpen={onOpen} /> : null}
    </div>
  );
};

/** The text of a list of attributes in one line: each key and its value */
const AttributeLine = ({ attributes, theme }: { readonly attributes: Readonly<Record<string, unknown>>; readonly theme: GrafanaTheme2 }): ReactNode => {
  const entries = attributeEntries(attributes);
  if (entries.length === 0) return null;
  return (
    <span style={{ display: "flex", flexWrap: "wrap", gap: "0 12px", color: colorsOf(theme).muted, fontFamily: theme.typography.fontFamilyMonospace, minWidth: 0 }}>
      {entries.map(([k, v]) => (
        <span key={k} style={{ overflowWrap: "anywhere", minWidth: 0 }}>
          {k}={v}
        </span>
      ))}
    </span>
  );
};

interface DetailsProps extends LinkProps {
  readonly span: SpanRow;
  readonly offsetMs: number;
  readonly theme: GrafanaTheme2;
  readonly narrow: boolean;
  readonly logs: readonly LogRow[];
  readonly onOpen?: ((link: ViewLink) => void) | undefined;
}

/** The style of a list of the details: one item for each row, with no marks */
const LIST: CSSProperties = { listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 4 };

/**
 * The details of one span: its times, ids, status message and scope, its context keys, its other attributes, its
 * resource, its events, its links and its log records, each with its own full record. A span from a sink before 0.4.10
 * has no resource, no scope, no events and no links: these parts do not show. The buttons at the end open the logs of
 * the span in the logs view, and the metrics and the profiles of its service at its time.
 */
const SpanDetails = ({ span, offsetMs, theme, narrow, logs, here, stored, onFollow, onOpen }: DetailsProps): ReactNode => {
  const at = useTimeText();
  const c = colorsOf(theme);
  const fields = spanFields(span);
  /** The value of a field with its data links under it */
  const linked = (field: string, value: string): ReactNode => (
    <WithLinks field={field} value={value} row={fields} theme={theme}>
      {value}
    </WithLinks>
  );
  const facts: Pair[] = [
    ["Service", linked("service", span.service)],
    ["Kind", span.kind === null ? "?" : (SPAN_KINDS[span.kind] ?? String(span.kind))],
    ["Status", span.status === SPAN_STATUS.error ? "error" : span.status === SPAN_STATUS.ok ? "ok" : "unset"],
    ...(span.statusMessage === null || span.statusMessage === "" ? [] : [["Status message", span.statusMessage] as const]),
    ["Start", `${at(span.startMs)} (+${durationText(offsetMs)})`],
    ["Duration", durationText(span.durationMs)],
    ["Trace id", linked("trace_id", span.traceId)],
    ["Span id", linked("span_id", span.spanId)],
    ["Parent id", span.parentId === null ? "none" : linked("parent_id", span.parentId)],
    ...(span.scope === null ? [] : [["Scope", scopeText(span.scope)] as const]),
  ];
  return (
    <div data-testid="span-details" style={{ padding: "8px 8px 12px", display: "grid", gap: 8 }}>
      <Pairs pairs={facts} theme={theme} narrow={narrow} label="Details of the span" />
      <RecordBlocks attributes={span.attributes} resource={span.resource} theme={theme} narrow={narrow} renderAttribute={linked} renderValue={linked} />
      {span.events.length > 0 ? (
        <section data-testid="span-events" style={{ display: "grid", gap: 4 }}>
          <DetailHeading theme={theme}>Events ({span.events.length})</DetailHeading>
          <ol aria-label="Events of the span" style={LIST}>
            {span.events.map((event, i) => (
              <li key={`${event.timeMs}-${i}`} style={{ display: "flex", flexWrap: "wrap", gap: "0 8px", padding: "0 8px" }}>
                <span style={{ color: c.muted, fontFamily: theme.typography.fontFamilyMonospace }}>+{durationText(Math.max(0, event.timeMs - span.startMs))}</span>
                <strong style={{ fontFamily: theme.typography.fontFamilyMonospace, overflowWrap: "anywhere" }}>{event.name || "event"}</strong>
                <AttributeLine attributes={event.attributes} theme={theme} />
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      {span.links.length > 0 ? (
        <section data-testid="span-links" style={{ display: "grid", gap: 4 }}>
          <DetailHeading theme={theme}>Links ({span.links.length})</DetailHeading>
          <ol aria-label="Links of the span" style={LIST}>
            {span.links.map((link, i) => {
              const target = linkTarget(link.traceId, link.spanId, here, stored);
              return (
                <li key={`${link.traceId}-${link.spanId}-${i}`} data-link={target} style={{ display: "flex", flexWrap: "wrap", gap: "0 8px", padding: "0 8px", fontFamily: theme.typography.fontFamilyMonospace }}>
                  <LinkTo target={target} theme={theme} onOpen={() => onFollow(link.traceId, link.spanId)} title={targetTitle(link.traceId, link.spanId, here)}>
                    {targetText(link.traceId, link.spanId, here)}
                  </LinkTo>
                  {target === "missing" ? <span style={{ color: c.muted }}>(not in the store)</span> : null}
                  <AttributeLine attributes={link.attributes} theme={theme} />
                </li>
              );
            })}
          </ol>
        </section>
      ) : null}
      {logs.length > 0 ? (
        <section data-testid="span-logs" style={{ display: "grid", gap: 4 }}>
          <DetailHeading theme={theme}>Log records ({logs.length})</DetailHeading>
          <SpanLogs logs={logs} theme={theme} narrow={narrow} />
        </section>
      ) : (
        <span style={{ color: c.muted }}>No log records of this span.</span>
      )}
      {onOpen === undefined ? null : (
        <RelatedButtons label="Signals of the span">
          <Button size="sm" variant="secondary" icon="align-left" onClick={() => onOpen(spanLogsLink(span))} title={`The log records of ${span.service} with the trace id of this span, at its time`}>
            Logs
          </Button>
          <Button size="sm" variant="secondary" icon="graph-bar" onClick={() => onOpen(spanSignalLink(span, "metrics"))} title={`The metrics of ${span.service} at the time of this span`}>
            Metrics
          </Button>
          <Button size="sm" variant="secondary" icon="fire" onClick={() => onOpen(spanSignalLink(span, "profiles"))} title={`The profiles of ${span.service} at the time of this span`}>
            Profiles
          </Button>
          <Button size="sm" variant="secondary" icon="layer-group" onClick={() => onOpen(spanFlameLink(span))} title="The flame graph of the samples that ran in this span">
            Flame graph
          </Button>
        </RelatedButtons>
      )}
    </div>
  );
};

/** The text of the target of a link: a span of the open trace, or a span of another trace */
const targetText = (traceId: string, spanId: string, here: OpenTrace): string =>
  traceId.toLowerCase() === here.traceId.toLowerCase() ? `span ${spanId} of this trace` : `trace ${shortId(traceId)} span ${shortId(spanId)}`;

/** The full text of the target of a link, for its title */
const targetTitle = (traceId: string, spanId: string, here: OpenTrace): string =>
  traceId.toLowerCase() === here.traceId.toLowerCase() ? `Span ${spanId} of this trace` : `Trace ${traceId}, span ${spanId}`;

interface LinkedByProps {
  readonly linkedBy: readonly LinkedBy[];
  readonly spans: readonly SpanRow[];
  readonly here: OpenTrace;
  readonly theme: GrafanaTheme2;
  readonly onFollow: (traceId: string, spanId: string) => void;
}

/**
 * The spans that link to this trace. Each one opens its trace with its span open. The store has each of these traces:
 * it keeps the links of a span with that span.
 */
const LinkedByList = ({ linkedBy, spans, here, theme, onFollow }: LinkedByProps): ReactNode => {
  const c = colorsOf(theme);
  const names = new Map(spans.map((s) => [s.spanId, s.name]));
  const stored = new Map(linkedBy.map((l) => [l.traceId.toLowerCase(), true]));
  return (
    <section data-testid="linked-by" style={{ display: "grid", gap: 4, marginTop: 12, fontSize: theme.typography.bodySmall.fontSize }}>
      <h3 style={{ margin: 0, fontSize: theme.typography.h5.fontSize }}>Linked by ({linkedBy.length})</h3>
      <ol aria-label="Spans that link to this trace" style={LIST}>
        {linkedBy.map((l, i) => {
          const target = linkTarget(l.traceId, l.spanId, here, stored);
          return (
            <li key={`${l.traceId}-${l.spanId}-${i}`} data-link={target} style={{ display: "flex", flexWrap: "wrap", gap: "0 8px", padding: "2px 8px", borderBottom: `1px solid ${c.border}`, fontFamily: theme.typography.fontFamilyMonospace }}>
              <LinkTo target={target} theme={theme} onOpen={() => onFollow(l.traceId, l.spanId)} title={targetTitle(l.traceId, l.spanId, here)}>
                {targetText(l.traceId, l.spanId, here)}
              </LinkTo>
              <span style={{ color: c.muted, overflowWrap: "anywhere" }}>to {names.get(l.linkedSpanId) ?? `span ${l.linkedSpanId}`}</span>
              <AttributeLine attributes={l.attributes} theme={theme} />
            </li>
          );
        })}
      </ol>
    </section>
  );
};
