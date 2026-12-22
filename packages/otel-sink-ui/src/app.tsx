/**
 * The page of the views: the frame (time range, service, theme, tabs), the logs view, the traces view, the metrics
 * view and the profiles view. A wide page can split into two panes that share the time range.
 */
import { applyFieldOverrides, createTheme, dateTime, FieldColorModeId, FieldType, toDataFrame, type DataFrame, type GrafanaTheme2 } from "@grafana/data";
import { GraphDrawStyle, LegendDisplayMode, StackingMode } from "@grafana/schema";
import { Alert, Badge, type BadgeColor, Button, Combobox, EmptyState, RadioButtonGroup, Tab, TabsBar, ThemeContext, TimeSeries } from "@grafana/ui";
import { useCallback, useContext, useEffect, useMemo, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import {
  attributeEntries,
  barRange,
  countText,
  levelOf,
  LOG_PAGE_SIZE,
  logVolume,
  RANGE_BUTTONS,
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
import { BOX_SIZING, colorsOf, LoadGateContext, useLoad, usePages, useTail, useTimeText, useWidth, ZoneContext, type LoadGate } from "./shared.ts";
import { OlderButton } from "./older-button.tsx";
import { DownloadButtons } from "./download-buttons.tsx";
import { logTable } from "./download.ts";
import { TAIL_CAP } from "./tail.ts";
import { FilterValue, LinkButton, Pairs, RelatedButtons, ResourceBlock, type Pair } from "./details.tsx";
import { attributeLabel, filterValue, resourceLabel, withLabelFilter, type LabelFilter } from "./log-filter.ts";
import { LogqlView } from "./logql-view.tsx";
import { DEFAULT_LOG_OPTIONS, logEntries, type LogEntry, type LogOptions } from "./log-options.ts";
import { LogOptionsBar } from "./log-options-bar.tsx";
import { Inspector } from "./inspector-view.tsx";
import { queryLog } from "./inspector.ts";
import { ATTR_TAB, openTraceAction, tracedQuery, userAction } from "./telemetry.ts";
import { ProfilesView } from "./profiles-view.tsx";
import { AlertsView } from "./alerts-view.tsx";
import { MetricsView } from "./metrics-view.tsx";
import { linkSearch, type PaneLink, type ViewLink } from "./link.ts";
import { changePane, closePane, firstPanes, paneLink, SPLIT_MIN_WIDTH, splitPanes, type Panes, type PaneState } from "./panes.ts";
import { logFields, panelLinksOf, type LinkOptions } from "./data-links.ts";
import { LinkBar, LinksContext, WithLinks, type PageLinks } from "./data-links-view.tsx";
import { firstSaved } from "./start.ts";
import { DEFAULT_DERIVED_FIELDS, derivedLinks, logSignalLink, recordTrace, type DerivedField } from "./correlations.ts";
import { TracesView } from "./traces-view.tsx";
import { RangeControls } from "./range-controls.tsx";
import { CALENDAR_RANGES, calendarRange, dragRange, OPEN_CALENDAR, shiftRange, zoomOut } from "./range.ts";
import { refreshInterval, refreshMs, startRefresh } from "./refresh.ts";
import { QuickRanges, RefreshPicker, ZonePicker } from "./time-pickers.tsx";
import { BROWSER_ZONE, isZoneChoice, zonedClock, type ZoneChoice } from "./time-zone.ts";
import { realClock, type Clock } from "@mark1russell7/algebra/clock";
import { ChartEventsContext, EventsOnChart, type ChartEventSettings } from "./chart-events-view.tsx";
import type { NoteWrite } from "./chart-events.ts";
import { ChartRangeContext, ChartZoom } from "./zoom.tsx";
import { VirtualList } from "./virtual-list.tsx";
import { ROW_ESTIMATE } from "./virtual.ts";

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
  /** The id of the first time range preset, for example `6h`. Or the id of a calendar range: `today`, `yesterday`, `day-before`, `week` or `last-week`. The default is `1h`. */
  readonly range?: string | undefined;
  /** The id of the first auto refresh interval, for example `30s` (see `REFRESH_INTERVALS`). The default is `off`. */
  readonly refresh?: string | undefined;
  /** The first time zone: `browser`, `utc` or an IANA name such as `Europe/Berlin`. The default is `browser`. */
  readonly zone?: string | undefined;
  /** The clock that times the auto refresh. The default is `realClock` of `@mark1russell7/algebra/clock`. A test gives a fake clock. */
  readonly clock?: Pick<Clock, "after"> | undefined;
  /** The start of the first absolute range, in milliseconds since the epoch. With `to`, it takes the place of `range`. */
  readonly from?: number | undefined;
  /** The end of the first absolute range, in milliseconds since the epoch */
  readonly to?: number | undefined;
  /** The right pane of a split view. When it is given, a wide page opens two panes. */
  readonly split?: PaneLink | undefined;
  /** This function gets the view of the page as a link: first, and then after each change of the view. */
  readonly onLink?: ((link: ViewLink) => void) | undefined;
  /** The data links, the panel links and the page links */
  readonly links?: LinkOptions | undefined;
  /** The variables of the link templates. The page adds `service` (the service filter) and `tab`, and they win. */
  readonly variables?: Readonly<Record<string, string>> | undefined;
  /**
   * The derived fields of the log records: each one turns a match in a body into a link. The default finds a trace id
   * after `trace_id=` or `traceId:` in a body. An empty list turns them off.
   */
  readonly derivedFields?: readonly DerivedField[] | undefined;
  /**
   * The function that sends a change of a note on a chart, in the shape of the annotations API of Grafana. With it, a
   * person adds, changes and deletes notes. Without it, the charts show the notes, and a person cannot change them.
   */
  readonly writeNote?: NoteWrite | undefined;
  /** The patterns of the event names that the charts show: a name, or a prefix with a last `*`. The default is each name. */
  readonly eventNames?: readonly string[] | undefined;
  /**
   * The page shows only the view of `tab`: it has no tab bar and no theme button, and it keeps `mode` as it is. A link
   * to a trace then does not change the tab. It only gives the pick.
   */
  readonly only?: boolean | undefined;
  /** The title in the header. The default is "Observability". */
  readonly title?: string | undefined;
  /** This function gets each pick of a person: a trace, a span of it or a time range. It gets no first state. */
  readonly onPick?: ((pick: ViewPick) => void) | undefined;
  /** The part of the page below the view, for example the text of its data */
  readonly children?: ReactNode | undefined;
}

/**
 * A pick of a person in a view. A pick of a trace has the trace id and maybe the span id. A pick of a time range has
 * `from` and `to`. The other fields are null.
 */
export interface ViewPick {
  readonly traceId: string | null;
  readonly spanId: string | null;
  /** The start of the range, in milliseconds since the epoch */
  readonly from: number | null;
  /** The end of the range, in milliseconds since the epoch */
  readonly to: number | null;
}

const TABS: readonly { readonly id: TabId; readonly label: string }[] = [
  { id: "logs", label: "Logs" },
  { id: "traces", label: "Traces" },
  { id: "metrics", label: "Metrics" },
  { id: "profiles", label: "Profiles" },
  { id: "alerts", label: "Alerts" },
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
const volumeFrame = (rows: readonly LogRow[], range: TimeRange, theme: GrafanaTheme2, buckets: number, zone: string): DataFrame[] => {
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
    timeZone: zone,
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
  /** The display options of the list */
  readonly options: LogOptions;
  readonly onOptions: (options: LogOptions) => void;
  /** True when the range is absolute. The live tail reads the newest records, so it is off. */
  readonly fixed: boolean;
  /** This function opens the view of a link: the metrics or the profiles of a record */
  readonly onOpen: (link: ViewLink) => void;
  readonly derivedFields: readonly DerivedField[];
}

/** The modes of the logs view: the filters, or one LogQL query */
type LogsMode = "filters" | "logql";

const LOG_MODES: readonly { readonly label: string; readonly value: LogsMode }[] = [
  { label: "Filters", value: "filters" },
  { label: "LogQL", value: "logql" },
];

/**
 * The logs view: the filters or a LogQL query, the log volume, the display options and the records. A filter of the
 * details of a record adds a label filter to the LogQL query. In the filter mode, it starts a new query in the LogQL
 * mode.
 */
const LogsView = (props: LogsProps): ReactNode => {
  const [mode, setMode] = useState<LogsMode>(props.logql === undefined ? "filters" : "logql");
  // The last LogQL query stays when the mode changes, and runs again in the LogQL mode.
  const [logql, setLogql] = useState(props.logql);
  const { onLogql } = props;
  useEffect(() => {
    onLogql?.(mode === "logql" ? logql : undefined);
  }, [onLogql, mode, logql]);
  // Each filter of a record increments it: the LogQL mode then starts again with the new query.
  const [filters, setFilters] = useState(0);
  const [ref, width] = useWidth();
  const narrow = width > 0 && width < 640;
  const addFilter = (filter: LabelFilter): void => {
    setLogql(withLabelFilter(mode === "logql" ? logql : undefined, filter, props.service));
    setMode("logql");
    setFilters((n) => n + 1);
  };
  const modeSwitch = <RadioButtonGroup aria-label="Query mode" options={[...LOG_MODES]} value={mode} onChange={setMode} size="sm" />;
  const logList = (rows: readonly LogRow[], range: TimeRange = props.range, more?: () => void): ReactNode => (
    <LogRecords
      rows={rows}
      range={range}
      theme={props.theme}
      width={width}
      narrow={narrow}
      onTrace={props.onTrace}
      onFilter={addFilter}
      options={props.options}
      onOptions={props.onOptions}
      onOpen={props.onOpen}
      derivedFields={props.derivedFields}
      onMore={more}
    />
  );
  return (
    <div ref={ref} data-view="logs">
      {mode === "filters" ? (
        <FilterLogs {...props} narrow={narrow} modeSwitch={modeSwitch} logList={logList} />
      ) : (
        <LogqlView key={filters} {...props} width={width} narrow={narrow} first={logql} onRun={setLogql} modeSwitch={modeSwitch} logList={logList} />
      )}
    </div>
  );
};

interface FilterProps extends LogsProps {
  readonly narrow: boolean;
  readonly modeSwitch: ReactNode;
  /** This function gives the list of the records. The list calls `more` near its end, to load the next page. */
  readonly logList: (rows: readonly LogRow[], range?: TimeRange, more?: () => void) => ReactNode;
}

/** The text of the count of the records of the live tail */
const liveText = (count: number, paused: boolean, dropped: number): string =>
  `${paused ? "Paused" : "Live"} · ${count} records${dropped > 0 ? ` (the newest ${TAIL_CAP})` : ""}`;

/**
 * The filter mode of the logs view: the severity filter and the records of the service. In the live mode, a poll each
 * 2 s puts the new records at the top, and Pause holds the list still.
 */
const FilterLogs = ({ query, range, service, theme, reload, fixed, narrow, modeSwitch, logList }: FilterProps): ReactNode => {
  const [severity, setSeverity] = useState(0);
  const [live, setLive] = useState(false);
  // A page of the newest records first, then an older page at each "Load older records"
  const pages = usePages(
    (cursor) => queryLogPage(query, { range, service, severity: severity === 0 ? undefined : severity }, cursor),
    [query, range.fromMs, range.toMs, service, severity, reload],
    "log list",
  );
  const load = pages.load;
  const loaded = pages.rows;
  // The tail starts from the records of the range, after they load. A change of a filter loads them again.
  const tail = useTail(
    live && !fixed && load.state === "done" ? { query, filter: { service, severity: severity === 0 ? undefined : severity }, rows: loaded, sinceMs: range.toMs } : undefined,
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
        <Button
          size="sm"
          variant={live && !fixed ? "primary" : "secondary"}
          icon={live && !fixed ? "square-shape" : "play"}
          aria-pressed={live && !fixed}
          disabled={fixed}
          title={fixed ? "Pick a preset range to read the newest records" : undefined}
          onClick={() => setLive(!live)}
        >
          {live && !fixed ? "Stop live" : "Live"}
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
                ? countText(rows.length, pages.total, "records", LOG_PAGE_SIZE)
                : ""}
        </span>
      </div>
      {load.state === "failed" ? <Alert severity="error" title="The logs query failed">{load.problem}</Alert> : null}
      {tail.state?.problem !== undefined ? <Alert severity="warning" title="The live poll failed. It tries again in 2 s.">{tail.state.problem}</Alert> : null}
      {load.state === "done" && rows.length === 0 && (!live || fixed) ? (
        <EmptyState variant="not-found" message="No log records in this range" hideImage={narrow}>
          Pick a longer range, another service or a lower severity.
        </EmptyState>
      ) : null}
      {/* The list loads the next page near its end. After a failed load, only the button tries again. */}
      {logList(rows, shown, tail.state === undefined && pages.older.state === "idle" ? pages.loadOlder : undefined)}
      {tail.state === undefined ? <OlderButton pages={pages} noun="records" /> : null}
    </>
  );
};

/** The height estimate of a line on a narrow screen, in px: the body has a second row */
const NARROW_ROW_ESTIMATE = 52;

/** The key object of a line: its record. A new page keeps the records of the pages before, so their heights stay. */
const entryKey = (entry: LogEntry): object => entry.row;

interface RecordsProps {
  readonly rows: readonly LogRow[];
  readonly range: TimeRange;
  readonly theme: GrafanaTheme2;
  readonly width: number;
  readonly narrow: boolean;
  readonly onTrace: (traceId: string, spanId?: string) => void;
  /** This function adds a label filter to the query */
  readonly onFilter: (filter: LabelFilter) => void;
  readonly options: LogOptions;
  readonly onOptions: (options: LogOptions) => void;
  readonly onOpen: (link: ViewLink) => void;
  readonly derivedFields: readonly DerivedField[];
  /** This function loads the next page of the records. The list calls it near its end. */
  readonly onMore?: (() => void) | undefined;
}

/**
 * The log volume, the display options and the list of the records. The filter mode and the LogQL mode show their
 * records with it. The log volume counts each record, also with dedup.
 */
const LogRecords = ({ rows, range, theme, width, narrow, onTrace, onFilter, options, onOptions, onOpen, derivedFields, onMore }: RecordsProps): ReactNode => {
  const onRange = useContext(ChartRangeContext);
  const buckets = narrow ? 24 : 60;
  const zone = useContext(ZoneContext);
  const frames = useMemo(() => volumeFrame(rows, range, theme, buckets, zone), [rows, range, theme, buckets, zone]);
  const entries = useMemo(() => logEntries(rows, options), [rows, options.order, options.dedup]);
  // The plot of the chart (`.u-over`) spans the range from its left edge to its right edge. So the place of a click in
  // it gives a time. A click on the legend or on an axis is not in the plot. uPlot stops the click that ends a drag.
  // The bucket goes the way of a drag, so a bucket that is shorter than a second gives no range. The second click of a
  // double click does nothing: it must not take a bucket of the bucket.
  const clickBar = (event: MouseEvent): void => {
    if (event.detail > 1) return;
    const plot = (event.target as Element).closest(".u-over");
    if (plot === null) return;
    const box = plot.getBoundingClientRect();
    if (box.width <= 0) return;
    const bar = barRange(rows, range, buckets, range.fromMs + ((event.clientX - box.left) / box.width) * (range.toMs - range.fromMs));
    if (bar !== undefined) onRange?.(bar.fromMs, bar.toMs);
  };
  return (
    <>
      {width > 0 && rows.length > 0 ? (
        <div data-testid="log-volume" title="Click a bar to set the time range to it" onClick={clickBar}>
          <EventsOnChart range={range} theme={theme}>
            <TimeSeries
              frames={frames}
              width={width}
              height={narrow ? 120 : 150}
              timeRange={{ from: dateTime(range.fromMs), to: dateTime(range.toMs), raw: { from: dateTime(range.fromMs), to: dateTime(range.toMs) } }}
              timeZone={zone}
              legend={{ showLegend: !narrow, displayMode: LegendDisplayMode.List, placement: "right", calcs: [] }}
            >
              {(config) => <ChartZoom config={config} />}
            </TimeSeries>
          </EventsOnChart>
        </div>
      ) : null}
      {rows.length > 0 ? <LogOptionsBar options={options} onChange={onOptions} /> : null}
      {rows.length > 0 ? <DownloadButtons name="logs" table={() => logTable(rows)} json={() => rows} /> : null}
      {/* A virtual list: the page has only the lines near the scroll place, also for 50,000 records. */}
      <VirtualList
        items={entries}
        keyOf={entryKey}
        label="Log records"
        style={{ listStyle: "none", margin: "12px 0 0", padding: 0, fontSize: theme.typography.bodySmall.fontSize }}
        estimate={narrow ? NARROW_ROW_ESTIMATE : ROW_ESTIMATE}
        layout={`${width}-${String(narrow)}-${String(options.wrap)}-${String(options.time)}`}
        // With "Oldest first", the older records go to the top, so only the button loads them.
        onNearEnd={options.order === "newest" ? onMore : undefined}
        render={({ row, count }, i) => (
          <LogLine key={`${row.timeMs}-${i}`} row={row} count={count} position={i + 1} setSize={entries.length} options={options} theme={theme} narrow={narrow} onTrace={onTrace} onFilter={onFilter} onOpen={onOpen} derivedFields={derivedFields} />
        )}
      />
    </>
  );
};

interface DetailsProps {
  readonly row: LogRow;
  readonly theme: GrafanaTheme2;
  readonly narrow: boolean;
  readonly onTrace: (traceId: string, spanId?: string) => void;
  readonly onFilter: (filter: LabelFilter) => void;
  readonly onOpen: (link: ViewLink) => void;
  readonly derivedFields: readonly DerivedField[];
}

interface LineProps extends DetailsProps {
  /** The count of the records that the line stands for. It is more than 1 only with dedup. */
  readonly count: number;
  /** The place of the line in the list, from 1, and the count of the lines. A screen reader reads them, because the list renders only some lines. */
  readonly position: number;
  readonly setSize: number;
  readonly options: LogOptions;
}

/** The columns of a line: the time when it shows, the level, the service, the body and the link to the trace */
const lineColumns = (narrow: boolean, time: boolean): string =>
  narrow ? `${time ? "auto " : ""}auto 1fr auto` : `${time ? "110px " : ""}72px 120px 1fr auto`;

/**
 * One line of the list: the time, the level, the service, the body and the link to its trace. The body is a button
 * that opens the details of the record. A line of more than one record shows their count before the body. A record
 * with no trace id opens the first trace that a derived field finds in its body.
 */
const LogLine = ({ row, count, position, setSize, options, theme, narrow, onTrace, onFilter, onOpen, derivedFields }: LineProps): ReactNode => {
  const at = useTimeText();
  const [open, setOpen] = useState(false);
  const level = levelOf(row.severity)?.name ?? "UNSET";
  const bar = theme.visualization.getColorByName(LEVEL_COLORS[level] ?? "text");
  const grid: CSSProperties = { display: "grid", gridTemplateColumns: lineColumns(narrow, options.time), gap: narrow ? "2px 8px" : 12, alignItems: "center" };
  const traceId = useMemo(() => recordTrace(row, derivedFields) ?? null, [row, derivedFields]);
  return (
    <li
      data-severity={level}
      aria-posinset={position}
      aria-setsize={setSize}
      style={{ ...grid, padding: "4px 8px", borderLeft: `3px solid ${bar}`, borderBottom: `1px solid ${colorsOf(theme).border}` }}
    >
      {options.time ? (
        <span data-time="" style={{ fontFamily: theme.typography.fontFamilyMonospace, color: colorsOf(theme).muted }}>
          {at(row.timeMs)}
        </span>
      ) : null}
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
          ...(options.wrap ? { wordBreak: "break-word" } : { whiteSpace: "nowrap", overflowX: "auto" }),
          padding: 0,
          border: 0,
          background: "none",
          cursor: "pointer",
          textAlign: "left",
          minWidth: 0,
          ...(narrow ? { gridRow: 2, gridColumn: "1 / -1" } : {}),
        }}
      >
        {count > 1 ? (
          <span data-count="" title={`${count} records with this body`} style={{ marginRight: 8, color: colorsOf(theme).muted }}>
            {count}×
          </span>
        ) : null}
        <span data-body="">{row.body === "" ? <span style={{ color: colorsOf(theme).muted }}>(no body)</span> : row.body}</span>
      </button>
      {traceId === null ? (
        <span />
      ) : (
        <Button size="sm" variant="secondary" fill="text" onClick={() => onTrace(traceId)} title={`Trace ${traceId}`}>
          Trace
        </Button>
      )}
      {open ? <LogDetails row={row} theme={theme} narrow={narrow} onTrace={onTrace} onFilter={onFilter} onOpen={onOpen} derivedFields={derivedFields} /> : null}
    </li>
  );
};

/**
 * The details of one log record: its time, its service and level, its trace id and span id (each opens the trace), its
 * scope, its attributes and its resource. A record from a sink before 0.4.10 has no resource and no scope. The service,
 * each attribute that a sink reads as a label, and the service of the resource have the buttons "filter for" and
 * "filter out". The links of the derived fields follow, and then the buttons to the metrics and the profiles of the
 * service at the time of the record.
 */
const LogDetails = ({ row, theme, narrow, onTrace, onFilter, onOpen, derivedFields }: DetailsProps): ReactNode => {
  const at = useTimeText();
  const { traceId, spanId } = row;
  const keys = Object.keys(row.attributes);
  const fields = useMemo(() => logFields(row), [row]);
  /** The value of a field with its data links under it */
  const linked = (field: string, value: string, element: ReactNode): ReactNode => (
    <WithLinks field={field} value={value} row={fields} theme={theme}>
      {element}
    </WithLinks>
  );
  /** The value of a key with its filter buttons, when a label reads it. Else the text of the value. */
  const filtered = (name: string, text: string, label: string | undefined, value: string | undefined): ReactNode =>
    label === undefined || value === undefined ? text : <FilterValue text={text} name={name} filter={{ label, value }} onFilter={onFilter} />;
  const pairs: Pair[] = [
    ["Time", at(row.timeMs)],
    ["Service", linked("service", row.service, filtered("service", row.service, "service", row.service))],
    ["Severity", row.severity === null ? severityName(null) : `${severityName(row.severity)} (${row.severity})`],
    [
      "Trace id",
      traceId === null
        ? "none"
        : linked(
            "trace_id",
            traceId,
            <LinkButton theme={theme} onClick={() => onTrace(traceId)} title={`Open trace ${traceId}`}>
              {traceId}
            </LinkButton>,
          ),
    ],
    [
      "Span id",
      spanId === null
        ? "none"
        : linked(
            "span_id",
            spanId,
            traceId === null ? (
              spanId
            ) : (
              <LinkButton theme={theme} onClick={() => onTrace(traceId, spanId)} title={`Open span ${spanId} of trace ${traceId}`}>
                {spanId}
              </LinkButton>
            ),
          ),
    ],
    ...(row.scope === null ? [] : [["Scope", scopeText(row.scope)] as const]),
    ...attributeEntries(row.attributes).map(([key, text]): Pair => [key, linked(key, text, filtered(key, text, attributeLabel(key, keys), filterValue(row.attributes[key])))]),
  ];
  return (
    <div data-testid="log-details" style={{ gridColumn: "1 / -1", display: "grid", gap: 8, padding: "4px 0 8px" }}>
      <Pairs pairs={pairs} theme={theme} narrow={narrow} label="Details of the record" />
      <ResourceBlock resource={row.resource} theme={theme} narrow={narrow} renderValue={(key, text) => linked(key, text, filtered(key, text, resourceLabel(key), text))} />
      <DerivedLinks row={row} fields={derivedFields} theme={theme} narrow={narrow} onTrace={onTrace} />
      <RelatedButtons label="Signals of the record">
        <Button size="sm" variant="secondary" icon="graph-bar" onClick={() => onOpen(logSignalLink(row, "metrics"))} title={`The metrics of ${row.service} at the time of the record`}>
          Metrics
        </Button>
        <Button size="sm" variant="secondary" icon="fire" onClick={() => onOpen(logSignalLink(row, "profiles"))} title={`The profiles of ${row.service} at the time of the record`}>
          Profiles
        </Button>
      </RelatedButtons>
    </div>
  );
};

/** The links of the derived fields of a record: a trace link opens the trace, and an outside link opens a new tab. */
const DerivedLinks = ({ row, fields, theme, narrow, onTrace }: { readonly row: LogRow; readonly fields: readonly DerivedField[]; readonly theme: GrafanaTheme2; readonly narrow: boolean; readonly onTrace: (traceId: string) => void }): ReactNode => {
  const links = useMemo(() => derivedLinks(row.body, fields), [row.body, fields]);
  if (links.length === 0) return null;
  const pairs: Pair[] = links.map((link): Pair => [
    link.name,
    link.trace !== undefined ? (
      <LinkButton theme={theme} onClick={() => onTrace(link.trace!)} title={`Open trace ${link.trace}`}>
        {link.value}
      </LinkButton>
    ) : (
      <a href={link.href} target="_blank" rel="noopener noreferrer" style={{ color: colorsOf(theme).link }}>
        {link.value}
      </a>
    ),
  ]);
  return (
    <div data-testid="derived-links">
      <Pairs pairs={pairs} theme={theme} narrow={narrow} label="Links of the record" />
    </div>
  );
};

/**
 * This function gives the fields of a pane that an internal link opens: its tab, its service, its open trace and the
 * query of its tab. The queries of the other tabs of the pane stay.
 */
const paneOfView = (pane: PaneState, view: ViewLink): Partial<Omit<PaneState, "id">> => {
  const tab = view.tab ?? pane.tab;
  return {
    tab,
    service: view.service ?? "",
    ...(tab === "logs" ? { logql: view.logql } : {}),
    ...(tab === "metrics" ? { promql: view.promql } : {}),
    ...(tab === "traces" ? { traceql: view.traceql, saved: firstSaved({ saved: view.saved, traceql: view.traceql }), trace: view.trace, span: view.trace === undefined ? undefined : view.span } : {}),
  };
};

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
  /** It is true when the range is absolute: the logs view then has no live tail. */
  readonly fixed: boolean;
  /** This function changes the panes of the page */
  readonly setPanes: (change: (panes: Panes) => Panes) => void;
  /** The data links and the panel links of the page */
  readonly links: LinkOptions | undefined;
  /** The links of the page with the time range and the variables of the page. Each pane adds its service, tab and open function. */
  readonly page: Omit<PageLinks, "open">;
  /** This function opens an internal link in a pane, with its time range. It gives false when the pane stays as it is. */
  readonly openView: (pane: PaneState, view: ViewLink) => boolean;
  /** This function gives the trace that a person opened to the host of the page */
  readonly pickTrace: (trace: string, span?: string) => void;
  /** The page shows only the view of this pane. The pane has no tab bar, and a link to a trace does not change its tab. */
  readonly only: boolean;
  /** The derived fields of the log records */
  readonly derivedFields: readonly DerivedField[];
  /** The patterns of the event names that the charts show, joined by commas, or undefined for each name */
  readonly eventNames: string | undefined;
  /** The function that sends a change of a note on a chart */
  readonly writeNote: NoteWrite | undefined;
}

/** One pane: its tabs and the selected view, with its own service and queries */
const Pane = ({ pane, query, range, theme, reload, now, fixed, setPanes, links, page, openView, pickTrace, only, derivedFields, eventNames, writeNote }: PaneProps): ReactNode => {
  const { id, tab, service } = pane;
  // The display options of the logs view of this pane stay when the tab changes.
  const [logOptions, setLogOptions] = useState(DEFAULT_LOG_OPTIONS);
  // The functions stay the same for one pane: a view reports its query in an effect that reads them.
  const change = useCallback((patch: Partial<Omit<PaneState, "id">>) => setPanes((panes) => changePane(panes, id, patch)), [setPanes, id]);
  // The last query of each view stays when the tab changes and while a trace is open, and its link opens it again.
  const onLogql = useCallback((logql: string | undefined) => change({ logql }), [change]);
  const onPromql = useCallback((promql: string) => change({ promql }), [change]);
  const onTraceql = useCallback((traceql: string) => change({ traceql }), [change]);
  const onSaved = useCallback((saved: SavedView) => change({ saved }), [change]);
  // A link of a log record or of a span changes the open trace and the span whose details open first.
  const showTrace = useCallback(
    (trace: string, span?: string): void => {
      change(only ? { trace, span } : { trace, span, tab: "traces" });
      pickTrace(trace, span);
    },
    [change, only, pickTrace],
  );
  const openTrace = (trace: string, span?: string): void => {
    openTraceAction("log", trace, span);
    showTrace(trace, span);
  };
  // The mark of an exemplar on the metrics chart opens its trace and its span.
  const openExemplar = (trace: string, span?: string): void => {
    openTraceAction("exemplar", trace, span);
    showTrace(trace, span);
  };
  // A span of a hot function opens its trace with the span.
  const openProfileSpan = (trace: string, span?: string): void => {
    openTraceAction("profile", trace, span);
    showTrace(trace, span);
  };
  // Each internal link increments it: the views of this pane start again with the queries of the link.
  const [jump, setJump] = useState(0);
  // The links of this pane: an internal link and a link between the signals open their view in this pane, and the other pane stays.
  const paneLinks = useMemo((): PageLinks => {
    const open = (view: ViewLink): void => {
      if (openView(pane, view)) setJump((n) => n + 1);
    };
    return { ...page, scope: { ...page.scope, variables: { ...page.scope.variables, service, tab } }, open };
  }, [page, service, tab, openView, pane]);
  const panelLinks = panelLinksOf(links, tab);
  // The events of the charts of this pane read the range of each chart, with the service of the pane and the reload of the page.
  const chartEvents = useMemo<ChartEventSettings>(
    () => ({
      query,
      service,
      reload,
      names: eventNames === undefined ? undefined : eventNames.split(","),
      write: writeNote,
      onTrace: (trace: string) => showTrace(trace),
    }),
    [query, service, reload, eventNames, writeNote, showTrace],
  );
  return (
    <LinksContext.Provider value={paneLinks}>
    <ChartEventsContext.Provider value={chartEvents}>
      {only ? null : (
        <TabsBar>
          {TABS.map((t) => (
            <Tab
              key={t.id}
              label={t.label}
              active={tab === t.id}
              onChangeTab={() => {
                userAction("change tab", { [ATTR_TAB]: t.id });
                change({ tab: t.id });
              }}
            />
          ))}
        </TabsBar>
      )}
      {panelLinks.length > 0 ? (
        <div style={{ marginTop: 8 }}>
          <LinkBar links={panelLinks} label={`Links of the ${tab} view`} theme={theme} />
        </div>
      ) : null}
      {tab === "logs" ? <LogsView key={jump} query={query} range={range} service={service} theme={theme} reload={reload} onTrace={openTrace} logql={pane.logql} onLogql={onLogql} options={logOptions} onOptions={setLogOptions} fixed={fixed} onOpen={paneLinks.open} derivedFields={derivedFields} /> : null}
      {tab === "traces" ? (
        <TracesView
          key={jump}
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
          onTrace={(trace, span) => {
            change({ trace, span });
            if (trace !== undefined) pickTrace(trace, span);
          }}
          onOpen={paneLinks.open}
        />
      ) : null}
      {tab === "metrics" ? <MetricsView key={jump} query={query} range={range} service={service} theme={theme} reload={reload} first={pane.promql} onRun={onPromql} onOpen={paneLinks.open} onTrace={openExemplar} /> : null}
      {tab === "profiles" ? <ProfilesView query={query} range={range} service={service} theme={theme} reload={reload} onTrace={openProfileSpan} /> : null}
      {tab === "alerts" ? <AlertsView query={query} range={range} theme={theme} reload={reload} now={now} /> : null}
    </ChartEventsContext.Provider>
    </LinksContext.Provider>
  );
};

/**
 * The page: the frame and the panes. A page of at least `SPLIT_MIN_WIDTH` px can split into two panes with one time
 * range. A narrower page, for example on a phone, shows only the left pane, and keeps the right pane in its link.
 */
export const App = (props: AppProps): ReactNode => {
  const { query: pageQuery, mode: initialMode = "dark", now = Date.now, onLink, links, variables, derivedFields = DEFAULT_DERIVED_FIELDS, only = false, onPick } = props;
  // Each view reads through this log, so the inspector has the queries from before it opens. The panel alone reads the
  // records: a new record does not draw the page again. Each query has its span, and the query of the page runs in it.
  const log = useMemo(() => queryLog(tracedQuery(pageQuery)), [pageQuery]);
  const query = log.query;
  const [inspect, setInspect] = useState(false);
  const [chosenMode, setMode] = useState<ThemeMode>(initialMode);
  // A page with one view follows its host: only the host changes the theme.
  const mode = only ? initialMode : chosenMode;
  const theme = useMemo(() => createTheme({ colors: { mode } }), [mode]);
  const [panes, setPanes] = useState<Panes>(() => firstPanes(props, props.split));
  const [preset, setPreset] = useState(() => RANGE_PRESETS.find((p) => p.id === props.range)?.id ?? "1h");
  // An absolute range takes the place of the preset. A zoom, a shift, a drag on a chart or the typed range sets it.
  const [absolute, setAbsolute] = useState<TimeRange | undefined>(() =>
    props.from !== undefined && props.to !== undefined && props.to > props.from ? { fromMs: props.from, toMs: props.to } : undefined,
  );
  const [reload, setReload] = useState(0);
  const [zone, setZone] = useState<ZoneChoice>(() => (props.zone !== undefined && isZoneChoice(props.zone) ? props.zone : BROWSER_ZONE));
  const [refresh, setRefresh] = useState(() => (refreshMs(props.refresh) > 0 ? (props.refresh ?? "off") : "off"));
  // A calendar range follows the days of the zone and the time of the last load, so it moves at each reload as a preset does.
  const [calendar, setCalendar] = useState<string | undefined>(() => (absolute === undefined ? CALENDAR_RANGES.find((c) => c.id === props.range)?.id : undefined));
  // The loads that run. The auto refresh skips a tick while one runs, so slow loads do not pile up.
  const gate = useMemo<LoadGate>(() => ({ pending: 0 }), []);
  // The auto refresh loads each view again at its interval, as the Reload button does. A preset or a calendar range then
  // moves to the new time. A hidden tab skips the refresh and reads again at once when it shows again.
  const refreshClock = props.clock ?? realClock;
  useEffect(
    () =>
      startRefresh({
        clock: refreshClock,
        everyMs: refreshMs(refresh),
        onRefresh: () => setReload((n) => n + 1),
        active: () => globalThis.document?.visibilityState !== "hidden",
        busy: () => gate.pending > 0,
        onShow: (show) => {
          const doc = globalThis.document;
          if (doc === undefined) return () => {};
          const listener = (): void => {
            if (doc.visibilityState !== "hidden") show();
          };
          doc.addEventListener("visibilitychange", listener);
          return () => doc.removeEventListener("visibilitychange", listener);
        },
      }),
    [refresh, refreshClock, gate],
  );
  const [ref, width] = useWidth();
  // The range ends at the time of the last choice or reload, so the queries of one view read one range.
  const range = useMemo(() => absolute ?? (calendar === undefined ? undefined : calendarRange(calendar, now(), zone)) ?? rangeOf(preset, now()), [absolute, calendar, preset, zone, reload, now]);
  // An absolute range and a calendar range of whole days do not end at the newest record, so the live tail is off.
  const fixed = absolute !== undefined || (calendar !== undefined && !OPEN_CALENDAR.includes(calendar));
  // The time of the last load of the views. It changes at each reload and each range change.
  const loadedAt = useMemo(() => now(), [reload, range, now]);
  const pickTrace = useCallback((traceId: string, spanId?: string): void => onPick?.({ traceId, spanId: spanId ?? null, from: null, to: null }), [onPick]);
  const pickRange = useCallback((next: TimeRange): void => onPick?.({ traceId: null, spanId: null, from: next.fromMs, to: next.toMs }), [onPick]);
  const quickPick = (id: string): void => {
    if (RANGE_PRESETS.some((p) => p.id === id)) {
      pickPreset(id);
      return;
    }
    const day = calendarRange(id, now(), zone);
    if (day !== null) {
      setCalendar(id);
      setAbsolute(undefined);
      pickRange(day);
    }
  };
  const pickPreset = (id: string): void => {
    setPreset(id);
    setCalendar(undefined);
    setAbsolute(undefined);
    pickRange(rangeOf(id, now()));
  };
  // A zoom, a shift, a drag or a typed range makes a range with fixed times.
  const pickAbsolute = useCallback((next: TimeRange): void => {
    setCalendar(undefined);
    setAbsolute(next);
    pickRange(next);
  }, [pickRange]);
  const onChartRange = useCallback(
    (fromMs: number, toMs: number): void => {
      const dragged = dragRange(fromMs, toMs, now());
      if (dragged !== null) pickAbsolute(dragged);
    },
    [now, pickAbsolute],
  );
  const services = useLoad(async () => readServices(await query("services", serviceParams(range))), [query, range.fromMs, range.toMs], "services");
  const serviceOptions = [{ label: "All services", value: "" }, ...(services.state === "done" ? services.data.map((s) => ({ label: s.service, value: s.service })) : [])];
  const [left, right] = panes;
  const wide = width >= SPLIT_MIN_WIDTH;
  // A page with one view has no split view. Its link keeps the right pane, as on a narrow page.
  const split = !only && wide && right !== undefined;
  const link: ViewLink = {
    ...paneLink(left),
    range: absolute === undefined ? (calendar ?? preset) : undefined,
    from: absolute?.fromMs,
    to: absolute?.toMs,
    refresh: refresh === "off" ? undefined : refresh,
    zone: zone === BROWSER_ZONE ? undefined : zone,
    split: right === undefined ? undefined : paneLink(right),
  };
  // The page gets the link once for each view, not for each render: the search text of the link is the key.
  const search = linkSearch(link);
  useEffect(() => {
    onLink?.(link);
  }, [onLink, search]);
  // The links of the page with its time range and variables. Each pane adds its service and tab, and opens its own internal links.
  // A calendar range has no preset: its link holds its times.
  const linkPreset = absolute === undefined && calendar === undefined ? preset : undefined;
  const pageLinks = useMemo(
    (): Omit<PageLinks, "open"> => ({ options: links, scope: { range, preset: linkPreset, variables: { ...variables } }, search: globalThis.location?.search ?? "" }),
    [links, range, linkPreset, variables],
  );
  /**
   * This function opens an internal link in a pane, with its time range: its absolute range, or its preset. The host gets
   * the trace and the range of the link as picks. A page with one view does not change the view: a link to another view
   * only gives its picks. The result tells if the pane opened the link.
   */
  const openView = useCallback(
    (pane: PaneState, view: ViewLink): boolean => {
      const opens = !only || view.tab === undefined || view.tab === pane.tab;
      if (opens) setPanes((all) => changePane(all, pane.id, paneOfView(pane, view)));
      if (view.trace !== undefined) pickTrace(view.trace, view.span);
      if (view.from !== undefined && view.to !== undefined) {
        const next = { fromMs: view.from, toMs: view.to };
        if (opens) pickAbsolute(next);
        else pickRange(next);
      } else if (view.range !== undefined) {
        const day = CALENDAR_RANGES.find((c) => c.id === view.range)?.id;
        if (opens) {
          if (day === undefined) setPreset(view.range);
          setCalendar(day);
          setAbsolute(undefined);
        }
        pickRange((day === undefined ? null : calendarRange(day, now(), zone)) ?? rangeOf(view.range, now()));
      }
      return opens;
    },
    [only, now, zone, pickTrace, pickRange, pickAbsolute],
  );
  // The links in the header of the page open in the left pane.
  const leftOpen = (view: ViewLink): void => {
    openView(left, view);
  };
  const headerLinks: PageLinks = { ...pageLinks, scope: { ...pageLinks.scope, variables: { ...pageLinks.scope.variables, service: left.service, tab: left.tab } }, open: leftOpen };
  const serviceMenu = (pane: PaneState, label: string): ReactNode => (
    <ServiceMenu label={label} options={serviceOptions} value={pane.service} loading={services.state === "loading"} onChange={(service) => setPanes((all) => changePane(all, pane.id, { service }))} />
  );
  // The events of the charts: the names and the write of the page. Each pane reads them with its own service.
  const eventNames = props.eventNames?.join(",");
  const writeNote = props.writeNote;
  return (
    <ThemeContext.Provider value={theme}>
      <ZoneContext.Provider value={zone}>
      <LoadGateContext.Provider value={gate}>
      <LinksContext.Provider value={headerLinks}>
      {/* The styles of @grafana/ui assume the border-box sizing that the global styles of Grafana give. The views set
          it only inside their root, so they do not change the page that mounts them. */}
      <style>{BOX_SIZING}</style>
      <div
        data-otel-sink-ui=""
        data-mode={mode}
        data-tab={left.tab}
        data-range={absolute === undefined ? (calendar ?? preset) : "absolute"}
        data-refresh={refresh}
        data-zone={zone}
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
          <h1 style={{ fontSize: theme.typography.h3.fontSize, margin: 0 }}>{props.title ?? "Observability"}</h1>
          <div style={{ marginRight: "auto" }}>
            <LinkBar links={links?.page ?? []} label="Links of the page" theme={theme} />
          </div>
          {split ? null : serviceMenu(left, "Service")}
          <RadioButtonGroup
            aria-label="Time range"
            options={RANGE_PRESETS.filter((p) => RANGE_BUTTONS.includes(p.id)).map((p) => ({ label: p.label, value: p.id }))}
            value={absolute === undefined && calendar === undefined && RANGE_BUTTONS.includes(preset) ? preset : ""}
            onChange={pickPreset}
            size="sm"
          />
          <QuickRanges value={absolute !== undefined ? null : (calendar ?? (RANGE_BUTTONS.includes(preset) ? null : preset))} onPick={quickPick} />
          <RangeControls
            range={range}
            absolute={absolute !== undefined}
            onBack={() => pickAbsolute(shiftRange(range, -1, now()))}
            onForward={() => pickAbsolute(shiftRange(range, 1, now()))}
            onZoomOut={() => pickAbsolute(zoomOut(range, now()))}
            onAbsolute={pickAbsolute}
            zone={zone}
          />
          <ZonePicker zone={zone} nowMs={loadedAt} onZone={setZone} />
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              userAction("reload");
              setReload((n) => n + 1);
            }}
          >
            Reload
          </Button>
          <RefreshPicker value={refresh} onChange={setRefresh} />
          {refresh === "off" ? null : (
            <span data-testid="refresh-status" style={{ color: colorsOf(theme).muted, fontSize: theme.typography.bodySmall.fontSize }}>
              Every {refreshInterval(refresh)?.label ?? refresh} · updated {zonedClock(loadedAt, zone).slice(0, 8)}
            </span>
          )}
          <Button size="sm" variant={inspect ? "primary" : "secondary"} aria-pressed={inspect} onClick={() => setInspect(!inspect)}>
            Inspector
          </Button>
          {wide && !split && !only ? (
            <Button size="sm" variant="secondary" icon="columns" onClick={() => setPanes(splitPanes)}>
              Split
            </Button>
          ) : null}
          {only ? null : (
            <Button
              size="sm"
              variant="secondary"
              aria-label={mode === "dark" ? "Light theme" : "Dark theme"}
              onClick={() => setMode(mode === "dark" ? "light" : "dark")}
            >
              {mode === "dark" ? "Light" : "Dark"}
            </Button>
          )}
        </header>
        {inspect ? <Inspector log={log} theme={theme} /> : null}
        <ChartRangeContext.Provider value={onChartRange}>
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
              <Pane pane={pane} query={query} range={range} theme={theme} reload={reload} now={now} fixed={fixed} setPanes={setPanes} links={links} page={pageLinks} openView={openView} pickTrace={pickTrace} only={only} derivedFields={derivedFields} eventNames={eventNames} writeNote={writeNote} />
            </section>
          ))}
        </div>
        </ChartRangeContext.Provider>
        {props.children}
      </div>
      </LinksContext.Provider>
      </LoadGateContext.Provider>
      </ZoneContext.Provider>
    </ThemeContext.Provider>
  );
};
