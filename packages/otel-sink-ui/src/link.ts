/**
 * The shareable link of the page: the tab, the service, the time range, the saved view, the query texts, the open
 * trace and the right pane of a split view as the search part of a URL. The page writes its view into the link, and
 * opens the same view from it. It has no React and no browser API, so the tests run it in Node.js.
 */
import { RANGE_PRESETS, type SavedView, type TabId } from "./model.ts";
import { MIN_RANGE_MS } from "./range.ts";

/** The view of the page that a link holds. An absent field takes the default of the page. */
export interface ViewLink {
  readonly tab?: TabId | undefined;
  /** The service filter. An absent service gives all services. */
  readonly service?: string | undefined;
  /** The id of a preset of `RANGE_PRESETS`, for example `6h` */
  readonly range?: string | undefined;
  /** The start of an absolute range, in milliseconds since the epoch. A link holds it only with `to`, and then it has no `range`. */
  readonly from?: number | undefined;
  /** The end of an absolute range, in milliseconds since the epoch. It is at least `MIN_RANGE_MS` after `from`. */
  readonly to?: number | undefined;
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
  /** The right pane of a split view. When it is given, the page opens two panes, and the other fields are the left pane. */
  readonly split?: PaneLink | undefined;
}

/** The view of one pane of a split view: each field of a link but the time range, which the two panes share */
export type PaneLink = Omit<ViewLink, "range" | "from" | "to" | "split">;

/** The keys of a link in the search part of a URL, in the order of a written link */
export const LINK_KEYS: readonly (keyof ViewLink)[] = ["tab", "service", "range", "from", "to", "saved", "logql", "promql", "traceql", "trace", "span", "split"];

const TABS: readonly TabId[] = ["logs", "traces", "metrics", "profiles"];
const SAVED_VIEWS: readonly SavedView[] = ["search", "traceql", "shape", "service-graph"];
const TRACE_ID = /^[0-9a-f]{32}$/i;
const SPAN_ID = /^[0-9a-f]{16}$/i;

const MS = /^\d{1,15}$/;

/** This function gives the absolute range of a link, or no range when `from` and `to` are not both valid. */
const absoluteOf = (from: string | number | null | undefined, to: string | number | null | undefined): { from?: number; to?: number } => {
  const a = typeof from === "number" ? from : from !== null && from !== undefined && MS.test(from) ? Number(from) : Number.NaN;
  const b = typeof to === "number" ? to : to !== null && to !== undefined && MS.test(to) ? Number(to) : Number.NaN;
  return Number.isSafeInteger(a) && Number.isSafeInteger(b) && a >= 0 && b - a >= MIN_RANGE_MS ? { from: a, to: b } : {};
};

const oneOf = <T extends string>(values: readonly T[], text: string | null): T | undefined => values.find((v) => v === text);

/** This function gives the fields of an object that have a value. */
const given = <T extends object>(fields: T): T => Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as T;

/** This function reads the valid fields of one pane from the keys of a search. */
const readPane = (params: URLSearchParams): PaneLink => {
  const text = (key: string): string | undefined => params.get(key) ?? undefined;
  const trace = params.get("trace");
  const span = params.get("span");
  const hasTrace = trace !== null && TRACE_ID.test(trace);
  const service = text("service");
  return given<PaneLink>({
    tab: oneOf(TABS, params.get("tab")),
    service: service === "" ? undefined : service,
    saved: oneOf(SAVED_VIEWS, params.get("saved")),
    logql: text("logql"),
    promql: text("promql"),
    traceql: text("traceql"),
    trace: hasTrace ? trace : undefined,
    span: hasTrace && span !== null && SPAN_ID.test(span) ? span : undefined,
  });
};

/**
 * This function reads a link from the search part of a URL, with or without its `?`. It keeps only the valid fields:
 * a known tab, saved view and range preset, a non-empty service, trace ids of 32 and span ids of 16 hexadecimal
 * digits. It keeps `from` and `to` only as a pair of times in milliseconds with `from` before `to`, and then it drops
 * `range`. The key `split` holds the search of the right pane, with the same rules and no time range. It ignores the
 * other keys of the search.
 */
export const readLink = (search: string): ViewLink => {
  const params = new URLSearchParams(search);
  const absolute = absoluteOf(params.get("from"), params.get("to"));
  const split = params.get("split");
  return given<ViewLink>({
    ...readPane(params),
    range: absolute.from === undefined ? RANGE_PRESETS.find((p) => p.id === params.get("range"))?.id : undefined,
    ...absolute,
    split: split === null ? undefined : readPane(new URLSearchParams(split)),
  });
};

/**
 * This function writes a link as the search part of a URL, with no `?`. It writes each given field in the order of
 * `LINK_KEYS`. A valid absolute range takes the place of `range`. It writes `from` and `to` only as a valid pair.
 */
export const linkSearch = (link: ViewLink): string => {
  const params = new URLSearchParams();
  const absolute = absoluteOf(link.from, link.to);
  const fields: ViewLink = { ...link, from: absolute.from, to: absolute.to, range: absolute.from === undefined ? link.range : undefined };
  for (const key of LINK_KEYS) {
    // The right pane is a search of its own, as the value of one key.
    const value = key === "split" ? link.split && linkSearch(link.split) : fields[key];
    if (value !== undefined && !(key === "service" && value === "") && !(key === "span" && link.trace === undefined)) params.set(key, String(value));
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
