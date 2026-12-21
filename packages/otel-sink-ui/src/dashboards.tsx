/**
 * The mount of a dashboard into an element of any page. The page gives one query function and the dashboard as data.
 * The panels read all their data through the query function, so they make no request of their own. The time range is
 * an input: a preset id or an absolute range. The time picker, the zone and the refresh choices of the views of the
 * page frame are not part of this entry. In the edit mode, the button "Edit" of a panel opens the panel editor. The
 * variables of the dashboard (the list `templating.list` of the JSON model of Grafana) show in a bar over the panels,
 * and their values go into the link as `var-<name>` keys.
 */
import { createTheme } from "@grafana/data";
import { Alert, ThemeContext } from "@grafana/ui";
import { StrictMode, useMemo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { readDashboard, type Dashboard, type DashboardQuery, type PanelFailure, type VariableFailure } from "./dashboard.ts";
import { DashboardView } from "./dashboard-view.tsx";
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
  /** This function gives the `traceparent` of each call, for example a child of the trace of the page. The default is a new trace for each call. */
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
}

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

export type { Dashboard, DashboardItem, DashboardPanel, DashboardQuery, DashboardRow, PanelFailure, QueryCall, VariableFailure } from "./dashboard.ts";
export type { AdhocFilter, DashboardVariable, VariableKind, VariableValue } from "./variables.ts";
export type { PanelTypeId } from "./panel-types.ts";
export type { ThemeMode, TimeRange } from "./model.ts";
