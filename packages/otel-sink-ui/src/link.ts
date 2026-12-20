/**
 * The shareable link of the page: the tab, the service, the time range, the saved view, the query texts and the open
 * trace as the search part of a URL. The page writes its view into the link, and opens the same view from it. It has
 * no React and no browser API, so the tests run it in Node.js.
 */
import { rangeIdOf, type SavedView, type TabId } from "./model.ts";

/** The view of the page that a link holds. An absent field takes the default of the page. */
export interface ViewLink {
  readonly tab?: TabId | undefined;
  /** The service filter. An absent service gives all services. */
  readonly service?: string | undefined;
  /** A range id: a preset of `RANGE_PRESETS`, for example `6h`, or an absolute range as `rangeId` writes it */
  readonly range?: string | undefined;
  /** The saved view of the traces tab */
  readonly saved?: SavedView | undefined;
  /** The LogQL query of the logs view. When it is given, the logs view opens in its LogQL mode. */
  readonly logql?: string | undefined;
  /** The PromQL query of the metrics view */
  readonly promql?: string | undefined;
  /** The TraceQL query of the traces view */
  readonly traceql?: string | undefined;
  /** The open trace: 32 hexadecimal digits */
  readonly trace?: string | undefined;
  /** The span of the open trace whose details are open: 16 hexadecimal digits. A span with no trace is not a part of a link. */
  readonly span?: string | undefined;
}

/** The keys of a link in the search part of a URL, in the order of a written link */
export const LINK_KEYS: readonly (keyof ViewLink)[] = ["tab", "service", "range", "saved", "logql", "promql", "traceql", "trace", "span"];

const TABS: readonly TabId[] = ["logs", "traces", "metrics", "profiles"];
const SAVED_VIEWS: readonly SavedView[] = ["search", "traceql", "shape"];
const TRACE_ID = /^[0-9a-f]{32}$/i;
const SPAN_ID = /^[0-9a-f]{16}$/i;

const oneOf = <T extends string>(values: readonly T[], text: string | null): T | undefined => values.find((v) => v === text);

/**
 * This function reads a link from the search part of a URL, with or without its `?`. It keeps only the valid fields:
 * a known tab and saved view, a range id, a non-empty service, trace ids of 32 and span ids of 16 hexadecimal
 * digits. It ignores the other keys of the search.
 */
export const readLink = (search: string): ViewLink => {
  const params = new URLSearchParams(search);
  const text = (key: string): string | undefined => params.get(key) ?? undefined;
  const trace = params.get("trace");
  const span = params.get("span");
  const hasTrace = trace !== null && TRACE_ID.test(trace);
  const service = text("service");
  const fields: ViewLink = {
    tab: oneOf(TABS, params.get("tab")),
    service: service === "" ? undefined : service,
    range: rangeIdOf(params.get("range")),
    saved: oneOf(SAVED_VIEWS, params.get("saved")),
    logql: text("logql"),
    promql: text("promql"),
    traceql: text("traceql"),
    trace: hasTrace ? trace : undefined,
    span: hasTrace && span !== null && SPAN_ID.test(span) ? span : undefined,
  };
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as ViewLink;
};

/** This function writes a link as the search part of a URL, with no `?`. It writes each given field in the order of `LINK_KEYS`. */
export const linkSearch = (link: ViewLink): string => {
  const params = new URLSearchParams();
  for (const key of LINK_KEYS) {
    const value = link[key];
    if (value !== undefined && !(key === "service" && value === "") && !(key === "span" && link.trace === undefined)) params.set(key, value);
  }
  return params.toString();
};

/**
 * This function puts a link into the search part of a URL of a page. It keeps the keys of the page that are not keys
 * of a link, and it replaces each key of a link. It gives the new search with its `?`, or an empty text for no keys.
 */
export const withLink = (search: string, link: ViewLink): string => {
  const params = new URLSearchParams(search);
  for (const key of LINK_KEYS) params.delete(key);
  const own = params.toString();
  const view = linkSearch(link);
  const all = [own, view].filter((part) => part !== "").join("&");
  return all === "" ? "" : `?${all}`;
};
