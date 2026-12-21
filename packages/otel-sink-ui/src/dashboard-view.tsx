/**
 * The view of a dashboard: its title bar, its rows that fold, and its panels on a grid of 24 columns. Each panel is a
 * PanelChrome of @grafana/ui with the draw of its type. Each panel reads its data through the query function of the
 * page, with a new trace context for each call. A failed read shows as the record of the failure with its trace. A
 * draw that throws shows its record in its own panel, and the other panels stay. The
 * auto refresh skips a tick while a panel loads, and it pauses while the page is hidden. In the edit mode, each panel
 * has a picker of its type and a button that opens the panel editor.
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
  newTraceparent,
  panelAnswer,
  panelFailure,
  panelRequest,
  sectionsOf,
  startRefresh,
  toggleRow,
  updatePanel,
  type Dashboard,
  type DashboardPanel,
  type DashboardQuery,
  type PanelAnswer,
  type PanelFailure,
  type QueryCall,
} from "./dashboard.ts";
import type { TimeRange } from "./model.ts";
import { PANEL_TYPES, panelType, type PanelTypeId } from "./panel-types.ts";
import { PanelEditor } from "./panel-editor.tsx";
import { PanelDraw } from "./panels.tsx";
import { colorsOf, useWidth } from "./shared.ts";
import { durationText } from "./traces.ts";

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
  /** This function gives the `traceparent` of each call. The default is a new root trace context for each call. */
  readonly traceparent?: (() => string) | undefined;
  /** This function gets the record of each failed read of a panel. */
  readonly onFailure?: ((failure: PanelFailure) => void) | undefined;
  /** This function gets the dashboard after each change: a fold of a row, or a change in the edit mode. */
  readonly onChange?: ((dashboard: Dashboard) => void) | undefined;
  /** The clock of the auto refresh. The default is the monotonic clock of the platform. */
  readonly clock?: Clock | undefined;
  /** The wall clock of the failure records, in milliseconds since the epoch. The default is `Date.now`. */
  readonly now?: (() => number) | undefined;
  /** True opens the dashboard in the edit mode */
  readonly editing?: boolean | undefined;
}

/** The state of the load of a panel */
type PanelLoad = { readonly state: "loading" } | { readonly state: "done"; readonly answer: PanelAnswer } | { readonly state: "failed"; readonly failure: PanelFailure };

/** This function tells if the page is hidden. With no document, it is not. */
const pageHidden = (): boolean => globalThis.document?.visibilityState === "hidden";

/** The height of a panel of `h` units, in pixels */
export const panelHeightPx = (h: number): number => h * GRID_UNIT_PX + (h - 1) * GRID_GAP_PX;

/** The view of a dashboard */
export const DashboardView = (props: DashboardViewProps): ReactNode => {
  const { query, range, theme, onChange, onFailure } = props;
  const [dashboard, setDashboard] = useState(props.dashboard);
  useEffect(() => setDashboard(props.dashboard), [props.dashboard]);
  const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState(props.editing === true);
  /** The id of the panel in the panel editor, or undefined when the editor is closed */
  const [open, setOpen] = useState<string | undefined>(undefined);
  const [paused, setPaused] = useState(false);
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
  useEffect(() => {
    if (dashboard.refreshMs <= 0) return undefined;
    const refresh = startRefresh({
      everyMs: dashboard.refreshMs,
      clock,
      busy: () => loading.current.size > 0,
      hidden: pageHidden,
      refresh: () => setReload((n) => n + 1),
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
  const sections = useMemo(() => sectionsOf(dashboard), [dashboard]);
  const traceparent = props.traceparent ?? newTraceparent;
  const now = props.now ?? Date.now;
  const column = (width - (GRID_COLUMNS - 1) * GRID_GAP_PX) / GRID_COLUMNS;
  const panelWidth = (w: number): number => (narrow ? width : Math.floor(w * column + (w - 1) * GRID_GAP_PX));
  const edited = open === undefined ? undefined : allPanels(dashboard).find((panel) => panel.id === open);
  if (edited !== undefined)
    return (
      <PanelEditor
        panel={edited}
        query={query}
        range={range}
        variables={dashboard.variables}
        theme={theme}
        traceparent={traceparent}
        now={now}
        onFailure={onFailure}
        onApply={(panel) => {
          change(updatePanel(dashboard, edited.id, () => panel));
          setOpen(undefined);
        }}
        onDiscard={() => setOpen(undefined)}
      />
    );
  return (
    <div ref={ref} data-view="dashboard" style={{ display: "grid", gap: GRID_GAP_PX }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <h2 style={{ margin: 0, fontSize: theme.typography.h4.fontSize, flex: "1 1 auto" }}>{dashboard.title}</h2>
        {dashboard.refreshMs > 0 ? (
          <span data-testid="refresh-state" style={{ color: c.muted, fontSize: theme.typography.bodySmall.fontSize }}>
            {paused ? "Auto refresh paused: the page is hidden" : `Auto refresh each ${durationText(dashboard.refreshMs)}`}
          </span>
        ) : null}
        <Button size="sm" variant="secondary" icon="sync" onClick={() => setReload((n) => n + 1)}>
          Refresh
        </Button>
        <Button size="sm" variant={editing ? "primary" : "secondary"} icon="pen" aria-pressed={editing} onClick={() => setEditing((on) => !on)}>
          {editing ? "Done" : "Edit"}
        </Button>
      </div>
      {width <= 0
        ? null
        : sections.map((section) => (
            <section key={section.row?.id ?? "top"} data-section={section.row?.id ?? "top"} aria-label={section.row?.title || dashboard.title}>
              {section.row === undefined ? null : (
                <RowTitle title={section.row.title} collapsed={section.row.collapsed} count={section.panels.length} theme={theme} onToggle={() => change(toggleRow(dashboard, section.row?.id ?? ""))} />
              )}
              {section.row?.collapsed === true ? null : (
                <div
                  style={
                    narrow
                      ? { display: "grid", gap: GRID_GAP_PX }
                      : { display: "grid", gap: GRID_GAP_PX, gridTemplateColumns: `repeat(${GRID_COLUMNS}, minmax(0, 1fr))`, gridAutoRows: GRID_UNIT_PX }
                  }
                >
                  {section.panels.map((panel) => (
                    <div
                      key={panel.id}
                      style={narrow ? {} : { gridColumn: `${panel.gridPos.x + 1} / span ${panel.gridPos.w}`, gridRow: `${panel.gridPos.y + 1} / span ${panel.gridPos.h}`, minWidth: 0 }}
                    >
                      <PanelBox
                        panel={panel}
                        query={query}
                        range={range}
                        variables={dashboard.variables}
                        theme={theme}
                        width={panelWidth(panel.gridPos.w)}
                        height={panelHeightPx(panel.gridPos.h)}
                        reload={reload}
                        editing={editing}
                        traceparent={traceparent}
                        now={now}
                        onLoading={onLoading}
                        onFailure={onFailure}
                        onType={(type) => change(updatePanel(dashboard, panel.id, (one) => changeType(one, type)))}
                        onEdit={() => setOpen(panel.id)}
                      />
                    </div>
                  ))}
                </div>
              )}
            </section>
          ))}
    </div>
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
  readonly variables: Readonly<Record<string, string>>;
  readonly theme: GrafanaTheme2;
  readonly width: number;
  readonly height: number;
  readonly reload: number;
  readonly editing: boolean;
  readonly traceparent: () => string;
  readonly now: () => number;
  readonly onLoading: (id: string, busy: boolean) => void;
  readonly onFailure: ((failure: PanelFailure) => void) | undefined;
  readonly onType: (type: PanelTypeId) => void;
  /** This function opens the panel editor. With none, the edit mode has no button "Edit". */
  readonly onEdit?: (() => void) | undefined;
}

/** One panel: its chrome, its load and its draw. The panel editor draws its preview with it. */
export const PanelBox = ({ panel, query, range, variables, theme, width, height, reload, editing, traceparent, now, onLoading, onFailure, onType, onEdit }: PanelBoxProps): ReactNode => {
  const request = useMemo(() => panelRequest(panel, range, variables), [panel, range, variables]);
  const key = JSON.stringify(request ?? null);
  const [load, setLoad] = useState<PanelLoad>({ state: "loading" });
  // The call of the last read. A draw failure names its trace.
  const call = useRef<QueryCall | undefined>(undefined);
  useEffect(() => {
    if (request === undefined) {
      call.current = undefined;
      setLoad({ state: "done", answer: { kind: "none" } });
      return undefined;
    }
    let live = true;
    const one = { traceparent: traceparent(), panel: panel.id };
    call.current = one;
    setLoad({ state: "loading" });
    onLoading(panel.id, true);
    query(request.route, request.params, one)
      .then((answer) => panelAnswer(panel.type, request, answer))
      .then(
        (answer) => {
          if (live) setLoad({ state: "done", answer });
        },
        (error: unknown) => {
          const failure = panelFailure(panel, request, one, error, now());
          onFailure?.(failure);
          if (live) setLoad({ state: "failed", failure });
        },
      )
      .finally(() => onLoading(panel.id, false));
    return () => {
      live = false;
      onLoading(panel.id, false);
    };
    // The key is the request. A new panel type needs a new decode of the answer.
  }, [key, panel.type, reload, query]);
  const failureOf = useCallback((error: unknown): PanelFailure => panelFailure(panel, request, call.current, error, now(), "draw"), [panel, request, now]);
  const loadingState = load.state === "loading" ? LoadingState.Loading : load.state === "failed" ? LoadingState.Error : LoadingState.Done;
  return (
    <div data-panel={panel.id} data-type={panel.type} data-state={load.state}>
      <PanelChrome
        width={width}
        height={height}
        title={panel.title}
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
            {load.state === "failed" ? (
              <FailureView failure={load.failure} theme={theme} />
            ) : load.state === "done" ? (
              <DrawBoundary panel={panel} answer={load.answer} failureOf={failureOf} onFailure={onFailure} theme={theme}>
                <PanelDraw panel={panel} answer={load.answer} range={range} theme={theme} width={innerWidth} height={innerHeight} />
              </DrawBoundary>
            ) : null}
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
  /** This function gives the record of a draw that threw. */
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
