/**
 * The entry `@mark1russell7/otel-ts/page-usage`: the usage of a site, with no third party and no SDK.
 *
 * A page sends its own usage to a collector of its owner, for example `@mark1russell7/otel-sink` on the same computer.
 * The records tell which pages people open, how long they look at them, and which actions they use. They also tell how
 * fast the pages are, and where they fail. They do not tell who a person is.
 *
 * The events of the records:
 * - `otel_ts.usage.view`: a view of a page started. A page that opens in the background starts its view when a person
 *   sees it for the first time.
 * - `otel_ts.usage.view_time`: the time that the view was visible, after the record before it. The sum of these records is
 *   the view time. The page sends one each time that it hides, because a hidden page can end with no more event.
 * - `otel_ts.usage.action`: an action of a person, by its name.
 * - `otel_ts.usage.error`: an uncaught error, by its `error.type`. It has no message. `/page-health` has the full record.
 * - `browser.web_vital`: a Web Vital of the page, with the names of the semantic conventions.
 *
 * **The closed sets.** The texts of a record come only from the lists of the options: the routes, the roles and the
 * names of the actions. A route or a role that is not in its list becomes `_OTHER`, and an action that is not in its
 * list makes no record. An error gives its kind, or the name of its class when that name ends in `Error` or
 * `Exception`. Thus a record cannot hold the name of a person or of a folder of a person, also when the page gives one by
 * mistake. It also cannot hold a query string or a text of the page.
 *
 * This entry depends on `@opentelemetry/api` only.
 *
 * @packageDocumentation
 */
import { errorKind, errorType } from "./error-kind.js";
import { randomUuid } from "./id.js";
import type { LogsExport, OtlpLogRecord } from "./otlp-json.js";
import { activeTrace, keyValues, logsExport, nanos, PAGE_BUFFER_ENV, quietSend, recordBuffer, type AttributeValue, type PageTraceIds } from "./page-records.js";
import { ATTR_ERROR_TYPE, ATTR_URL_TEMPLATE } from "./semconv.js";

/** The event names of the records */
export const PAGE_USAGE_EVENTS = {
  view: "otel_ts.usage.view",
  time: "otel_ts.usage.view_time",
  action: "otel_ts.usage.action",
  error: "otel_ts.usage.error",
  vital: "browser.web_vital",
} as const;

/** The event name of a record */
export type PageUsageEvent = (typeof PAGE_USAGE_EVENTS)[keyof typeof PAGE_USAGE_EVENTS];

/** The value of a route or a role that is not in its list */
export const USAGE_OTHER = "_OTHER";

/** The attribute of an element whose click is an action. Its value is the name of the action. */
export const USAGE_ACTION_ATTRIBUTE = "data-usage-action";

/** The most records of actions, errors and Web Vitals of one view. A loop of errors thus makes no flood. */
export const MAX_RECORDS_PER_VIEW = 200;

/** The ways to start a view: a navigation of the browser, a return from its cache, or a change of the route in the page */
const NAVIGATIONS = ["navigate", "reload", "back-forward", "back-forward-cache", "prerender", "soft-navigation"] as const;

/** The way that a view started */
export type PageNavigation = (typeof NAVIGATIONS)[number];

const VITALS = ["cls", "fcp", "inp", "lcp", "ttfb"] as const;
const RATINGS = ["good", "needs-improvement", "poor"] as const;

/** The name of a Web Vital, in lower case as in the semantic conventions */
export type PageVitalName = (typeof VITALS)[number];

/** One fact about the usage of a page. It is plain JSON. */
export interface PageUsageRecord {
  readonly event: PageUsageEvent;
  /** The wall time of the event, in Unix milliseconds */
  readonly timeMs: number;
  /** The random id of the view. It is new for each view, so it does not tell which views are of one person. */
  readonly viewId: string;
  /** The route of the view: one of the routes of the options, or `_OTHER` */
  readonly route: string;
  /** The role of the viewer: one of the roles of the options, or `_OTHER`. Absent with no reader of the role. */
  readonly role?: string;
  /** The way that the view started, on `otel_ts.usage.view` and on `browser.web_vital` */
  readonly navigation?: PageNavigation;
  /** The visible time after the record before it, in milliseconds, on `otel_ts.usage.view_time` */
  readonly visibleMs?: number;
  /** The name of the action: one of the actions of the options */
  readonly action?: string;
  /** The kind of the error, or the name of its class. A name that does not end in `Error` or `Exception` gives `_OTHER`. */
  readonly errorType?: string;
  /** The value of a Web Vital: milliseconds, or the score of a layout shift */
  readonly vital?: {
    readonly name: PageVitalName;
    readonly value: number;
    /** The change from the record before it of the same Web Vital and view */
    readonly delta: number;
    readonly rating?: (typeof RATINGS)[number];
  };
  /** The trace id of the active span */
  readonly traceId?: string;
  /** The span id of the active span */
  readonly spanId?: string;
}

/** The fields of a Web Vital that the watch reads. A metric of the package `web-vitals` has them. */
export interface PageVital {
  /** The name in lower case or in upper case, for example `LCP` */
  readonly name: string;
  readonly value: number;
  /** `good`, `needs-improvement` or `poor` */
  readonly rating?: string | undefined;
}

/** The options of `watchPageUsage()` */
export interface WatchPageUsageOptions {
  /**
   * This function sends records. For example, it posts `toOtlpUsageLogs(records, resource)` to a collector. `last` is
   * true when the page hides or ends, and a `fetch` then needs `keepalive`. An error or a rejection of the function
   * does not stop the watch.
   */
  readonly send: (records: readonly PageUsageRecord[], info: { readonly last: boolean }) => unknown;
  /** The closed set of the routes, for example `/a/{name}/`. A page with another route has the route `_OTHER`. */
  readonly routes: readonly string[];
  /** This function gives the route of the current page. The default gives `location.pathname`. */
  readonly route?: () => string | undefined;
  /** The closed set of the roles, for example `owner`, `member` and `guest`. The default is no role. */
  readonly roles?: readonly string[];
  /** This function gives the role of the viewer. With no function, the records have no role. */
  readonly role?: () => string | undefined;
  /** The closed set of the names of the actions. The default is no action. */
  readonly actions?: readonly string[];
  /** False stops the actions from clicks on elements with `data-usage-action`. The default is true. */
  readonly clicks?: boolean;
  /** False stops the records of the uncaught errors. The default is true. */
  readonly errors?: boolean;
  /** The wall clock, in Unix milliseconds. The default is `Date.now`. */
  readonly now?: () => number;
}

/** The watch of the usage of a page, from `watchPageUsage()` */
export interface PageUsageWatch {
  /**
   * This method ends the current view and starts a new one. An app with its own router calls it after each change of its
   * route. The browser starts the other views.
   */
  view(): void;
  /** This method records an action. A name that is not in `actions` makes no record. */
  action(name: string): void;
  /** This method records a Web Vital. It is a callback for `onLCP()` and the other functions of `web-vitals`. */
  vital(metric: PageVital): void;
  /** The count of the actions, errors and Web Vitals that made no record: an unknown name, a bad value, or the limit of the view */
  readonly dropped: number;
  /** This method ends the view, sends the records that wait and removes the listeners. */
  stop(): void;
}

/** The parts of the page that the watch uses */
type PageGlobals = Partial<EventTarget> & {
  readonly document?: { readonly visibilityState?: string } & Partial<EventTarget>;
  readonly location?: { readonly pathname?: string };
  readonly performance?: { getEntriesByType?(type: string): readonly unknown[] };
};

/** This function gives the value of `read` when `allowed` has it, else `_OTHER`. A reader that throws gives `_OTHER`. */
function closed(allowed: ReadonlySet<string>, read: () => string | undefined): string {
  try {
    const value = read();
    return value !== undefined && allowed.has(value) ? value : USAGE_OTHER;
  } catch {
    return USAGE_OTHER;
  }
}

/** The member of `list` that is equal to `value`, or undefined */
function memberOf<Member extends string>(list: readonly Member[], value: unknown): Member | undefined {
  return list.find((member) => member === value);
}

/** The way that the browser loaded this page. A browser with no navigation timing gives `navigate`. */
function loadNavigation(page: PageGlobals): PageNavigation {
  const entry = page.performance?.getEntriesByType?.("navigation")[0] as { type?: unknown } | undefined;
  return memberOf(NAVIGATIONS, typeof entry?.type === "string" ? entry.type.replace("_", "-") : undefined) ?? "navigate";
}

/** The name of the action of a click: the attribute of the element or of its nearest parent */
function clickedAction(event: Event): string | undefined {
  const element = event.target as { closest?(selector: string): { getAttribute(name: string): string | null } | null } | null;
  return element?.closest?.(`[${USAGE_ACTION_ATTRIBUTE}]`)?.getAttribute(USAGE_ACTION_ATTRIBUTE) ?? undefined;
}

/** The thrown value of an `error` or an `unhandledrejection` event. A notice of the browser has none. */
const thrownBy = (event: Event): unknown => (event.type === "error" ? (event as { error?: unknown }).error : ((event as { reason?: unknown }).reason ?? "no reason"));

/**
 * The `error.type` of a thrown value. The code of a page can put each text into `error.name`. Thus only a kind goes out,
 * or a name with the end of the name of an error class.
 */
function thrownType(thrown: unknown): string {
  const type = errorType(thrown);
  return errorKind(thrown) !== undefined || /(?:Error|Exception)$/.test(type) ? type : USAGE_OTHER;
}

/** The view that is open */
interface OpenView {
  readonly id: string;
  readonly route: string;
  readonly navigation: PageNavigation;
  /** The last value of each Web Vital */
  readonly vitals: Map<PageVitalName, number>;
  /** The count of the records of this view with a limit */
  records: number;
}

/**
 * This function records the usage of the page, and gives the records of one task together to `send`. It gives
 * `undefined` where there is no `document`, and then it registers nothing.
 *
 * @example
 * ```ts
 * const usage = watchPageUsage({
 *   routes: ["/", "/orders/", "/orders/{id}/"],
 *   route: () => router.current.template,
 *   roles: ["owner", "member", "guest"],
 *   role: () => session.role,
 *   actions: ["order.open", "order.pay"],
 *   send: (records) => navigator.sendBeacon("/v1/logs", new Blob([JSON.stringify(toOtlpUsageLogs(records, { "service.name": "shop" }))], { type: "application/json" })),
 * });
 * onLCP((metric) => usage?.vital(metric));
 * ```
 */
export function watchPageUsage(options: WatchPageUsageOptions): PageUsageWatch | undefined {
  const page = globalThis as PageGlobals;
  const { document } = page;
  if (document === undefined) return undefined;
  const now = options.now ?? (() => Date.now());
  const routes = new Set(options.routes);
  const roles = new Set(options.roles);
  const actions = new Set(options.actions);
  const readRoute = options.route ?? (() => page.location?.pathname);
  const isVisible = (): boolean => document.visibilityState !== "hidden";

  /** The way that the next view starts. A view waits for the first time that the page is visible. */
  let waiting: PageNavigation | undefined;
  let view: OpenView | undefined;
  let visibleSince: number | undefined;
  let dropped = 0;
  let stopped = false;

  const listeners: [Partial<EventTarget>, string, (event: Event) => void][] = [];
  const listen = (target: Partial<EventTarget>, type: string, listener: (event: Event) => void): void => {
    target.addEventListener?.(type, listener, { capture: true });
    listeners.push([target, type, listener]);
  };

  const record = (of: OpenView, event: PageUsageEvent, timeMs: number, fields: Partial<PageUsageRecord>): void => {
    const role = options.role === undefined ? undefined : closed(roles, options.role);
    buffer.add([{ event, timeMs, viewId: of.id, route: of.route, ...(role === undefined ? {} : { role }), ...fields, ...(activeTrace() as PageTraceIds | undefined) } as PageUsageRecord]);
    // A hidden page can end before its next task. For example, `web-vitals` gives the last values at that time.
    if (!isVisible()) buffer.flush(true);
  };
  const start = (): void => {
    const at = now();
    if (waiting !== undefined) {
      view = { id: randomUuid(), route: closed(routes, readRoute), navigation: waiting, vitals: new Map(), records: 0 };
      record(view, PAGE_USAGE_EVENTS.view, at, { navigation: waiting });
      waiting = undefined;
    }
    visibleSince ??= at;
  };
  const pause = (): void => {
    if (view === undefined || visibleSince === undefined) return;
    const at = now();
    const visibleMs = Math.round(at - visibleSince);
    visibleSince = undefined;
    // A clock that went back gives no time
    if (visibleMs > 0) record(view, PAGE_USAGE_EVENTS.time, at, { visibleMs });
  };
  const next = (navigation: PageNavigation): void => {
    pause();
    view = undefined;
    waiting = navigation;
    if (isVisible()) start();
  };
  /** One record of the open view, inside its limit */
  const limited = (event: PageUsageEvent, fields: Partial<PageUsageRecord> | undefined): void => {
    if (stopped) return;
    if (fields === undefined || view === undefined || view.records >= MAX_RECORDS_PER_VIEW) {
      dropped++;
      return;
    }
    view.records++;
    record(view, event, now(), fields);
  };
  const action = (name: string): void => limited(PAGE_USAGE_EVENTS.action, actions.has(name) ? { action: name } : undefined);

  // The listener of the view comes before the listener of the buffer. Thus the last send has the last view time.
  listen(document, "visibilitychange", () => (isVisible() ? start() : pause()));
  listen(page, "pagehide", pause);
  const buffer = recordBuffer<PageUsageRecord>(PAGE_BUFFER_ENV, quietSend(options.send));
  listen(page, "pageshow", (event) => {
    if ((event as { persisted?: unknown }).persisted === true) next("back-forward-cache");
  });
  if (options.clicks !== false) {
    listen(document, "click", (event) => {
      const name = clickedAction(event);
      if (name !== undefined) action(name);
    });
  }
  if (options.errors !== false) {
    const onError = (event: Event): void => {
      const thrown = thrownBy(event);
      if (thrown !== undefined && thrown !== null) limited(PAGE_USAGE_EVENTS.error, { errorType: thrownType(thrown) });
    };
    listen(page, "error", onError);
    listen(page, "unhandledrejection", onError);
  }
  next(loadNavigation(page));

  return {
    view: () => {
      if (!stopped) next("soft-navigation");
    },
    action,
    vital: ({ name, value, rating }) => {
      const known = memberOf(VITALS, name.toLowerCase());
      if (view === undefined || known === undefined || !Number.isFinite(value)) return limited(PAGE_USAGE_EVENTS.vital, undefined);
      const rated = memberOf(RATINGS, rating);
      const delta = value - (view.vitals.get(known) ?? 0);
      view.vitals.set(known, value);
      limited(PAGE_USAGE_EVENTS.vital, { navigation: view.navigation, vital: { name: known, value, delta, ...(rated === undefined ? {} : { rating: rated }) } });
    },
    get dropped() {
      return dropped;
    },
    stop() {
      if (stopped) return;
      pause();
      stopped = true;
      for (const [target, type, listener] of listeners) target.removeEventListener?.(type, listener, { capture: true });
      buffer.stop();
    },
  };
}

/** The name of the instrumentation scope of the records */
export const PAGE_USAGE_SCOPE = "@mark1russell7/otel-ts/page-usage";

/** This function gives the OTLP log record of one record. An error has the severity `ERROR`, and each other record `INFO`. */
export function toOtlpUsageLogRecord(record: PageUsageRecord): OtlpLogRecord {
  const failed = record.event === PAGE_USAGE_EVENTS.error;
  const time = nanos(record.timeMs);
  const { vital } = record;
  const pairs: [string, AttributeValue][] = [
    [ATTR_URL_TEMPLATE, record.route],
    ["otel_ts.usage.view.id", record.viewId],
    ["otel_ts.usage.viewer.role", record.role],
    [vital === undefined ? "otel_ts.usage.view.navigation" : "browser.web_vital.navigation_type", record.navigation],
    ["otel_ts.usage.view.visible_ms", record.visibleMs],
    ["otel_ts.usage.action.name", record.action],
    [ATTR_ERROR_TYPE, record.errorType],
    ["browser.web_vital.id", vital === undefined ? undefined : `${record.viewId}-${vital.name}`],
    ["browser.web_vital.name", vital?.name],
    ["browser.web_vital.value", vital?.value],
    ["browser.web_vital.delta", vital?.delta],
    ["browser.web_vital.rating", vital?.rating],
  ];
  return {
    ...(time === undefined ? {} : { timeUnixNano: time, observedTimeUnixNano: time }),
    severityNumber: failed ? 17 : 9,
    severityText: failed ? "ERROR" : "INFO",
    eventName: record.event,
    body: { stringValue: `${record.event} ${record.route}` },
    ...(record.traceId === undefined ? {} : { traceId: record.traceId }),
    ...(record.spanId === undefined ? {} : { spanId: record.spanId }),
    attributes: keyValues(pairs),
  };
}

/**
 * This function gives the body of an OTLP/HTTP JSON export of logs (`POST /v1/logs`) with the records. The resource
 * holds the attributes of `resource`, for example `service.name`. A record whose time is not a finite number is left out.
 */
export function toOtlpUsageLogs(records: readonly PageUsageRecord[], resource: Readonly<Record<string, string | number | boolean>> = {}): LogsExport {
  return logsExport(PAGE_USAGE_SCOPE, records.filter((record) => Number.isFinite(record.timeMs)).map(toOtlpUsageLogRecord), resource);
}
