/**
 * The monitors of `@mark1russell7/lag` that `init()` starts in a page: the lag of the main thread, the long animation
 * frames, the Web Vitals and the changes of the page lifecycle. `init()` loads this module with `import()`, so the
 * entry chunk of an app does not have the code of lag.
 *
 * Each value of the monitors has the route of the page in `url.template`, from a closed set. The ids of the session
 * and of the page view are not attributes of the metrics: they are on the events and the spans of the monitors.
 *
 * The profile of the options selects the monitors. A counter tells the profile of each start, so a reader knows how
 * many pages send the smaller set of series.
 */
import { createBrowserDeps, setupAllMonitors, type BrowserGlobals } from "@mark1russell7/lag";
import { lagDeps } from "./lag.js";
import { lagProfileOf, withLagProfile, type LagProfile, type LagProfileWindow } from "./lag-profile.js";
import { ATTR_URL_TEMPLATE } from "./semconv.js";
import type { LagMonitorsOptions, OtelTsInstance } from "./types.js";

/** The value of `url.template` for a route that is not in the closed set of the options */
export const ROUTE_OTHER = "_OTHER";

/** The counter of the starts of the monitors, by profile and by route */
export const PAGE_LAG_STARTS = "otel_ts.page.lag.starts";
/** The profile of the monitors of a page: `full` or `phone` */
export const ATTR_PAGE_LAG_PROFILE = "otel_ts.page.lag.profile";

/** The monitors that `startPageLag()` started */
export interface PageLag {
  /** The profile of the monitors, after the detection of `auto` */
  readonly profile: LagProfile;
  /** Stop the monitors and remove their connection to the flush of the instance */
  stop(): void;
}

/** The route of the page in the closed set of `options`, else `ROUTE_OTHER`. A reader that throws gives `ROUTE_OTHER`. */
export function routeReader(options: LagMonitorsOptions): () => string {
  const routes = new Set(options.routes ?? []);
  const read = options.route ?? (() => globalThis.location?.pathname);
  return () => {
    let route: string | undefined;
    try {
      route = read();
    } catch {
      return ROUTE_OTHER;
    }
    return route !== undefined && routes.has(route) ? route : ROUTE_OTHER;
  };
}

/** Start the monitors of lag in this page, with the providers and the flush of `instance` */
export function startPageLag(
  instance: Pick<OtelTsInstance, "getMeter" | "getLogger" | "onBeforeFlush">,
  options: LagMonitorsOptions,
): PageLag {
  const route = routeReader(options);
  const deps = lagDeps(instance, { attributes: () => ({ [ATTR_URL_TEMPLATE]: route() }) });
  // The page itself, so the monitors share the lifecycle tracker of the page with otel-ts
  const profile = options.profile === "auto" ? lagProfileOf(globalThis as unknown as LagProfileWindow) : (options.profile ?? "full");
  const monitors = setupAllMonitors(withLagProfile(createBrowserDeps(globalThis as unknown as BrowserGlobals, deps), profile));
  const disconnect = deps.connect(monitors);
  instance
    .getMeter("@mark1russell7/otel-ts")
    .createCounter(PAGE_LAG_STARTS, { unit: "{start}", description: "The starts of the monitors of lag in a page, by profile" })
    .add(1, { [ATTR_PAGE_LAG_PROFILE]: profile, [ATTR_URL_TEMPLATE]: route() });
  return {
    profile,
    stop: () => {
      disconnect();
      monitors.stop();
    },
  };
}
