/**
 * The view of a dashboard: its title bar, its rows that fold, and its panels on a grid of 24 columns. Each panel is a
 * PanelChrome of @grafana/ui with the draw of its type. Each panel reads its data through the query function of the
 * page, with a trace context for each call. Each load of a panel is a span with its query under it. A failed read shows
 * as the record of the failure with its trace. A draw that throws shows its record in its own panel, and the other panels stay. The
 * auto refresh skips a tick while a panel loads, and it pauses while the page is hidden. In the live mode, the view polls
 * the sizes of the sink, and each panel reads again when its records arrive. In the edit mode, each panel has a picker of its type and a button that opens the panel editor.
 */
import { LoadingState, type GrafanaTheme2 } from "@grafana/data";
import { Button, Icon, PanelChrome } from "@grafana/ui";
import { realClock, type Clock } from "@mark1russell7/algebra/clock";
import { Component, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  allPanels,
  changeType,
  GRID_COLUMNS,
  GRID_UNIT_PX,
  panelAnswer,
  panelFailure,
  panelRequest,
  startDashboardRefresh,
  toggleRow,
  updatePanel,
  type Dashboard,
  type DashboardPanel,
  type DashboardQuery,
  type PanelAnswer,
  type PanelFailure,
  type QueryCall,
  type VariableFailure,
} from "./dashboard.ts";
import { ChartEventsContext } from "./chart-events-view.tsx";
import type { DashboardEvents } from "./chart-events.ts";
import { eventSignals, EventsOnPanel, useDashboardEvents } from "./dashboard-events.tsx";
import { readDashboards, type DashboardSource } from "./list-panels.ts";
import { LIVE_CALL, liveRange, startLivePanels, type LiveArrivals, type LiveSignal } from "./live-panels.ts";
import { problemOf, type TimeRange } from "./model.ts";
import { PANEL_TYPES, panelType, type PanelTypeId } from "./panel-types.ts";
import { PanelEditor } from "./panel-editor.tsx";
import { PanelDraw } from "./panels.tsx";
import { expandRepeats } from "./repeat.ts";
import { dragRange } from "./range.ts";
import { colorsOf, LoadGateContext, pageHidden, useWidth, type LoadGate } from "./shared.ts";
import {
  ATTR_DASHBOARD_PANEL,
  ATTR_DASHBOARD_PANEL_TYPE,
  DB_SYSTEM_NAME_VALUE_DASHBOARD_STORE,
  pageContext,
  startDraw,
  tracedCall,
  userAction,
  type PanelDraw as DrawSpan,
} from "./telemetry.ts";
import { durationText } from "./traces.ts";
import { useVariableState, VariableBar } from "./variable-bar.tsx";
import { adhocFilters, builtinValues, fillTitle, fillValuesOf, repeatValuesOf, type AdhocFilter, type DashboardVariable, type FillValues } from "./variables.ts";
import { ChartRangeContext } from "./zoom.tsx";

/** The variables of a dashboard with none */
const NO_VARIABLES: readonly DashboardVariable[] = [];

/** The arrivals of a dashboard that is not live */
const NO_ARRIVALS: LiveArrivals = {};

/** The space between two panels, in pixels */
export const GRID_GAP_PX = 8;

/** Under this width, in pixels, each panel takes the full width, one under the other */
export const NARROW_PX = 769;

/** The props of the view of a dashboard */
export interface DashboardViewProps {
  readonly query: DashboardQuery;
  readonly dashboard: Dashboard;
  readonly range: TimeRange;
  readonly theme: GrafanaTheme2;
  /** This function gives the `traceparent` of the parent of each call. The default is the active span of the page, else a new trace for each call. */
  readonly traceparent?: (() => string) | undefined;
  /** This function gets the record of each failed read of a panel, and of each failed load of the options of a variable. */
  readonly onFailure?: ((failure: PanelFailure | VariableFailure) => void) | undefined;
  /** The search part of the link of the page. The dashboard reads the `var-<name>` keys of the values of the variables from it. */
  readonly search?: string | undefined;
  /** This function gets the search part of the link with the `var-<name>` key of each value of each variable, after each change. Each other key stays. */
  readonly onSearch?: ((search: string) => void) | undefined;
  /** This function gets the dashboard after each change: a fold of a row, or a change in the edit mode. */
  readonly onChange?: ((dashboard: Dashboard) => void) | undefined;
  /** The clock of the auto refresh. The default is the monotonic clock of the platform. */
  readonly clock?: Clock | undefined;
  /** The wall clock of the failure records, in milliseconds since the epoch. The default is `Date.now`. */
  readonly now?: (() => number) | undefined;
  /** True opens the dashboard in the edit mode */
  readonly editing?: boolean | undefined;
  /** True shows only the panels and the rows, with no title bar, for a screen on a wall */
  readonly kiosk?: boolean | undefined;
  /** The dashboards of the page, for the dashboard list panels. With none, such a panel tells that the page has no list. */
  readonly dashboards?: DashboardSource | undefined;
  /** The events of the time panels: deploys, restarts, alerts and notes. With none, the panels show no events. */
  readonly events?: DashboardEvents | undefined;
  /** True starts the live mode: each panel reads again when its records arrive. The button Live changes the mode. */
  readonly live?: boolean | undefined;
  /** This function gets the live mode after each click of the button Live, for example to keep it for the next view. */
  readonly onLive?: ((live: boolean) => void) | undefined;
  /** This function gets the range of the newest panels: the range of the dashboard, and the new range of each arrival in the live mode. */
  readonly onRange?: ((range: TimeRange) => void) | undefined;
  /**
   * This function gives the range at the time of a refresh, for a range that moves with the time, such as the last hour.
   * With none, a refresh reads the same range again.
   */
  readonly rangeNow?: (() => TimeRange) | undefined;
  /** The zoom at the start: the range of the last drag on a chart. It takes the place of `range`. */
  readonly zoom?: TimeRange | undefined;
  /** This function gets the range of each drag on a chart, and `undefined` when the person ends the zoom. */
  readonly onZoom?: ((range: TimeRange | undefined) => void) | undefined;
}

/** A range that the view holds: the range of a zoom, or the range of the last refresh. It is of one range of the page. */
interface HeldRange {
  readonly of: TimeRange;
  readonly range: TimeRange;
  readonly zoomed: boolean;
}

/** An answer with the panel type that read it. A draw of another type does not take it. */
interface KeptAnswer {
  readonly type: PanelTypeId;
  readonly answer: PanelAnswer;
}

/** The state of the load of a panel. */
/** A load that runs in the live mode keeps the last answer of the panel, so the draw stays until the new data comes. */
type PanelLoad = { readonly state: "loading"; readonly last?: KeptAnswer | undefined } | ({ readonly state: "done" } & KeptAnswer) | { readonly state: "failed"; readonly failure: PanelFailure };

/** The height of a panel of `h` units, in pixels */
export const panelHeightPx = (h: number): number => h * GRID_UNIT_PX + (h - 1) * GRID_GAP_PX;

/** This function tells if two ranges have the same times. */
const sameRange = (a: TimeRange, b: TimeRange): boolean => a.fromMs === b.fromMs && a.toMs === b.toMs;

/** The view of a dashboard */
export const DashboardView = (props: DashboardViewProps): ReactNode => {
  const { query, theme, onChange, onFailure } = props;
  const [held, setHeld] = useState<HeldRange | undefined>(() => (props.zoom === undefined ? undefined : { of: props.range, range: props.zoom, zoomed: true }));
  // A new range of the page takes the place of a zoom and of the range of a refresh.
  const holds = held !== undefined && sameRange(held.of, props.range);
  const range = holds ? held.range : props.range;
  const zoomed = holds && held.zoomed;
  const [dashboard, setDashboard] = useState(props.dashboard);
  useEffect(() => setDashboard(props.dashboard), [props.dashboard]);
  const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState(props.editing === true);
  /** The id of the panel in the panel editor, or undefined when the editor is closed */
  const [open, setOpen] = useState<string | undefined>(undefined);
  const [paused, setPaused] = useState(false);
  const [live, setLive] = useState(props.live === true);
  /** The time of the last arrival of each signal. It stays after a stop of the live mode, so the panels hold still. */
  const [arrivals, setArrivals] = useState<LiveArrivals>(NO_ARRIVALS);
  const [liveProblem, setLiveProblem] = useState<string | undefined>(undefined);
  const loading = useRef(new Set<string>());
  const [ref, width] = useWidth();
  const narrow = width > 0 && width < NARROW_PX;
  const c = colorsOf(theme);
  const change = useCallback(
    (next: Dashboard): void => {
      setDashboard(next);
      onChange?.(next);
    },
    [onChange],
  );
  const onLoading = useCallback((id: string, busy: boolean): void => {
    if (busy) loading.current.add(id);
    else loading.current.delete(id);
  }, []);
  const clock = props.clock ?? realClock;
  const events = useDashboardEvents({ events: props.events, query, traceparent: props.traceparent, reload, now: props.now ?? Date.now });
  // The reads of the events count in the gate of `useLoad`. A read that a new range or a refresh replaced does not count.
  const gate = useRef<LoadGate>({ pending: 0 });
  const busy = (): boolean => loading.current.size > 0 || gate.current.pending > 0;
  /** This function holds a range of the view until the next one, or until a new range of the page. The arrivals of the live mode end. */
  const hold = (next: Omit<HeldRange, "of"> | undefined): void => {
    setHeld(next === undefined ? undefined : { of: props.range, ...next });
    setArrivals(NO_ARRIVALS);
  };
  /** This function reads each panel again. A range that moves with the time goes to the time of the refresh. */
  const refreshPanels = (): void => {
    // A zoom keeps its times. In the live mode, the arrivals move the range of each panel.
    if (props.rangeNow !== undefined && !zoomed && !live) hold({ range: props.rangeNow(), zoomed: false });
    setReload((n) => n + 1);
  };
  const latestRefresh = useRef(refreshPanels);
  latestRefresh.current = refreshPanels;
  useEffect(() => {
    if (dashboard.refreshMs <= 0) return undefined;
    const refresh = startDashboardRefresh({
      everyMs: dashboard.refreshMs,
      clock,
      busy,
      hidden: pageHidden,
      refresh: () => latestRefresh.current(),
    });
    const onVisible = (): void => {
      setPaused(pageHidden());
      refresh.shown();
    };
    globalThis.document?.addEventListener("visibilitychange", onVisible);
    return () => {
      refresh.stop();
      globalThis.document?.removeEventListener("visibilitychange", onVisible);
    };
  }, [dashboard.refreshMs, clock]);
  const { traceparent } = props;
  const now = props.now ?? Date.now;
  const { onRange } = props;
  // A new range of the page takes the place of the range of the last arrival.
  useEffect(() => {
    setArrivals(NO_ARRIVALS);
    onRange?.(range);
  }, [range.fromMs, range.toMs]);
  useEffect(() => {
    if (!live) return undefined;
    const panels = startLivePanels({
      clock,
      read: () => tracedCall({ operation: "stats", from: pageContext(traceparent) }, ({ traceparent: sent }) => query("stats", {}, { traceparent: sent, panel: LIVE_CALL })),
      onArrive: (signals) => {
        const toMs = now();
        const times: Partial<Record<LiveSignal, number>> = Object.fromEntries(signals.map((signal) => [signal, toMs]));
        setArrivals((old) => ({ ...old, ...times }));
        onRange?.({ fromMs: toMs - (range.toMs - range.fromMs), toMs });
      },
      onProblem: (error) => setLiveProblem(error === undefined ? undefined : problemOf(error)),
      busy,
      hidden: pageHidden,
    });
    globalThis.document?.addEventListener("visibilitychange", panels.shown);
    return () => {
      panels.stop();
      setLiveProblem(undefined);
      globalThis.document?.removeEventListener("visibilitychange", panels.shown);
    };
    // A new range starts the live mode again, so each panel reads the new width at once.
  }, [live, clock, query, range.fromMs, range.toMs]);
  /** This function changes the live mode and tells the page. */
  const goLive = (on: boolean): void => {
    setLive(on);
    props.onLive?.(on);
  };
  /** A drag on the chart of a panel: each panel reads the range of the drag. */
  const zoomTo = (fromMs: number, toMs: number): void => {
    const dragged = dragRange(fromMs, toMs, now());
    if (dragged === null) return;
    userAction("zoom dashboard");
    hold({ range: dragged, zoomed: true });
    // The live mode reads up to the newest record, so a range with fixed times stops it.
    if (live) goLive(false);
    props.onZoom?.(dragged);
  };
  const endZoom = (): void => {
    userAction("reset zoom of dashboard");
    hold(props.rangeNow === undefined ? undefined : { range: props.rangeNow(), zoomed: false });
    props.onZoom?.(undefined);
  };
  const templating = dashboard.templating ?? NO_VARIABLES;
  const variables = useVariableState({ variables: templating, range, query, search: props.search, onSearch: props.onSearch, traceparent, now, onFailure });
  const { applied } = variables;
  const fill = useMemo((): FillValues => ({ ...dashboard.variables, ...fillValuesOf(templating, applied, range) }), [dashboard.variables, templating, applied, range]);
  const filters = useMemo(() => adhocFilters(templating, applied.values), [templating, applied]);
  const titles = useMemo((): FillValues => ({ ...dashboard.variables, ...applied.values }), [dashboard.variables, applied]);
  /** The copies of repeated rows whose fold differs from the fold of their source row */
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(() => new Set());
  const sections = useMemo(
    () =>
      expandRepeats(dashboard, (name) => repeatValuesOf(applied.values[name] ?? dashboard.variables[name], applied.options[name] ?? [])).map((section) =>
        section.row?.repeatOf !== undefined && flipped.has(section.row.id) ? { ...section, row: { ...section.row, collapsed: !section.row.collapsed } } : section,
      ),
    [dashboard, applied, flipped],
  );
  const toggle = (row: { readonly id: string; readonly repeatOf?: string | undefined }): void => {
    if (row.repeatOf === undefined) change(toggleRow(dashboard, row.id));
    else
      setFlipped((old) => {
        const next = new Set(old);
        if (!next.delete(row.id)) next.add(row.id);
        return next;
      });
  };
  const column = (width - (GRID_COLUMNS - 1) * GRID_GAP_PX) / GRID_COLUMNS;
  const panelWidth = (w: number): number => (narrow ? width : Math.floor(w * column + (w - 1) * GRID_GAP_PX));
  const edited = open === undefined ? undefined : allPanels(dashboard).find((panel) => panel.id === open);
  if (edited !== undefined)
    return (
      <LoadGateContext.Provider value={gate.current}>
      <ChartEventsContext.Provider value={events}>
      <ChartRangeContext.Provider value={zoomTo}>
        <PanelEditor
          panel={edited}
          query={query}
          range={range}
          variables={fill}
          filters={filters}
          theme={theme}
          traceparent={traceparent}
          now={now}
          onFailure={onFailure}
          dashboards={props.dashboards}
          onApply={(panel) => {
            change(updatePanel(dashboard, edited.id, () => panel));
            setOpen(undefined);
          }}
          onDiscard={() => setOpen(undefined)}
        />
      </ChartRangeContext.Provider>
      </ChartEventsContext.Provider>
      </LoadGateContext.Provider>
    );
  return (
    <LoadGateContext.Provider value={gate.current}>
    <ChartEventsContext.Provider value={events}>
    <div ref={ref} data-view="dashboard" data-zoomed={zoomed ? "" : undefined} style={{ display: "grid", gap: GRID_GAP_PX }}>
      <div data-testid="dashboard-bar" hidden={props.kiosk === true} style={{ display: props.kiosk === true ? "none" : "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <h2 style={{ margin: 0, fontSize: theme.typography.h4.fontSize, flex: "1 1 auto" }}>{dashboard.title}</h2>
        {dashboard.refreshMs > 0 ? (
          <span data-testid="refresh-state" style={{ color: c.muted, fontSize: theme.typography.bodySmall.fontSize }}>
            {paused ? "Auto refresh paused: the page is hidden" : `Auto refresh each ${durationText(dashboard.refreshMs)}`}
          </span>
        ) : null}
        {liveProblem === undefined ? null : (
          <span role="status" data-testid="live-problem" style={{ color: theme.colors.warning.text, fontSize: theme.typography.bodySmall.fontSize }}>
            {`The live read failed. It tries again in 2 s: ${liveProblem}`}
          </span>
        )}
        {zoomed ? (
          <Button size="sm" variant="secondary" icon="times" tooltip="Show the time range of the page again" onClick={endZoom}>
            Reset zoom
          </Button>
        ) : null}
        <Button
          size="sm"
          variant={live ? "primary" : "secondary"}
          icon={live ? "square-shape" : "play"}
          aria-pressed={live}
          tooltip="Read each panel again when its records arrive"
          onClick={() => {
            userAction(live ? "stop live dashboard" : "start live dashboard");
            // The live mode ends at the newest record, so it ends a zoom.
            if (!live && zoomed) endZoom();
            goLive(!live);
          }}
        >
          {live ? "Stop live" : "Live"}
        </Button>
        <Button size="sm" variant="secondary" icon="sync" onClick={() => {
            userAction("refresh dashboard");
            refreshPanels();
          }}>
          Refresh
        </Button>
        <Button size="sm" variant={editing ? "primary" : "secondary"} icon="pen" aria-pressed={editing} onClick={() => setEditing((on) => !on)}>
          {editing ? "Done" : "Edit"}
        </Button>
      </div>
      <VariableBar variables={templating} state={variables.state} loading={variables.loading} failures={variables.failures} theme={theme} onPick={variables.pick} />
      {width <= 0 ? null : !variables.ready ? (
        <span data-testid="variables-loading" style={{ color: c.muted }}>
          Loading the options of the variables
        </span>
      ) : (
        sections.map((section) => {
          const row = section.row;
          const rowTitle = row === undefined ? "" : fillTitle(row.title, { ...titles, ...(row.scopedVars ?? {}) });
          return (
            <section key={row?.id ?? "top"} data-section={row?.id ?? "top"} aria-label={rowTitle || dashboard.title}>
              {row === undefined ? null : <RowTitle title={rowTitle} collapsed={row.collapsed} count={section.panels.length} theme={theme} onToggle={() => toggle(row)} />}
              {row?.collapsed === true ? null : (
                <div
                  style={
                    narrow
                      ? { display: "grid", gap: GRID_GAP_PX }
                      : { display: "grid", gap: GRID_GAP_PX, gridTemplateColumns: `repeat(${GRID_COLUMNS}, minmax(0, 1fr))`, gridAutoRows: GRID_UNIT_PX }
                  }
                >
                  {section.panels.map((panel) => {
                    const shown = liveRange(range, arrivals, panel, eventSignals(panel.type, events));
                    return (
                      <div
                        key={panel.id}
                        style={narrow ? {} : { gridColumn: `${panel.gridPos.x + 1} / span ${panel.gridPos.w}`, gridRow: `${panel.gridPos.y + 1} / span ${panel.gridPos.h}`, minWidth: 0 }}
                      >
                        <ChartRangeContext.Provider value={zoomTo}>
                          <PanelBox
                            panel={panel}
                            query={query}
                            range={shown}
                            variables={shown === range ? fill : { ...fill, ...builtinValues(shown) }}
                            keep={live || dashboard.refreshMs > 0}
                            filters={filters}
                            title={fillTitle(panel.title, { ...titles, ...(panel.scopedVars ?? {}) })}
                            theme={theme}
                            width={panelWidth(panel.gridPos.w)}
                            height={panelHeightPx(panel.gridPos.h)}
                            reload={reload}
                            editing={editing && props.kiosk !== true}
                            traceparent={traceparent}
                            now={now}
                            onLoading={onLoading}
                            onFailure={onFailure}
                            dashboards={props.dashboards}
                            onType={(type) => change(updatePanel(dashboard, panel.repeatOf ?? panel.id, (one) => changeType(one, type)))}
                            onEdit={() => {
                              userAction("edit panel", { [ATTR_DASHBOARD_PANEL]: panel.repeatOf ?? panel.id });
                              setOpen(panel.repeatOf ?? panel.id);
                            }}
                          />
                        </ChartRangeContext.Provider>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })
      )}
    </div>
    </ChartEventsContext.Provider>
    </LoadGateContext.Provider>
  );
};

/** The title of a row, as a button that folds the row or opens it */
const RowTitle = ({ title, collapsed, count, theme, onToggle }: { readonly title: string; readonly collapsed: boolean; readonly count: number; readonly theme: GrafanaTheme2; readonly onToggle: () => void }): ReactNode => {
  const c = colorsOf(theme);
  return (
    <button
      type="button"
      aria-expanded={!collapsed}
      onClick={onToggle}
      style={{ display: "flex", gap: 8, alignItems: "center", width: "100%", margin: "4px 0 8px", padding: "4px 0", border: 0, borderBottom: `1px solid ${c.border}`, background: "none", color: c.text, cursor: "pointer", fontSize: theme.typography.h5.fontSize, textAlign: "left" }}
    >
      <Icon name={collapsed ? "angle-right" : "angle-down"} aria-hidden="true" />
      <span style={{ flex: "1 1 auto" }}>{title || "Row"}</span>
      {collapsed ? <span style={{ color: c.muted, fontSize: theme.typography.bodySmall.fontSize }}>{`${count} panel${count === 1 ? "" : "s"}`}</span> : null}
    </button>
  );
};

/** The props of one panel of a dashboard */
export interface PanelBoxProps {
  readonly panel: DashboardPanel;
  readonly query: DashboardQuery;
  readonly range: TimeRange;
  /** The value of each variable for the query, with the built-in values of the time range */
  readonly variables: FillValues;
  /** The ad hoc filters of the dashboard */
  readonly filters: readonly AdhocFilter[];
  /** The title, with the values of the variables */
  readonly title: string;
  readonly theme: GrafanaTheme2;
  readonly width: number;
  readonly height: number;
  readonly reload: number;
  /** True keeps the draw of the last answer while the next one loads */
  readonly keep?: boolean | undefined;
  readonly editing: boolean;
  readonly traceparent: (() => string) | undefined;
  readonly now: () => number;
  readonly onLoading: (id: string, busy: boolean) => void;
  readonly onFailure: ((failure: PanelFailure) => void) | undefined;
  /** The dashboards of the page, for a dashboard list panel */
  readonly dashboards?: DashboardSource | undefined;
  readonly onType: (type: PanelTypeId) => void;
  /** This function opens the panel editor. With none, the edit mode has no button "Edit". */
  readonly onEdit?: (() => void) | undefined;
}

/** This function gives the last answer of a load for a draw of the type `type`, or undefined. */
const keptAnswer = (load: PanelLoad, type: PanelTypeId): KeptAnswer | undefined => {
  const last = load.state === "done" ? load : load.state === "loading" ? load.last : undefined;
  return last?.type === type ? { type, answer: last.answer } : undefined;
};

/** One panel: its chrome, its load and its draw. The panel editor draws its preview with it. */
export const PanelBox = ({ panel, query, range, variables, filters, title, theme, width, height, reload, keep, editing, traceparent, now, onLoading, onFailure, dashboards, onType, onEdit }: PanelBoxProps): ReactNode => {
  const request = useMemo(() => panelRequest(panel, range, variables, filters), [panel, range, variables, filters]);
  const key = JSON.stringify(request ?? null);
  const [load, setLoad] = useState<PanelLoad>({ state: "loading" });
  // The call of the last read. A draw failure names its trace.
  const call = useRef<QueryCall | undefined>(undefined);
  // The span of the last draw, and the load that waits for its commit
  const last = useRef<DrawSpan | undefined>(undefined);
  const settled = useRef<{ readonly load: PanelLoad; readonly draw: DrawSpan } | undefined>(undefined);
  const drawStart = (): DrawSpan => startDraw("dashboard panel", { from: pageContext(traceparent), attributes: { [ATTR_DASHBOARD_PANEL]: panel.id, [ATTR_DASHBOARD_PANEL_TYPE]: panel.type } });
  useEffect(() => {
    const source = panelType(panel.type).data === "dashboards" ? dashboards : undefined;
    let one: QueryCall | undefined;
    /** One call of the page in the draw, with a span of its own. The page gets the trace of that span. */
    const send = <T,>(draw: DrawSpan, of: Omit<Parameters<typeof tracedCall>[0], "from">, work: (sent: QueryCall) => Promise<T>): Promise<T> =>
      tracedCall({ ...of, from: draw.context }, ({ traceparent: sent }) => {
        one = { traceparent: sent, panel: panel.id };
        call.current = one;
        return work(one);
      });
    /** The read of the panel: the dashboards of the page, or the request to the sink */
    const read =
      source !== undefined
        ? async (draw: DrawSpan): Promise<PanelAnswer> => ({
            kind: "dashboards",
            dashboards: await send(draw, { system: DB_SYSTEM_NAME_VALUE_DASHBOARD_STORE, operation: "dashboards" }, (sent) => readDashboards(source, sent)),
          })
        : request === undefined
          ? undefined
          : async (draw: DrawSpan): Promise<PanelAnswer> =>
              panelAnswer(panel.type, request, await send(draw, { operation: request.route, text: request.params["query"] }, (sent) => query(request.route, request.params, sent)));
    if (read === undefined) {
      call.current = undefined;
      last.current = undefined;
      setLoad({ state: "done", type: panel.type, answer: { kind: "none" } });
      return undefined;
    }
    let live = true;
    const draw = drawStart();
    last.current = draw;
    setLoad((old) => ({ state: "loading", last: keep === true ? keptAnswer(old, panel.type) : undefined }));
    onLoading(panel.id, true);
    const settle = (next: PanelLoad): void => {
      settled.current = { load: next, draw };
      setLoad(next);
    };
    read(draw)
      .then(
        (answer) => {
          if (live) settle({ state: "done", type: panel.type, answer });
        },
        (error: unknown) => {
          draw.fail(error);
          const failure = panelFailure(panel, request, one, error, now());
          onFailure?.(failure);
          if (live) settle({ state: "failed", failure });
        },
      )
      .finally(() => onLoading(panel.id, false));
    return () => {
      live = false;
      onLoading(panel.id, false);
      draw.drop();
    };
    // The key is the request. A new panel type needs a new decode of the answer.
  }, [key, panel.type, reload, query, dashboards]);
  // The span of a draw ends after React commits its data or its problem.
  useEffect(() => {
    const open = settled.current;
    if (open?.load !== load) return;
    settled.current = undefined;
    open.draw.end();
  }, [load]);
  const failureOf = (error: unknown): PanelFailure => {
    // A panel with no query, for example a text panel, has no span before its draw fails.
    const draw = last.current ?? drawStart();
    draw.fail(error);
    if (last.current === undefined) draw.end();
    return panelFailure(panel, request, call.current, error, now(), "draw");
  };
  const shown = load.state === "failed" ? undefined : load.state === "done" ? load.answer : load.last?.answer;
  const loadingState = load.state === "loading" ? LoadingState.Loading : load.state === "failed" ? LoadingState.Error : LoadingState.Done;
  return (
    <div data-panel={panel.id} data-type={panel.type} data-state={load.state}>
      <PanelChrome
        width={width}
        height={height}
        title={title}
        {...(panel.description === undefined ? {} : { description: panel.description })}
        loadingState={loadingState}
        {...(load.state === "failed" ? { statusMessage: load.failure.message } : {})}
        actions={
          editing ? (
            <div style={{ display: "flex", gap: 4 }}>
              {onEdit === undefined ? null : (
                <Button size="sm" variant="secondary" fill="outline" icon="pen" aria-label={`Edit panel ${panel.title || panel.id}`} onClick={onEdit}>
                  Edit
                </Button>
              )}
              <TypePicker type={panel.type} theme={theme} onPick={onType} />
            </div>
          ) : undefined
        }
      >
        {(innerWidth, innerHeight) => (
          <div style={{ width: innerWidth, height: innerHeight, overflow: "auto" }}>
            {/* The events are outside the draw, so the filter of the kinds stays when the panel reads again. */}
            <EventsOnPanel type={panel.type} range={range} theme={theme} height={innerHeight}>
              {(drawHeight) =>
                load.state === "failed" ? (
                  <FailureView failure={load.failure} theme={theme} />
                ) : shown !== undefined ? (
                  <DrawBoundary panel={panel} answer={shown} failureOf={failureOf} onFailure={onFailure} theme={theme}>
                    <PanelDraw panel={panel} answer={shown} range={range} theme={theme} width={innerWidth} height={drawHeight} onOpenDashboard={dashboards?.open} />
                  </DrawBoundary>
                ) : null
              }
            </EventsOnPanel>
          </div>
        )}
      </PanelChrome>
    </div>
  );
};

/** The props of the error boundary of the draw of a panel */
interface DrawBoundaryProps {
  /** The panel and the answer of its draw. A change of one of them clears the failure, so the next draw runs. */
  readonly panel: DashboardPanel;
  readonly answer: PanelAnswer;
  /** This function reports a draw that threw on the span of the draw, and gives its record. */
  readonly failureOf: (error: unknown) => PanelFailure;
  readonly onFailure: ((failure: PanelFailure) => void) | undefined;
  readonly theme: GrafanaTheme2;
  readonly children: ReactNode;
}

interface DrawBoundaryState {
  readonly panel: DashboardPanel;
  readonly answer: PanelAnswer;
  readonly failed: boolean;
  readonly failure: PanelFailure | undefined;
}

/**
 * The error boundary of the draw of one panel. A draw that throws shows the record of the failure in its panel, and
 * the page gets the record through `onFailure`. The other panels of the dashboard stay.
 */
class DrawBoundary extends Component<DrawBoundaryProps, DrawBoundaryState> {
  override state: DrawBoundaryState = { panel: this.props.panel, answer: this.props.answer, failed: false, failure: undefined };

  static getDerivedStateFromProps(props: DrawBoundaryProps, state: DrawBoundaryState): Partial<DrawBoundaryState> | null {
    return props.panel === state.panel && props.answer === state.answer ? null : { panel: props.panel, answer: props.answer, failed: false, failure: undefined };
  }

  static getDerivedStateFromError(): Partial<DrawBoundaryState> {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    const failure = this.props.failureOf(error);
    this.setState({ failure });
    this.props.onFailure?.(failure);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return this.state.failure === undefined ? null : <FailureView failure={this.state.failure} theme={this.props.theme} />;
  }
}

/** The record of a failed read or draw: the problem, the route, the position in the query and the trace of the call */
const FailureView = ({ failure, theme }: { readonly failure: PanelFailure; readonly theme: GrafanaTheme2 }): ReactNode => {
  const c = colorsOf(theme);
  const red = theme.visualization.getColorByName("red");
  return (
    <div
      role="alert"
      data-testid="panel-failure"
      data-stage={failure.stage}
      data-trace={failure.traceId}
      style={{ borderLeft: `3px solid ${red}`, padding: "4px 8px", display: "grid", gap: 2, fontSize: theme.typography.bodySmall.fontSize }}
    >
      <strong>{failure.stage === "draw" ? "The draw of this panel failed" : "The read of this panel failed"}</strong>
      <span style={{ overflowWrap: "anywhere" }}>{failure.message}</span>
      <dl aria-label="Failure" style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr)", gap: "0 8px", margin: 0, color: c.muted }}>
        <dt>Route</dt>
        <dd style={{ margin: 0 }}>{failure.route ?? "none"}</dd>
        {failure.position === undefined ? null : (
          <>
            <dt>Position</dt>
            <dd style={{ margin: 0 }}>{failure.position}</dd>
          </>
        )}
        <dt>Trace</dt>
        <dd style={{ margin: 0, fontFamily: theme.typography.fontFamilyMonospace, overflowWrap: "anywhere" }}>{failure.traceId || "none"}</dd>
      </dl>
    </div>
  );
};

/** The picker of the type of a panel in the edit mode: a button that opens the list of the types of the catalog */
const TypePicker = ({ type, theme, onPick }: { readonly type: PanelTypeId; readonly theme: GrafanaTheme2; readonly onPick: (type: PanelTypeId) => void }): ReactNode => {
  const [open, setOpen] = useState(false);
  const id = useId();
  const c = colorsOf(theme);
  return (
    <div style={{ position: "relative" }}>
      <Button size="sm" variant="secondary" fill="outline" aria-expanded={open} aria-controls={id} onClick={() => setOpen((on) => !on)}>
        {`Type: ${panelType(type).name}`}
      </Button>
      {open ? (
        <div
          id={id}
          role="radiogroup"
          aria-label="Panel type"
          style={{ position: "absolute", right: 0, top: "100%", zIndex: 10, width: 260, maxHeight: 320, overflowY: "auto", padding: 4, background: c.canvas, border: `1px solid ${c.border}`, borderRadius: 2, boxShadow: theme.shadows.z3 }}
        >
          {PANEL_TYPES.map((one) => (
            <button
              key={one.id}
              type="button"
              role="radio"
              aria-checked={one.id === type}
              data-pick={one.id}
              onClick={() => {
                setOpen(false);
                if (one.id !== type) onPick(one.id);
              }}
              style={{ display: "grid", width: "100%", textAlign: "left", padding: "4px 6px", border: 0, borderRadius: 2, cursor: "pointer", color: c.text, background: one.id === type ? c.border : "none" }}
            >
              <span style={{ fontWeight: 500 }}>{one.name}</span>
              <span style={{ color: c.muted, fontSize: theme.typography.bodySmall.fontSize }}>{one.hint}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
};
