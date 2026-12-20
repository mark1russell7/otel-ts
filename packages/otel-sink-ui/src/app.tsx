/**
 * The page of the views: the frame (time range, service, theme, tabs), the logs view, the traces view, the metrics
 * view and the profiles view. A wide page can split into two panes that share the time range.
 */
import { applyFieldOverrides, createTheme, dateTime, FieldColorModeId, FieldType, toDataFrame, type DataFrame, type GrafanaTheme2 } from "@grafana/data";
import { GraphDrawStyle, LegendDisplayMode, StackingMode } from "@grafana/schema";
import { Alert, Badge, type BadgeColor, Button, Combobox, EmptyState, RadioButtonGroup, Tab, TabsBar, ThemeContext, TimeSeries } from "@grafana/ui";
import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import {
  attributeEntries,
  countText,
  levelOf,
  LOG_LIMIT,
  logVolume,
  RANGE_PRESETS,
  rangeOf,
  queryLogPage,
  readServices,
  scopeText,
  serviceParams,
  severityName,
  type LogRow,
  type SavedView,
  type SinkQuery,
  type TimeRange,
  type TabId,
  type ThemeMode,
} from "./model.ts";
import { colorsOf, timeText, useLoad, usePages, useTail, useWidth } from "./shared.ts";
import { OlderButton } from "./older-button.tsx";
import { TAIL_CAP } from "./tail.ts";
import { LinkButton, Pairs, ResourceBlock, type Pair } from "./details.tsx";
import { LogqlView } from "./logql-view.tsx";
import { ProfilesView } from "./profiles-view.tsx";
import { MetricsView } from "./metrics-view.tsx";
import { linkSearch, type PaneLink, type ViewLink } from "./link.ts";
import { changePane, closePane, firstPanes, paneLink, SPLIT_MIN_WIDTH, splitPanes, type Panes, type PaneState } from "./panes.ts";
import { TracesView } from "./traces-view.tsx";

/** The properties of the page */
export interface AppProps {
  readonly query: SinkQuery;
  readonly mode?: ThemeMode | undefined;
  /** The clock of the time ranges. The default is `Date.now`. */
  readonly now?: (() => number) | undefined;
  /**
   * The first tab. The default is the metrics when `promql` is given. Else it is the traces when `traceql` is given or
   * `saved` is `traceql` or `shape`, else the logs.
   */
  readonly tab?: TabId | undefined;
  /** The trace that the traces view opens first, for a link to one trace */
  readonly trace?: string | undefined;
  /** The saved view that the traces view opens first. With `traceql` or `shape` and no `tab`, the page opens the traces. */
  readonly saved?: SavedView | undefined;
  /** The span of that trace whose details are open first */
  readonly span?: string | undefined;
  /** The LogQL query that the logs view runs first, in its LogQL mode */
  readonly logql?: string | undefined;
  /** The PromQL query that the metrics view runs first */
  readonly promql?: string | undefined;
  /** The TraceQL query that the traces view runs first. When it is given, the traces view opens the saved view "TraceQL", unless `saved` names another one. */
  readonly traceql?: string | undefined;
  /** The first service filter. The default is all services. */
  readonly service?: string | undefined;
  /** The id of the first time range preset, for example `6h`. The default is `1h`. */
  readonly range?: string | undefined;
  /** The right pane of a split view. When it is given, a wide page opens two panes. */
  readonly split?: PaneLink | undefined;
  /** This function gets the view of the page as a link: first, and then after each change of the view. */
  readonly onLink?: ((link: ViewLink) => void) | undefined;
}

const TABS: readonly { readonly id: TabId; readonly label: string }[] = [
  { id: "logs", label: "Logs" },
  { id: "traces", label: "Traces" },
  { id: "metrics", label: "Metrics" },
  { id: "profiles", label: "Profiles" },
];

const SEVERITY_FILTERS = [
  { label: "All", value: 0 },
  { label: "Debug+", value: 5 },
  { label: "Info+", value: 9 },
  { label: "Warn+", value: 13 },
  { label: "Error+", value: 17 },
];

const LEVEL_COLORS: Readonly<Record<string, string>> = {
  TRACE: "purple",
  DEBUG: "blue",
  INFO: "green",
  WARN: "orange",
  ERROR: "red",
  FATAL: "dark-red",
  UNSET: "#8e8e8e",
};

const BADGE_COLORS: Readonly<Record<string, string>> = {
  TRACE: "purple",
  DEBUG: "blue",
  INFO: "green",
  WARN: "orange",
  ERROR: "red",
  FATAL: "red",
  UNSET: "darkgrey",
};

/** The style of the log volume: stacked bars, each one at the start of its bucket */
const BAR_STYLE = { drawStyle: GraphDrawStyle.Bars, fillOpacity: 80, lineWidth: 1, barAlignment: 1, stacking: { mode: StackingMode.Normal, group: "A" } };

/** The log volume as stacked bars: one series for each severity level that has records */
const volumeFrame = (rows: readonly LogRow[], range: TimeRange, theme: GrafanaTheme2, buckets: number): DataFrame[] => {
  const volume = logVolume(rows, range, buckets);
  const levels = Object.keys(LEVEL_COLORS).filter((level) => volume.some((b) => (b.counts as Record<string, number>)[level] !== 0));
  const frame = toDataFrame({
    name: "log volume",
    fields: [
      { name: "time", type: FieldType.time, values: volume.map((b) => b.startMs) },
      ...levels.map((level) => ({
        name: level,
        type: FieldType.number,
        values: volume.map((b) => (b.counts as Record<string, number>)[level] ?? 0),
        config: { color: { mode: FieldColorModeId.Fixed, fixedColor: LEVEL_COLORS[level] ?? "text" }, custom: BAR_STYLE },
      })),
    ],
  });
  return applyFieldOverrides({
    data: [frame],
    fieldConfig: { defaults: {}, overrides: [] },
    replaceVariables: (v: string) => v,
    theme,
    timeZone: "browser",
  });
};

interface LogsProps {
  readonly query: SinkQuery;
  readonly range: TimeRange;
  readonly service: string;
  readonly theme: GrafanaTheme2;
  readonly reload: number;
  /** This function opens a trace, with the details of one of its spans when `spanId` is given */
  readonly onTrace: (traceId: string, spanId?: string) => void;
  /** The LogQL query that runs first. When it is given, the view opens in the LogQL mode. */
  readonly logql?: string | undefined;
  /** This function gets the LogQL query of the view: the last query in the LogQL mode, and no query in the filter mode. */
  readonly onLogql?: ((text: string | undefined) => void) | undefined;
}

/** The modes of the logs view: the filters, or one LogQL query */
type LogsMode = "filters" | "logql";

const LOG_MODES: readonly { readonly label: string; readonly value: LogsMode }[] = [
  { label: "Filters", value: "filters" },
  { label: "LogQL", value: "logql" },
];

/** The logs view: the filters or a LogQL query, the log volume and the records, newest first */
const LogsView = (props: LogsProps): ReactNode => {
  const [mode, setMode] = useState<LogsMode>(props.logql === undefined ? "filters" : "logql");
  // The last LogQL query stays when the mode changes, and runs again in the LogQL mode.
  const [logql, setLogql] = useState(props.logql);
  const { onLogql } = props;
  useEffect(() => {
    onLogql?.(mode === "logql" ? logql : undefined);
  }, [onLogql, mode, logql]);
  const [ref, width] = useWidth();
  const narrow = width > 0 && width < 640;
  const modeSwitch = <RadioButtonGroup aria-label="Query mode" options={[...LOG_MODES]} value={mode} onChange={setMode} size="sm" />;
  const logList = (rows: readonly LogRow[], range: TimeRange = props.range): ReactNode => <LogRecords rows={rows} range={range} theme={props.theme} width={width} narrow={narrow} onTrace={props.onTrace} />;
  return (
    <div ref={ref} data-view="logs">
      {mode === "filters" ? (
        <FilterLogs {...props} narrow={narrow} modeSwitch={modeSwitch} logList={logList} />
      ) : (
        <LogqlView {...props} width={width} narrow={narrow} first={logql} onRun={setLogql} modeSwitch={modeSwitch} logList={logList} />
      )}
    </div>
  );
};

interface FilterProps extends LogsProps {
  readonly narrow: boolean;
  readonly modeSwitch: ReactNode;
  readonly logList: (rows: readonly LogRow[], range?: TimeRange) => ReactNode;
}

/** The text of the count of the records of the live tail */
const liveText = (count: number, paused: boolean, dropped: number): string =>
  `${paused ? "Paused" : "Live"} · ${count} records${dropped > 0 ? ` (the newest ${TAIL_CAP})` : ""}`;

/**
 * The filter mode of the logs view: the severity filter and the records of the service. In the live mode, a poll each
 * 2 s puts the new records at the top, and Pause holds the list still.
 */
const FilterLogs = ({ query, range, service, theme, reload, narrow, modeSwitch, logList }: FilterProps): ReactNode => {
  const [severity, setSeverity] = useState(0);
  const [live, setLive] = useState(false);
  // A page of the newest records first, then an older page at each "Load older records"
  const pages = usePages(
    (cursor) => queryLogPage(query, { range, service, severity: severity === 0 ? undefined : severity }, cursor),
    [query, range.fromMs, range.toMs, service, severity, reload],
  );
  const load = pages.load;
  const loaded = pages.rows;
  // The tail starts from the records of the range, after they load. A change of a filter loads them again.
  const tail = useTail(
    live && load.state === "done" ? { query, filter: { service, severity: severity === 0 ? undefined : severity }, rows: loaded, sinceMs: range.toMs } : undefined,
    [query, service, severity],
  );
  const rows = tail.state?.rows ?? loaded;
  // The volume of the live records reaches the newest record.
  const toMs = Math.max(range.toMs, rows[0]?.timeMs ?? range.toMs);
  const shown = useMemo((): TimeRange => ({ fromMs: range.fromMs, toMs }), [range.fromMs, toMs]);
  const muted: CSSProperties = { color: colorsOf(theme).muted };
  const paused = tail.state?.paused ?? false;
  return (
    <>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", margin: "12px 0" }}>
        {modeSwitch}
        <RadioButtonGroup aria-label="Least severity" options={SEVERITY_FILTERS} value={severity} onChange={setSeverity} size="sm" />
        <Button size="sm" variant={live ? "primary" : "secondary"} icon={live ? "square-shape" : "play"} aria-pressed={live} onClick={() => setLive(!live)}>
          {live ? "Stop live" : "Live"}
        </Button>
        {tail.state !== undefined ? (
          <Button size="sm" variant="secondary" icon={paused ? "play" : "pause"} onClick={paused ? tail.resume : tail.pause}>
            {paused ? "Resume" : "Pause"}
          </Button>
        ) : null}
        <span style={muted} data-testid="log-count" aria-live="polite">
          {tail.state !== undefined
            ? liveText(rows.length, paused, tail.state.dropped)
            : load.state === "loading"
              ? "Loading…"
              : load.state === "done"
                ? countText(rows.length, pages.total, "records", LOG_LIMIT)
                : ""}
        </span>
      </div>
      {load.state === "failed" ? <Alert severity="error" title="The logs query failed">{load.problem}</Alert> : null}
      {tail.state?.problem !== undefined ? <Alert severity="warning" title="The live poll failed. It tries again in 2 s.">{tail.state.problem}</Alert> : null}
      {load.state === "done" && rows.length === 0 && !live ? (
        <EmptyState variant="not-found" message="No log records in this range" hideImage={narrow}>
          Pick a longer range, another service or a lower severity.
        </EmptyState>
      ) : null}
      {logList(rows, shown)}
      {tail.state === undefined ? <OlderButton pages={pages} noun="records" /> : null}
    </>
  );
};

interface RecordsProps {
  readonly rows: readonly LogRow[];
  readonly range: TimeRange;
  readonly theme: GrafanaTheme2;
  readonly width: number;
  readonly narrow: boolean;
  readonly onTrace: (traceId: string, spanId?: string) => void;
}

/** The log volume and the list of the records. The filter mode and the LogQL mode show their records with it. */
const LogRecords = ({ rows, range, theme, width, narrow, onTrace }: RecordsProps): ReactNode => {
  const frames = useMemo(() => volumeFrame(rows, range, theme, narrow ? 24 : 60), [rows, range, theme, narrow]);
  return (
    <>
      {width > 0 && rows.length > 0 ? (
        <TimeSeries
          frames={frames}
          width={width}
          height={narrow ? 120 : 150}
          timeRange={{ from: dateTime(range.fromMs), to: dateTime(range.toMs), raw: { from: dateTime(range.fromMs), to: dateTime(range.toMs) } }}
          timeZone="browser"
          legend={{ showLegend: !narrow, displayMode: LegendDisplayMode.List, placement: "right", calcs: [] }}
        />
      ) : null}
      <ol style={{ listStyle: "none", margin: "12px 0 0", padding: 0, fontSize: theme.typography.bodySmall.fontSize }} aria-label="Log records">
        {rows.map((row, i) => (
          <LogLine key={`${row.timeMs}-${i}`} row={row} theme={theme} narrow={narrow} onTrace={onTrace} />
        ))}
      </ol>
    </>
  );
};

interface LineProps {
  readonly row: LogRow;
  readonly theme: GrafanaTheme2;
  readonly narrow: boolean;
  readonly onTrace: (traceId: string, spanId?: string) => void;
}

/**
 * One log record: the time, the level, the service, the body and the link to its trace. The body is a button that
 * opens the details of the record.
 */
const LogLine = ({ row, theme, narrow, onTrace }: LineProps): ReactNode => {
  const [open, setOpen] = useState(false);
  const level = levelOf(row.severity)?.name ?? "UNSET";
  const bar = theme.visualization.getColorByName(LEVEL_COLORS[level] ?? "text");
  const grid: CSSProperties = narrow
    ? { display: "grid", gridTemplateColumns: "auto auto 1fr auto", gap: "2px 8px", alignItems: "center" }
    : { display: "grid", gridTemplateColumns: "110px 72px 120px 1fr auto", gap: 12, alignItems: "center" };
  const traceId = row.traceId;
  return (
    <li
      data-severity={level}
      style={{ ...grid, padding: "4px 8px", borderLeft: `3px solid ${bar}`, borderBottom: `1px solid ${colorsOf(theme).border}` }}
    >
      <span style={{ fontFamily: theme.typography.fontFamilyMonospace, color: colorsOf(theme).muted }}>{timeText(row.timeMs)}</span>
      <span>
        <Badge color={(BADGE_COLORS[level] ?? "darkgrey") as BadgeColor} text={severityName(row.severity)} />
      </span>
      <span style={{ color: colorsOf(theme).muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.service}</span>
      <button
        type="button"
        aria-expanded={open}
        title={open ? "Hide the details of the record" : "Show the details of the record"}
        onClick={() => setOpen(!open)}
        style={{
          fontFamily: theme.typography.fontFamilyMonospace,
          wordBreak: "break-word",
          padding: 0,
          border: 0,
          background: "none",
          cursor: "pointer",
          textAlign: "left",
          minWidth: 0,
          ...(narrow ? { gridRow: 2, gridColumn: "1 / -1" } : {}),
        }}
      >
        {row.body === "" ? <span style={{ color: colorsOf(theme).muted }}>(no body)</span> : row.body}
      </button>
      {traceId === null ? (
        <span />
      ) : (
        <Button size="sm" variant="secondary" fill="text" onClick={() => onTrace(traceId)} title={`Trace ${traceId}`}>
          Trace
        </Button>
      )}
      {open ? <LogDetails row={row} theme={theme} narrow={narrow} onTrace={onTrace} /> : null}
    </li>
  );
};

/**
 * The details of one log record: its time, its service and level, its trace id and span id (each opens the trace), its
 * scope, its attributes and its resource. A record from a sink before 0.4.10 has no resource and no scope.
 */
const LogDetails = ({ row, theme, narrow, onTrace }: LineProps): ReactNode => {
  const { traceId, spanId } = row;
  const pairs: Pair[] = [
    ["Time", timeText(row.timeMs)],
    ["Service", row.service],
    ["Severity", row.severity === null ? severityName(null) : `${severityName(row.severity)} (${row.severity})`],
    [
      "Trace id",
      traceId === null ? (
        "none"
      ) : (
        <LinkButton theme={theme} onClick={() => onTrace(traceId)} title={`Open trace ${traceId}`}>
          {traceId}
        </LinkButton>
      ),
    ],
    [
      "Span id",
      spanId === null ? (
        "none"
      ) : traceId === null ? (
        spanId
      ) : (
        <LinkButton theme={theme} onClick={() => onTrace(traceId, spanId)} title={`Open span ${spanId} of trace ${traceId}`}>
          {spanId}
        </LinkButton>
      ),
    ],
    ...(row.scope === null ? [] : [["Scope", scopeText(row.scope)] as const]),
    ...attributeEntries(row.attributes),
  ];
  return (
    <div data-testid="log-details" style={{ gridColumn: "1 / -1", display: "grid", gap: 8, padding: "4px 0 8px" }}>
      <Pairs pairs={pairs} theme={theme} narrow={narrow} label="Details of the record" />
      <ResourceBlock resource={row.resource} theme={theme} narrow={narrow} />
    </div>
  );
};

/** The tab of a view that comes in a next version */
/**
 * The parts of the global styles of Grafana that @grafana/ui assumes, only inside the root of the views. The first is
 * border-box sizing. The second makes buttons take the text color of their parent: the legend items are buttons.
 * `:where` gives the rules no specificity, so each class of @grafana/ui wins over them.
 */
const BOX_SIZING = [
  ":where([data-otel-sink-ui]), :where([data-otel-sink-ui]) *, :where([data-otel-sink-ui]) *::before, :where([data-otel-sink-ui]) *::after { box-sizing: border-box; }",
  ":where([data-otel-sink-ui]) :where(button) { color: inherit; font: inherit; }",
].join("\n");

/** The names of the panes of a split view, from the left */
const PANE_NAMES = ["left", "right"] as const;

/** The service menu of the page, or of one pane of a split view */
const ServiceMenu = (props: { readonly label: string; readonly options: { label: string; value: string }[]; readonly value: string; readonly loading: boolean; readonly onChange: (value: string) => void }): ReactNode => (
  // The Combobox fills its box: a box of fixed width keeps it inside its row.
  <div style={{ width: 200, flex: "0 0 auto" }}>
    <Combobox aria-label={props.label} options={props.options} value={props.value} onChange={(option) => props.onChange(option.value)} loading={props.loading} />
  </div>
);

interface PaneProps {
  readonly pane: PaneState;
  readonly query: SinkQuery;
  readonly range: TimeRange;
  readonly theme: GrafanaTheme2;
  readonly reload: number;
  readonly now: () => number;
  /** This function changes the panes of the page */
  readonly setPanes: (change: (panes: Panes) => Panes) => void;
}

/** One pane: its tabs and the selected view, with its own service and queries */
const Pane = ({ pane, query, range, theme, reload, now, setPanes }: PaneProps): ReactNode => {
  const { id, tab, service } = pane;
  // The functions stay the same for one pane: a view reports its query in an effect that reads them.
  const change = useCallback((patch: Partial<Omit<PaneState, "id">>) => setPanes((panes) => changePane(panes, id, patch)), [setPanes, id]);
  // The last query of each view stays when the tab changes and while a trace is open, and its link opens it again.
  const onLogql = useCallback((logql: string | undefined) => change({ logql }), [change]);
  const onPromql = useCallback((promql: string) => change({ promql }), [change]);
  const onTraceql = useCallback((traceql: string) => change({ traceql }), [change]);
  const onSaved = useCallback((saved: SavedView) => change({ saved }), [change]);
  // A link of a log record or of a span changes the open trace and the span whose details open first.
  const openTrace = (trace: string, span?: string): void => change({ trace, span, tab: "traces" });
  return (
    <>
      <TabsBar>
        {TABS.map((t) => (
          <Tab key={t.id} label={t.label} active={tab === t.id} onChangeTab={() => change({ tab: t.id })} />
        ))}
      </TabsBar>
      {tab === "logs" ? <LogsView query={query} range={range} service={service} theme={theme} reload={reload} onTrace={openTrace} logql={pane.logql} onLogql={onLogql} /> : null}
      {tab === "traces" ? (
        <TracesView
          query={query}
          range={range}
          service={service}
          theme={theme}
          reload={reload}
          now={now}
          saved={pane.saved}
          onSaved={onSaved}
          traceql={pane.traceql}
          onTraceql={onTraceql}
          traceId={pane.trace}
          span={pane.span}
          onTrace={(trace, span) => change({ trace, span })}
        />
      ) : null}
      {tab === "metrics" ? <MetricsView query={query} range={range} service={service} theme={theme} reload={reload} first={pane.promql} onRun={onPromql} /> : null}
      {tab === "profiles" ? <ProfilesView query={query} range={range} service={service} theme={theme} reload={reload} /> : null}
    </>
  );
};

/**
 * The page: the frame and the panes. A page of at least `SPLIT_MIN_WIDTH` px can split into two panes with one time
 * range. A narrower page, for example on a phone, shows only the left pane, and keeps the right pane in its link.
 */
export const App = (props: AppProps): ReactNode => {
  const { query, mode: initialMode = "dark", now = Date.now, onLink } = props;
  const [mode, setMode] = useState<ThemeMode>(initialMode);
  const theme = useMemo(() => createTheme({ colors: { mode } }), [mode]);
  const [panes, setPanes] = useState<Panes>(() => firstPanes(props, props.split));
  const [preset, setPreset] = useState(() => RANGE_PRESETS.find((p) => p.id === props.range)?.id ?? "1h");
  const [reload, setReload] = useState(0);
  const [ref, width] = useWidth();
  // The range ends at the time of the last choice or reload, so the queries of one view read one range.
  const range = useMemo(() => rangeOf(preset, now()), [preset, reload, now]);
  const services = useLoad(async () => readServices(await query("services", serviceParams(range))), [query, range.fromMs, range.toMs]);
  const serviceOptions = [{ label: "All services", value: "" }, ...(services.state === "done" ? services.data.map((s) => ({ label: s.service, value: s.service })) : [])];
  const [left, right] = panes;
  const wide = width >= SPLIT_MIN_WIDTH;
  const split = wide && right !== undefined;
  const link: ViewLink = { ...paneLink(left), range: preset, split: right === undefined ? undefined : paneLink(right) };
  // The page gets the link once for each view, not for each render: the search text of the link is the key.
  const search = linkSearch(link);
  useEffect(() => {
    onLink?.(link);
  }, [onLink, search]);
  const serviceMenu = (pane: PaneState, label: string): ReactNode => (
    <ServiceMenu label={label} options={serviceOptions} value={pane.service} loading={services.state === "loading"} onChange={(service) => setPanes((all) => changePane(all, pane.id, { service }))} />
  );
  return (
    <ThemeContext.Provider value={theme}>
      {/* The styles of @grafana/ui assume the border-box sizing that the global styles of Grafana give. The views set
          it only inside their root, so they do not change the page that mounts them. */}
      <style>{BOX_SIZING}</style>
      <div
        data-otel-sink-ui=""
        data-mode={mode}
        data-tab={left.tab}
        data-range={preset}
        data-service={left.service}
        style={{
          background: colorsOf(theme).canvas,
          color: colorsOf(theme).text,
          fontFamily: theme.typography.fontFamily,
          fontSize: theme.typography.body.fontSize,
          minHeight: "100%",
          padding: 16,
          boxSizing: "border-box",
        }}
      >
        <header style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginBottom: 8 }}>
          <h1 style={{ fontSize: theme.typography.h3.fontSize, margin: "0 auto 0 0" }}>Observability</h1>
          {split ? null : serviceMenu(left, "Service")}
          <RadioButtonGroup aria-label="Time range" options={RANGE_PRESETS.map((p) => ({ label: p.label, value: p.id }))} value={preset} onChange={setPreset} size="sm" />
          <Button size="sm" variant="secondary" onClick={() => setReload((n) => n + 1)}>
            Reload
          </Button>
          {wide && !split ? (
            <Button size="sm" variant="secondary" icon="columns" onClick={() => setPanes(splitPanes)}>
              Split
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="secondary"
            aria-label={mode === "dark" ? "Light theme" : "Dark theme"}
            onClick={() => setMode(mode === "dark" ? "light" : "dark")}
          >
            {mode === "dark" ? "Light" : "Dark"}
          </Button>
        </header>
        {/* The elements around a pane are the same with one pane and with two, so a split does not load a pane again. */}
        <div ref={ref} style={{ display: "grid", gridTemplateColumns: split ? "repeat(2, minmax(0, 1fr))" : "minmax(0, 1fr)", gap: 16, alignItems: "start" }}>
          {(split ? panes : [left]).map((pane, i) => (
            <section key={pane.id} data-pane={PANE_NAMES[i]} aria-label={split ? `The ${PANE_NAMES[i]} pane` : undefined} style={{ minWidth: 0 }}>
              {split ? (
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
                  {serviceMenu(pane, `Service of the ${PANE_NAMES[i]} pane`)}
                  <Button size="sm" variant="secondary" icon="times" aria-label={`Close the ${PANE_NAMES[i]} pane`} onClick={() => setPanes((all) => closePane(all, pane.id))}>
                    Close
                  </Button>
                </div>
              ) : null}
              <Pane pane={pane} query={query} range={range} theme={theme} reload={reload} now={now} setPanes={setPanes} />
            </section>
          ))}
        </div>
      </div>
    </ThemeContext.Provider>
  );
};
