/**
 * The panes of the page: one pane, or two panes side by side in a split view. Each pane has its own tab, service,
 * queries and open trace. The time range is not a part of a pane: the two panes share it. It has no React.
 */
import type { PaneLink } from "./link.ts";
import type { SavedView, TabId } from "./model.ts";
import type { ProfileKindId } from "./profiles.ts";
import { firstSaved, firstTab } from "./start.ts";

/** The least width of the views in px that shows two panes. A phone is narrower, so it shows one pane. */
export const SPLIT_MIN_WIDTH = 800;

/** The view of one pane */
export interface PaneState {
  /** The key of the pane. A pane keeps it while the other pane opens or closes. */
  readonly id: number;
  readonly tab: TabId;
  /** The service filter. An empty text gives all services. */
  readonly service: string;
  readonly saved: SavedView;
  /** The last LogQL query of the logs view, in its LogQL mode */
  readonly logql: string | undefined;
  /** The last PromQL query of the metrics view */
  readonly promql: string | undefined;
  /** The last TraceQL query of the traces view */
  readonly traceql: string | undefined;
  /** The open trace */
  readonly trace: string | undefined;
  /** The span of the open trace whose details open first */
  readonly span: string | undefined;
  /** The kind of profile of the profiles view */
  readonly profile: ProfileKindId;
  /** The span whose samples the flame graph has, or undefined for the samples of the time range */
  readonly flameSpan: string | undefined;
}

/** The left pane, and the right pane of a split view */
export type Panes = readonly [PaneState] | readonly [PaneState, PaneState];

/** This function gives the first state of a pane from its part of a link or of the options of `mount`. */
export const paneOf = (id: number, first: PaneLink): PaneState => ({
  id,
  tab: firstTab(first),
  service: first.service ?? "",
  saved: firstSaved(first),
  logql: first.logql,
  promql: first.promql,
  traceql: first.traceql,
  trace: first.trace,
  span: first.span,
  profile: first.profile ?? "cpu",
  flameSpan: first.flameSpan,
});

/** This function gives the first panes: one pane, or two panes when `split` gives the right pane. */
export const firstPanes = (left: PaneLink, split: PaneLink | undefined): Panes => (split === undefined ? [paneOf(0, left)] : [paneOf(0, left), paneOf(1, split)]);

/** This function gives the part of the link of a pane. A span with no open trace is not a part of it, and the CPU is not: it is the default kind of profile. */
export const paneLink = (pane: PaneState): PaneLink => ({
  tab: pane.tab,
  service: pane.service === "" ? undefined : pane.service,
  saved: pane.saved,
  logql: pane.logql,
  promql: pane.promql,
  traceql: pane.traceql,
  trace: pane.trace,
  span: pane.trace === undefined ? undefined : pane.span,
  profile: pane.profile === "cpu" ? undefined : pane.profile,
  flameSpan: pane.flameSpan,
});

/** This function adds a right pane: a copy of the left pane. A split view does not change. */
export const splitPanes = (panes: Panes): Panes => (panes.length === 2 ? panes : [panes[0], { ...panes[0], id: panes[0].id + 1 }]);

/** This function closes one pane of a split view, and keeps the other one. One pane alone does not close. */
export const closePane = (panes: Panes, id: number): Panes => (panes.length === 1 ? panes : [panes[0].id === id ? panes[1] : panes[0]]);

/**
 * This function changes the fields of one pane. It gives the same panes when no field changes, so a view can report
 * its query at each render with no new render of the page.
 */
export const changePane = (panes: Panes, id: number, patch: Partial<Omit<PaneState, "id">>): Panes => {
  const pane = panes.find((p) => p.id === id);
  if (pane === undefined || Object.entries(patch).every(([key, value]) => pane[key as keyof PaneState] === value)) return panes;
  return panes.map((p) => (p === pane ? { ...p, ...patch } : p)) as unknown as Panes;
};
