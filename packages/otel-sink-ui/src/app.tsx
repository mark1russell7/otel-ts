/**
 * The page of the views: the frame (time range, service, theme, tabs) and the logs view. The views of traces, metrics
 * and profiles come in the next versions. Their tabs show what comes.
 */
import { applyFieldOverrides, createTheme, dateTime, FieldColorModeId, FieldType, toDataFrame, type DataFrame, type GrafanaTheme2 } from "@grafana/data";
import { GraphDrawStyle, LegendDisplayMode, StackingMode } from "@grafana/schema";
import { Alert, Badge, type BadgeColor, Button, Combobox, EmptyState, RadioButtonGroup, Tab, TabsBar, ThemeContext, TimeSeries } from "@grafana/ui";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import {
  levelOf,
  LOG_LIMIT,
  logParams,
  logVolume,
  problemOf,
  RANGE_PRESETS,
  rangeOf,
  readLogs,
  readServices,
  serviceParams,
  severityName,
  type LogRow,
  type SinkQuery,
  type TimeRange,
} from "./model.ts";

/** The tabs of the page */
export type TabId = "logs" | "traces" | "metrics" | "profiles";

/** The light or dark theme of Grafana */
export type ThemeMode = "light" | "dark";

/** The properties of the page */
export interface AppProps {
  readonly query: SinkQuery;
  readonly mode?: ThemeMode | undefined;
  /** The clock of the time ranges. The default is `Date.now`. */
  readonly now?: (() => number) | undefined;
  readonly tab?: TabId | undefined;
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

/**
 * The colors that the views read from a theme. The theme types of @grafana/data 13.3.2 come from its zod schemas.
 * With the zod of the workspace, each color type is optional, and each badge color type is `never`. The function
 * createTheme fills each color at run time. Remove this reader when the types of a next Grafana version resolve.
 */
interface Colors {
  readonly canvas: string;
  readonly text: string;
  readonly muted: string;
  readonly border: string;
}

const colorsOf = (theme: GrafanaTheme2): Colors => {
  const c = theme.colors as unknown as {
    readonly background: { readonly canvas: string };
    readonly text: { readonly primary: string; readonly secondary: string };
    readonly border: { readonly weak: string };
  };
  return { canvas: c.background.canvas, text: c.text.primary, muted: c.text.secondary, border: c.border.weak };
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

/** This hook gives the width of an element, and follows its changes. */
const useWidth = (): [RefObject<HTMLDivElement | null>, number] => {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (element === null) return undefined;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver((entries) => setWidth(Math.floor(entries[0]?.contentRect.width ?? element.clientWidth)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
};

/** The state of one query: loading, its data, or its problem */
type Load<T> = { readonly state: "loading" } | { readonly state: "done"; readonly data: T } | { readonly state: "failed"; readonly problem: string };

/** This hook starts a query again when one of its keys changes. A late answer of an older run is dropped. */
const useLoad = <T,>(run: () => Promise<T>, keys: readonly unknown[]): Load<T> => {
  const [load, setLoad] = useState<Load<T>>({ state: "loading" });
  useEffect(() => {
    let live = true;
    setLoad({ state: "loading" });
    run().then(
      (data) => live && setLoad({ state: "done", data }),
      (error: unknown) => live && setLoad({ state: "failed", problem: problemOf(error) }),
    );
    return () => {
      live = false;
    };
    // The keys are the inputs of `run`.
  }, keys);
  return load;
};

const timeText = (ms: number): string => {
  const d = new Date(ms);
  const pad = (n: number, w = 2): string => String(n).padStart(w, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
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
  readonly onTrace: (traceId: string) => void;
}

/** The logs view: the severity filter, the log volume and the records, newest first */
const LogsView = ({ query, range, service, theme, reload, onTrace }: LogsProps): ReactNode => {
  const [severity, setSeverity] = useState(0);
  const [ref, width] = useWidth();
  const load = useLoad(
    async () => readLogs(await query("logs", logParams({ range, service, severity: severity === 0 ? undefined : severity }))),
    [query, range.fromMs, range.toMs, service, severity, reload],
  );
  const narrow = width > 0 && width < 640;
  const rows = load.state === "done" ? load.data : [];
  const frames = useMemo(() => volumeFrame(rows, range, theme, narrow ? 24 : 60), [rows, range, theme, narrow]);
  const muted: CSSProperties = { color: colorsOf(theme).muted };
  return (
    <div ref={ref} data-view="logs">
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", margin: "12px 0" }}>
        <RadioButtonGroup aria-label="Least severity" options={SEVERITY_FILTERS} value={severity} onChange={setSeverity} size="sm" />
        <span style={muted} data-testid="log-count">
          {load.state === "loading" ? "Loading…" : load.state === "done" ? `${rows.length} records${rows.length >= LOG_LIMIT ? ` (the newest ${LOG_LIMIT})` : ""}` : ""}
        </span>
      </div>
      {load.state === "failed" ? <Alert severity="error" title="The logs query failed">{load.problem}</Alert> : null}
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
      {load.state === "done" && rows.length === 0 ? (
        <EmptyState variant="not-found" message="No log records in this range" hideImage={narrow}>
          Pick a longer range, another service or a lower severity.
        </EmptyState>
      ) : null}
      <ol style={{ listStyle: "none", margin: "12px 0 0", padding: 0, fontSize: theme.typography.bodySmall.fontSize }} aria-label="Log records">
        {rows.map((row, i) => (
          <LogLine key={`${row.timeMs}-${i}`} row={row} theme={theme} narrow={narrow} onTrace={onTrace} />
        ))}
      </ol>
    </div>
  );
};

interface LineProps {
  readonly row: LogRow;
  readonly theme: GrafanaTheme2;
  readonly narrow: boolean;
  readonly onTrace: (traceId: string) => void;
}

/** One log record: the time, the level, the service, the body and the link to its trace */
const LogLine = ({ row, theme, narrow, onTrace }: LineProps): ReactNode => {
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
      <span style={{ fontFamily: theme.typography.fontFamilyMonospace, wordBreak: "break-word", ...(narrow ? { gridRow: 2, gridColumn: "1 / -1" } : {}) }}>{row.body}</span>
      {traceId === null ? (
        <span />
      ) : (
        <Button size="sm" variant="secondary" fill="text" onClick={() => onTrace(traceId)} title={`Trace ${traceId}`}>
          Trace
        </Button>
      )}
    </li>
  );
};

/** The tab of a view that comes in a next version */
const Coming = ({ what, detail }: { readonly what: string; readonly detail?: string | undefined }): ReactNode => (
  <div style={{ marginTop: 24 }}>
    <EmptyState variant="call-to-action" message={`The ${what} view comes next`}>
      {detail}
    </EmptyState>
  </div>
);

/**
 * The parts of the global styles of Grafana that @grafana/ui assumes, only inside the root of the views. The first is
 * border-box sizing. The second makes buttons take the text color of their parent: the legend items are buttons.
 * `:where` gives the rules no specificity, so each class of @grafana/ui wins over them.
 */
const BOX_SIZING = [
  ":where([data-otel-sink-ui]), :where([data-otel-sink-ui]) *, :where([data-otel-sink-ui]) *::before, :where([data-otel-sink-ui]) *::after { box-sizing: border-box; }",
  ":where([data-otel-sink-ui]) :where(button) { color: inherit; font: inherit; }",
].join("\n");

/** The page: the frame and the selected view */
export const App = ({ query, mode: initialMode = "dark", now = Date.now, tab: initialTab = "logs" }: AppProps): ReactNode => {
  const [mode, setMode] = useState<ThemeMode>(initialMode);
  const theme = useMemo(() => createTheme({ colors: { mode } }), [mode]);
  const [tab, setTab] = useState<TabId>(initialTab);
  const [preset, setPreset] = useState("1h");
  const [service, setService] = useState("");
  const [reload, setReload] = useState(0);
  const [traceId, setTraceId] = useState<string | undefined>(undefined);
  // The range ends at the time of the last choice or reload, so the queries of one view read one range.
  const range = useMemo(() => rangeOf(preset, now()), [preset, reload, now]);
  const services = useLoad(async () => readServices(await query("services", serviceParams(range))), [query, range.fromMs, range.toMs]);
  const serviceOptions = [{ label: "All services", value: "" }, ...(services.state === "done" ? services.data.map((s) => ({ label: s.service, value: s.service })) : [])];
  const openTrace = (id: string): void => {
    setTraceId(id);
    setTab("traces");
  };
  return (
    <ThemeContext.Provider value={theme}>
      {/* The styles of @grafana/ui assume the border-box sizing that the global styles of Grafana give. The views set
          it only inside their root, so they do not change the page that mounts them. */}
      <style>{BOX_SIZING}</style>
      <div
        data-otel-sink-ui=""
        data-mode={mode}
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
          {/* The Combobox fills its box: a box of fixed width keeps it inside the header. */}
          <div style={{ width: 200, flex: "0 0 auto" }}>
            <Combobox
              aria-label="Service"
              options={serviceOptions}
              value={service}
              onChange={(option) => setService(option.value)}
              loading={services.state === "loading"}
            />
          </div>
          <RadioButtonGroup aria-label="Time range" options={RANGE_PRESETS.map((p) => ({ label: p.label, value: p.id }))} value={preset} onChange={setPreset} size="sm" />
          <Button size="sm" variant="secondary" onClick={() => setReload((n) => n + 1)}>
            Reload
          </Button>
          <Button
            size="sm"
            variant="secondary"
            aria-label={mode === "dark" ? "Light theme" : "Dark theme"}
            onClick={() => setMode(mode === "dark" ? "light" : "dark")}
          >
            {mode === "dark" ? "Light" : "Dark"}
          </Button>
        </header>
        <TabsBar>
          {TABS.map((t) => (
            <Tab key={t.id} label={t.label} active={tab === t.id} onChangeTab={() => setTab(t.id)} />
          ))}
        </TabsBar>
        {tab === "logs" ? <LogsView query={query} range={range} service={service} theme={theme} reload={reload} onTrace={openTrace} /> : null}
        {tab === "traces" ? (
          <Coming what="trace" detail={traceId === undefined ? "Search, the span waterfall and span details." : `It opens trace ${traceId}: the span waterfall and span details.`} />
        ) : null}
        {tab === "metrics" ? <Coming what="metrics" detail="A metric picker, the chart over the time range and the traces of a point." /> : null}
        {tab === "profiles" ? <Coming what="profiles" detail="The flame graph of the CPU profiles of a service." /> : null}
      </div>
    </ThemeContext.Provider>
  );
};
