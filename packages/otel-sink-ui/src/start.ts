/** The first state of the page from the options of `mount`: the tab and the saved view of the traces tab. It has no React. */
import type { SavedView, TabId } from "./model.ts";
import type { ProfileKindId } from "./profiles.ts";

/** The options of `mount` that select the first tab and the first saved view */
export interface StartOptions {
  readonly tab?: TabId | undefined;
  readonly saved?: SavedView | undefined;
  readonly promql?: string | undefined;
  readonly traceql?: string | undefined;
  readonly profile?: ProfileKindId | undefined;
  readonly flameSpan?: string | undefined;
}

/** This function gives the first saved view: `saved`, or the TraceQL view for a TraceQL query, else the search. */
export const firstSaved = ({ saved, traceql }: StartOptions): SavedView => saved ?? (traceql === undefined ? "search" : "traceql");

/**
 * This function gives the first tab: `tab`, or the metrics for a PromQL query, or the traces for a saved view other
 * than the search, or the profiles for a kind of profile or a span of the flame graph, else the logs.
 */
export const firstTab = (options: StartOptions): TabId => {
  if (options.tab !== undefined) return options.tab;
  if (options.promql !== undefined) return "metrics";
  if (firstSaved(options) !== "search") return "traces";
  return options.profile === undefined && options.flameSpan === undefined ? "logs" : "profiles";
};
