/**
 * The mount of the views into an element of any page. The page gives one query function. The views read all their
 * data through it, so they make no request of their own.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app.tsx";
import type { SavedView, SinkQuery, TabId, ThemeMode } from "./model.ts";

/** The options of a mount */
export interface MountOptions {
  /** The function that answers each query of the views */
  readonly query: SinkQuery;
  /** The first theme. The default is dark. */
  readonly mode?: ThemeMode | undefined;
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
  /** The clock of the time ranges. The default is `Date.now`. */
  readonly now?: (() => number) | undefined;
  /** The LogQL query that the logs view runs first. When it is given, the logs view opens in its LogQL mode. */
  readonly logql?: string | undefined;
  /** The PromQL query that the metrics view runs first. When it is given and `tab` is not, the page opens the metrics. */
  readonly promql?: string | undefined;
  /** The TraceQL query that the traces view runs first. When it is given, the traces view opens the saved view "TraceQL", unless `saved` names another one. */
  readonly traceql?: string | undefined;
}

/** This function renders the views into `element` and gives the function that removes them. */
export const mount = (element: Element, options: MountOptions): (() => void) => {
  const root = createRoot(element);
  root.render(
    <StrictMode>
      <App query={options.query} mode={options.mode} tab={options.tab} trace={options.trace} saved={options.saved} span={options.span} now={options.now} logql={options.logql} promql={options.promql} traceql={options.traceql} />
    </StrictMode>,
  );
  return () => root.unmount();
};

export type { SinkParams, SinkQuery, SinkRoute, TabId, ThemeMode } from "./model.ts";
