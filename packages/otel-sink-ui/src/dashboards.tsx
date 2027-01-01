/**
 * The mount of a dashboard into an element of any page. The page gives one query function and the dashboard as data.
 * The panels read all their data through the query function, so they make no request of their own. The time range is
 * an input: a preset id or an absolute range. The time picker, the zone and the refresh choices of the views of the
 * page frame are not part of this entry. In the edit mode, the button "Edit" of a panel opens the panel editor. The
 * variables of the dashboard (the list `templating.list` of the JSON model of Grafana) show in a bar over the panels,
 * and their values go into the link as `var-<name>` keys. The mount of the manager of many dashboards takes a store
 * adapter too. The manager has the list, the search, the folders, the tags, the stars and the import and export of
 * Grafana JSON. It has the versions, the snapshots, the kiosk mode and the playlists too. A snapshot draws with
 * `snapshotQuery`.
 */
import { createTheme } from "@grafana/data";
import { Alert, ThemeContext } from "@grafana/ui";
import type { Clock } from "@mark1russell7/algebra/clock";
import { StrictMode, useMemo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { readDashboard, type Dashboard, type DashboardQuery, type PanelFailure, type VariableFailure } from "./dashboard.ts";
import type { DashboardEvents } from "./chart-events.ts";
import { DashboardManager } from "./dashboard-manager.tsx";
import type { DashboardStore, StoreFailure } from "./dashboard-store.ts";
import { DashboardView } from "./dashboard-view.tsx";
import type { DashboardSource } from "./list-panels.ts";
import { rangeOf, type ThemeMode, type TimeRange } from "./model.ts";
import { BOX_SIZING, colorsOf } from "./shared.ts";

/** The options of the mount of a dashboard */
export interface DashboardMountOptions {
  /** The function that answers each query of the panels. Its third argument has the `traceparent` of the call. */
  readonly query: DashboardQuery;
  /** The dashboard, as data. The mount reads it with `readDashboard`, and it shows the problem of each skipped part. */
  readonly dashboard: unknown;
  /** The theme. The default is dark. */
  readonly mode?: ThemeMode | undefined;
  /** The time range: the id of a preset (`15m`, `1h`, `6h`, `24h` or `7d`) or an absolute range. The default is `1h`. */
  readonly range?: string | TimeRange | undefined;
  /** The clock of a preset range. The default is `Date.now`. */
  readonly now?: (() => number) | undefined;
  /** This function gives the `traceparent` of the parent of each call, for example the span of the page. The default is the active span of the page, else a new trace for each call. */
  readonly traceparent?: (() => string) | undefined;
  /** This function gets the record of each failed read of a panel and of each failed load of the options of a variable, for example to log it with its trace. */
  readonly onFailure?: ((failure: PanelFailure | VariableFailure) => void) | undefined;
  /** The search part of the link of the page, for example `location.search`. The dashboard reads the `var-<name>` keys of the values of the variables from it. */
  readonly search?: string | undefined;
  /** This function gets the search part of the link with the `var-<name>` key of each value, after each change, for example to write it with `history.replaceState`. Each other key stays. */
  readonly onSearch?: ((search: string) => void) | undefined;
  /** This function gets the dashboard after each change: a fold of a row, or a new type of a panel. */
  readonly onChange?: ((dashboard: Dashboard) => void) | undefined;
  /** True opens the dashboard in the edit mode */
  readonly editing?: boolean | undefined;
  /** True shows only the panels and the rows, with no title bar, for a screen on a wall */
  readonly kiosk?: boolean | undefined;
  /** The dashboards of the page, for the dashboard list panels. The manager of many dashboards gives its store. */
  readonly dashboards?: DashboardSource | undefined;
  /** The events of the time panels: deploys, restarts, alerts and the notes of persons, from the route `chart-events`. The default is no events. */
  readonly events?: DashboardEvents | undefined;
  /**
   * True starts the live mode: the view polls the route `stats` each 2 s, and each panel reads again when its records
   * arrive. The button Live of the title bar changes the mode. The default is false.
   */
  readonly live?: boolean | undefined;
  /** This function gets the live mode after each click of the button Live, for example to write it into the link. */
  readonly onLive?: ((live: boolean) => void) | undefined;
  /** The clock of the auto refresh and of the live mode. The default is the monotonic clock of the platform. */
  readonly clock?: Clock | undefined;
  /**
   * This function gets the range of each drag on a chart, and `undefined` when the person ends the zoom, for example to
   * write it into the link. Each panel reads the range of the drag, also with no function here.
   */
  readonly onZoom?: ((range: TimeRange | undefined) => void) | undefined;
}

/** This function gives the function of a range that moves with the time: a preset. An absolute range gives none. */
const movingRange = (range: string | TimeRange | undefined, now: () => number): (() => TimeRange) | undefined =>
  typeof range === "object" ? undefined : () => rangeOf(range ?? "1h", now());

/** The props of the page of a dashboard */
export interface DashboardPageProps extends DashboardMountOptions {}

/** The page of a dashboard: the theme, the root of the styles, the problems of the read and the view */
export const DashboardPage = (props: DashboardPageProps): ReactNode => {
  const mode = props.mode ?? "dark";
  const theme = useMemo(() => createTheme({ colors: { mode } }), [mode]);
  const read = useMemo(() => readDashboard(props.dashboard), [props.dashboard]);
  const range = useMemo((): TimeRange => {
    const given = props.range;
    if (typeof given === "object") return given;
    return rangeOf(given ?? "1h", (props.now ?? Date.now)());
  }, [props.range, props.now]);
  const c = colorsOf(theme);
  return (
    <ThemeContext.Provider value={theme}>
      <style>{BOX_SIZING}</style>
      <div
        data-otel-sink-ui=""
        data-mode={mode}
        style={{ background: c.canvas, color: c.text, fontFamily: theme.typography.fontFamily, fontSize: theme.typography.body.fontSize, minHeight: "100%", padding: 16 }}
      >
        {read.problems.length === 0 ? null : (
          <Alert severity="warning" title="Some parts of the dashboard are not shown">
            <ul style={{ margin: 0, paddingLeft: 16 }}>
              {read.problems.slice(0, 10).map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </Alert>
        )}
        <DashboardView
          query={props.query}
          dashboard={read.dashboard}
          range={range}
          theme={theme}
          traceparent={props.traceparent}
          onFailure={props.onFailure}
          onChange={props.onChange}
          search={props.search}
          onSearch={props.onSearch}
          now={props.now}
          editing={props.editing}
          kiosk={props.kiosk}
          dashboards={props.dashboards}
          events={props.events}
          live={props.live}
          onLive={props.onLive}
          clock={props.clock}
          rangeNow={movingRange(props.range, props.now ?? Date.now)}
          onZoom={props.onZoom}
        />
      </div>
    </ThemeContext.Provider>
  );
};

/** This function renders a dashboard into `element` and gives the function that removes it. */
export const mount = (element: Element, options: DashboardMountOptions): (() => void) => {
  const root = createRoot(element);
  root.render(
    <StrictMode>
      <DashboardPage {...options} />
    </StrictMode>,
  );
  return () => root.unmount();
};

/** The options of the mount of the manager of many dashboards */
export interface ManagerMountOptions {
  /** The store adapter: the list, the load and the save of the dashboards, and the other parts that the store has */
  readonly store: DashboardStore;
  /** The function that answers each query of the panels. Its third argument has the `traceparent` of the call. */
  readonly query: DashboardQuery;
  /** The theme. The default is dark. */
  readonly mode?: ThemeMode | undefined;
  /** The time range: the id of a preset (`15m`, `1h`, `6h`, `24h` or `7d`) or an absolute range. The default is `1h`. */
  readonly range?: string | TimeRange | undefined;
  /** The uid of the dashboard to open first */
  readonly open?: string | undefined;
  /** The clock of a preset range, of the failure records and of the snapshots. The default is `Date.now`. */
  readonly now?: (() => number) | undefined;
  /** This function gives the `traceparent` of the parent of each call. The default is the active span of the page, else a new trace for each call. */
  readonly traceparent?: (() => string) | undefined;
  /** This function gets the record of each failed call of the store, of a panel or of a variable, for example to log it with its trace. */
  readonly onFailure?: ((failure: StoreFailure | PanelFailure | VariableFailure) => void) | undefined;
  /** The events of the time panels: deploys, restarts, alerts and the notes of persons, from the route `chart-events`. The default is no events. */
  readonly events?: DashboardEvents | undefined;
  /** This function gives the file of an export to the person. The default is a download in the browser. */
  readonly download?: ((name: string, text: string) => void) | undefined;
}

/** The page of the manager of many dashboards: the theme, the root of the styles and the manager */
export const DashboardManagerPage = (props: ManagerMountOptions): ReactNode => {
  const mode = props.mode ?? "dark";
  const theme = useMemo(() => createTheme({ colors: { mode } }), [mode]);
  const range = useMemo((): TimeRange => {
    const given = props.range;
    if (typeof given === "object") return given;
    return rangeOf(given ?? "1h", (props.now ?? Date.now)());
  }, [props.range, props.now]);
  const c = colorsOf(theme);
  return (
    <ThemeContext.Provider value={theme}>
      <style>{BOX_SIZING}</style>
      <div
        data-otel-sink-ui=""
        data-mode={mode}
        style={{ background: c.canvas, color: c.text, fontFamily: theme.typography.fontFamily, fontSize: theme.typography.body.fontSize, minHeight: "100%", padding: 16 }}
      >
        <DashboardManager
          store={props.store}
          query={props.query}
          theme={theme}
          range={range}
          rangeNow={movingRange(props.range, props.now ?? Date.now)}
          rangeId={typeof props.range === "string" ? props.range : undefined}
          open={props.open}
          traceparent={props.traceparent}
          now={props.now}
          onFailure={props.onFailure}
          events={props.events}
          download={props.download}
        />
      </div>
    </ThemeContext.Provider>
  );
};

/** This function renders the manager of many dashboards into `element` and gives the function that removes it. */
export const mountManager = (element: Element, options: ManagerMountOptions): (() => void) => {
  const root = createRoot(element);
  root.render(
    <StrictMode>
      <DashboardManagerPage {...options} />
    </StrictMode>,
  );
  return () => root.unmount();
};

export type { DashboardSave, DashboardStore, StoreCall, StoredDashboard, StoreFailure, StoreOperation } from "./dashboard-store.ts";
export type { DashboardCard, DashboardFolder, LibraryPanel, Playlist, PlaylistItem, Snapshot, SnapshotAnswer } from "./dashboard-manage.ts";
export { snapshotQuery } from "./dashboard-manage.ts";
export type { DashboardEvents, EventsFailure, NoteTrace, NoteRequest, NoteWrite } from "./chart-events.ts";
export type { DashboardSource } from "./list-panels.ts";
export type { Dashboard, DashboardItem, DashboardPanel, DashboardQuery, DashboardRow, PanelFailure, QueryCall, VariableFailure } from "./dashboard.ts";
export type { AdhocFilter, DashboardVariable, VariableKind, VariableValue } from "./variables.ts";
export type { PanelTypeId } from "./panel-types.ts";
export type { ThemeMode, TimeRange } from "./model.ts";
