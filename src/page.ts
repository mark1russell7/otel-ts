/**
 * The parts of a page that must operate before each module, and with no SDK. They are the context of the page, the
 * measure of its start, and the tracer port of a component.
 *
 * - `createPageContext()` has the session id, the id of the load and the stored choices of the page. It keeps the last
 *   log records, and a key press opens an inspector. The session is the session of the SDK: the same storage key and the
 *   same idle time.
 * - `createStartWatch()` measures the start of the page: the first paint, the first useful content, the requests, the
 *   bytes and the long tasks. A second report has the Web Vitals of the visit. `startVitals()` gives the values of a
 *   report by the names of the semantic conventions.
 * - `pageTracer()` gives a component a `startSpan()` on the span function of its page.
 *
 * A page can use the first two from a classic script in its head, before an import map. `pageContextScript()` and
 * `startWatchScript()` put the source of the function into that script. Thus the two functions name no import, no
 * constant and no other function of this module, and a test holds that rule.
 *
 * `page-lifecycle-tracker` has the phases of a page, and `@mark1russell7/lag` has the monitors of the Web Vitals for a page
 * with modules. This module is for the time before them. It imports no package.
 *
 * @packageDocumentation
 */
import { SESSION_STORAGE_KEY, SESSION_TTL_MS } from "./constants.js";

/** The value of one context key, and the place that it comes from. The value `null` is a key with no value. */
export interface PageKeyReading {
  readonly value: string | null;
  readonly source: string;
}

/** A context key that the page reads from `localStorage` at each use, for example a choice of the reader */
export interface StoredPageKey {
  /** The storage key of the value */
  readonly storageKey: string;
  /** The words for the source of a stored value */
  readonly source: string;
  /** The reading with no stored value. Default: no value. A span does not get it. */
  readonly otherwise?: PageKeyReading | undefined;
}

/** The settings of the context of a page. They are plain data, so a script can hold them. */
export interface PageContextSettings {
  /** The keys that the server knows, for example `enduser.id`. The inspector shows them. A span does not get them. */
  readonly fixed?: Readonly<Record<string, PageKeyReading>> | undefined;
  /** The keys that the page reads from `localStorage`. A span gets each stored value. */
  readonly stored?: Readonly<Record<string, StoredPageKey>> | undefined;
  /** The storage key of the session. Default: the key of the SDK. */
  readonly sessionKey?: string | undefined;
  /** The time with no activity that ends a session, in milliseconds. Default: the 30 minutes of the SDK. */
  readonly sessionIdleMs?: number | undefined;
  /** The most log records that the page keeps. Default: 20. */
  readonly logsMax?: number | undefined;
  /** The key that opens the inspector with Alt and Shift, as `KeyboardEvent.code`. Default: `KeyC`. */
  readonly inspectKey?: string | undefined;
}

/** The parts of a key press that the context reads */
export interface PageKeyPress {
  readonly code?: string;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly repeat?: boolean;
  preventDefault?(): void;
}

/** The parts of the browser window that the context uses */
export interface PageContextEnv {
  readonly location?: { readonly pathname?: string } | undefined;
  readonly localStorage?: { getItem(key: string): string | null } | undefined;
  readonly sessionStorage?: { getItem(key: string): string | null; setItem(key: string, value: string): void } | undefined;
  readonly crypto?: { randomUUID?(): string; getRandomValues?(array: Uint8Array): Uint8Array } | undefined;
  readonly document?: { addEventListener?(type: string, listener: (event: PageKeyPress) => void, capture?: boolean): void } | undefined;
}

/** The context of a page */
export interface PageContext {
  /** This function reads each context key of the page. A read is not activity, so it does not make the session longer. */
  keys(): Readonly<Record<string, PageKeyReading>>;
  /** This function gives the keys for each span of the page. A span is activity of the session. */
  attributes(): Record<string, string>;
  /** This function keeps the last log records of the page for the inspector. */
  log(records: readonly unknown[]): void;
  /** This function gives the kept log records, the oldest first. */
  logs(): readonly unknown[];
  /** This function opens the inspector, or closes it when it is open. */
  inspect(): Promise<void>;
}

/** The module of the inspector of a page. The page loads it at the first use. */
export interface PageInspector {
  toggleInspector(): void;
}

/**
 * This function makes the context of a page. With no `load`, `inspect()` rejects and no key opens an inspector.
 *
 * `pageContextScript()` puts the source of this function into a page. So it names nothing outside its own body.
 */
export function createPageContext(
  settings: PageContextSettings & Required<Pick<PageContextSettings, "sessionKey" | "sessionIdleMs">>,
  env: PageContextEnv,
  load?: () => Promise<PageInspector>,
): PageContext {
  interface Session {
    id: string;
    timestamp: number;
  }
  const logsMax = settings.logsMax ?? 20;
  const inspectKey = settings.inspectKey ?? "KeyC";
  let made = 0;
  const newId = (): string => {
    const crypto = env.crypto;
    // `randomUUID` is absent on a page with no https.
    if (crypto?.randomUUID) return crypto.randomUUID();
    // Each browser has `getRandomValues`. A place with none gets the time and a count: two ids of one page are not equal.
    if (!crypto?.getRandomValues) return `${Date.now().toString(16)}${String(++made).padStart(4, "0")}`.padStart(32, "0");
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  };
  let current: Session | undefined;
  let stored = false;
  // A storage that throws (a frame with no origin) gives no session. The id then stays in the memory of the page.
  const readSession = (): Session | undefined => {
    try {
      const found = JSON.parse(env.sessionStorage?.getItem(settings.sessionKey) ?? "null") as Partial<Session> | null;
      return found && typeof found.id === "string" && found.id !== "" && typeof found.timestamp === "number" ? { id: found.id, timestamp: found.timestamp } : undefined;
    } catch {
      return undefined;
    }
  };
  const isLive = (session: Session | undefined): boolean => session !== undefined && Date.now() - session.timestamp < settings.sessionIdleMs;
  const touchSession = (): string => {
    const live = [readSession(), current].find(isLive);
    current = { id: live?.id ?? newId(), timestamp: Date.now() };
    try {
      env.sessionStorage?.setItem(settings.sessionKey, JSON.stringify(current));
    } catch {
      // A full or blocked storage: the page keeps the session in its memory.
    }
    stored = readSession()?.id === current.id;
    return current.id;
  };
  const session = (): PageKeyReading => {
    const kept = readSession() ?? current;
    if (!kept) return { value: null, source: "no session" };
    if (!isLive(kept)) return { value: kept.id, source: "a session that ended: the next span starts a new one" };
    return { value: kept.id, source: stored ? "sessionStorage of the tab" : "memory of the page: the storage is blocked" };
  };
  const choice = (key: string): string | undefined => {
    try {
      return env.localStorage?.getItem(key) || undefined;
    } catch {
      return undefined;
    }
  };
  const choices = Object.entries(settings.stored ?? {});
  const pageId = newId();
  const logs: unknown[] = [];
  touchSession();

  const context: PageContext = Object.freeze({
    keys: () => {
      const path = env.location?.pathname;
      const readings: Record<string, PageKeyReading> = {
        "session.id": session(),
        "page.id": { value: pageId, source: "this load of the page" },
      };
      for (const [key, from] of choices) {
        const value = choice(from.storageKey);
        readings[key] = value === undefined ? (from.otherwise ?? { value: null, source: "no stored value" }) : { value, source: from.source };
      }
      Object.assign(readings, settings.fixed);
      readings["url.path"] = path ? { value: path, source: "the address of the page" } : { value: null, source: "the page has no address" };
      return readings;
    },
    attributes: () => {
      const attributes: Record<string, string> = { "session.id": touchSession(), "page.id": pageId };
      for (const [key, from] of choices) {
        const value = choice(from.storageKey);
        if (value !== undefined) attributes[key] = value;
      }
      return attributes;
    },
    log: (records: readonly unknown[]) => {
      logs.push(...records);
      logs.splice(0, Math.max(0, logs.length - logsMax));
    },
    logs: () => [...logs],
    inspect: async () => {
      if (load === undefined) throw new Error("The page has no inspector.");
      (await load()).toggleInspector();
    },
  });
  if (load !== undefined) {
    env.document?.addEventListener?.(
      "keydown",
      (event) => {
        // `code` names the key of the keyboard: with Alt, a Mac gives another letter in `key`.
        if (event.code !== inspectKey || !event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey || event.repeat) return;
        event.preventDefault?.();
        // A page with no connection cannot load the inspector. The next press tries again.
        context.inspect().catch(() => undefined);
      },
      // The capture phase: a text box or a canvas of the page that stops its key presses does not hide this one.
      true,
    );
  }
  return context;
}

/** The content that a page showed first: a word of the page, `other` for a word that is not in the list, or `none` */
export type StartSource = string;

/** One report of the start watch: the name of its span, its times in Unix milliseconds, and its attributes */
export interface StartReport {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly attributes: Readonly<Record<string, string | number>>;
}

/** The settings of the start watch. They are plain data, so a script can hold them. */
export interface StartWatchSettings {
  /** The start of each name: `ui` gives the spans `ui.start` and `ui.vitals`, and attributes, for example `ui.start.ttfb_ms`. */
  readonly prefix: string;
  /** The words that the page can give to `useful()`. The list keeps the count of the values of the attribute small. */
  readonly sources: readonly string[];
  /** The time from the useful content to the report, in milliseconds. Default: 1000. */
  readonly settleMs?: number | undefined;
  /** The longest time from the start of the watch to the report, in milliseconds. Default: 60000. */
  readonly limitMs?: number | undefined;
}

/** The watch of the start of one page */
export interface StartWatch {
  /** The page uses it after it drew its first useful content. Only the first use counts. */
  useful(source: string): void;
}

/** The parts of the browser window that the start watch uses */
export interface StartEnv {
  readonly performance?: unknown;
  readonly PerformanceObserver?: unknown;
  readonly screen?: unknown;
  readonly document?: { readonly visibilityState?: string; addEventListener?(type: string, handler: (event: unknown) => void, capture?: boolean): void } | undefined;
  setTimeout(handler: () => void, ms: number): unknown;
}

/**
 * This function starts the watch of a page and gives each report to `report`.
 *
 * - The report `<prefix>.start` goes out `settleMs` after the useful content, at the first time that the page goes
 *   hidden, or `limitMs` after the start. So a person who leaves before the content comes gives a report too, with the
 *   source `none`.
 * - The report `<prefix>.vitals` goes out at the first time that the page goes hidden: the largest paint, the layout
 *   shift and the slowest input. These values are final only at the end of a visit.
 * - A browser gives its entries some time after it makes them. Before each report, the watch takes the entries that
 *   wait. So the last input before a person leaves is in the report.
 * - A browser that does not measure layout shifts gives no value for them. The value 0 is a measure: no shift came.
 * - A page that opens in a hidden tab gives no report, because the browser paints nothing there.
 * - A request counts only with bytes on the network. A file of the cache has none, and a file of another origin gives no
 *   size.
 *
 * `startWatchScript()` puts the source of this function into a page. So it names nothing outside its own body.
 */
export function createStartWatch(settings: StartWatchSettings, env: StartEnv, report: (one: StartReport) => void): StartWatch {
  interface Entry {
    readonly name: string;
    readonly startTime: number;
    readonly duration: number;
    readonly responseStart?: number;
    readonly responseEnd?: number;
    readonly transferSize?: number;
    readonly type?: string;
    readonly value?: number;
    readonly hadRecentInput?: boolean;
    readonly interactionId?: number;
  }
  interface Clock {
    readonly timeOrigin: number;
    now(): number;
    getEntriesByType(type: string): readonly Entry[];
  }
  type Observer = new (next: (list: { getEntries(): readonly Entry[] }) => void) => { observe(options: Record<string, unknown>): void; takeRecords?(): readonly Entry[] };
  interface Support {
    readonly supportedEntryTypes?: readonly string[];
  }
  // The shortest side of the screen of a phone is below this number of CSS pixels. A tablet counts as a desktop.
  const PHONE_SIDE = 600;
  // A session of layout shifts: each shift comes at most 1 s after the shift before it, and the session has at most 5 s.
  const SHIFT_GAP_MS = 1000;
  const SHIFT_SESSION_MS = 5000;
  // The slowest input of a long visit is the 98th percentile: one of the slowest inputs goes out for each 50 inputs.
  const INPUTS_EACH = 50;
  const INPUTS_KEPT = 10;
  const start = `${settings.prefix}.start`;
  const vitals = `${settings.prefix}.vitals`;

  const clock = env.performance as Clock | undefined;
  const off: StartWatch = Object.freeze({ useful: () => undefined });
  if (typeof clock?.now !== "function" || typeof clock.getEntriesByType !== "function" || !(clock.timeOrigin > 0)) return off;
  if (env.document?.visibilityState === "hidden") return off;

  const tasks: { at: number; ms: number }[] = [];
  let largest: number | undefined;
  // `observe()` of a type that the browser does not know throws no error. The list of the browser tells its types.
  let shift = (env.PerformanceObserver as Support | undefined)?.supportedEntryTypes?.includes("layout-shift") === true ? 0 : undefined;
  let session = { start: 0, last: 0, value: 0 };
  let inputs: { id: number; ms: number }[] = [];
  const inputIds = new Set<number>();

  const waiting: (() => void)[] = [];
  const watch = (type: string, next: (entry: Entry) => void, more: Record<string, unknown> = {}): void => {
    try {
      const Make = env.PerformanceObserver as Observer | undefined;
      if (!Make) return;
      const observer = new Make((list) => list.getEntries().forEach(next));
      observer.observe({ type, buffered: true, ...more });
      waiting.push(() => observer.takeRecords?.().forEach(next));
    } catch {
      // A browser that does not know the type of the entry gives no value for it.
    }
  };
  const takeWaiting = (): void => waiting.forEach((take) => take());
  watch("longtask", (entry) => {
    tasks.push({ at: entry.startTime, ms: entry.duration });
  });
  watch("largest-contentful-paint", (entry) => {
    largest = entry.startTime;
  });
  watch("layout-shift", (entry) => {
    if (entry.hadRecentInput === true) return;
    const joins = session.value > 0 && entry.startTime - session.last < SHIFT_GAP_MS && entry.startTime - session.start < SHIFT_SESSION_MS;
    session = joins
      ? { start: session.start, last: entry.startTime, value: session.value + (entry.value ?? 0) }
      : { start: entry.startTime, last: entry.startTime, value: entry.value ?? 0 };
    shift = Math.max(shift ?? 0, session.value);
  });
  watch(
    "event",
    (entry) => {
      const id = entry.interactionId ?? 0;
      if (id === 0) return;
      inputIds.add(id);
      const known = inputs.find((one) => one.id === id);
      if (known) known.ms = Math.max(known.ms, entry.duration);
      else inputs.push({ id, ms: entry.duration });
      inputs = inputs.sort((a, b) => b.ms - a.ms).slice(0, INPUTS_KEPT);
    },
    { durationThreshold: 40 },
  );

  const side = env.screen as { readonly width?: number; readonly height?: number } | undefined;
  const device = Math.min(side?.width ?? PHONE_SIDE, side?.height ?? PHONE_SIDE) < PHONE_SIDE ? "phone" : "desktop";
  let shown: { at: number; source: string } | undefined;
  let startSent = false;
  let vitalsSent = false;

  const sendStart = (): void => {
    if (startSent) return;
    startSent = true;
    takeWaiting();
    const page = clock.getEntriesByType("navigation")[0];
    const paint = clock.getEntriesByType("paint").find((entry) => entry.name === "first-contentful-paint")?.startTime;
    // With no useful content, the start ends at the report.
    const end = shown?.at ?? clock.now();
    const loads = [...(page ? [page] : []), ...clock.getEntriesByType("resource")].filter((entry) => (entry.transferSize ?? 0) > 0);
    const sum = (limit: number): { requests: number; bytes: number } => {
      const before = loads.filter((entry) => (entry.responseEnd ?? Number.POSITIVE_INFINITY) <= limit);
      return { requests: before.length, bytes: before.reduce((total, entry) => total + (entry.transferSize ?? 0), 0) };
    };
    const whole = sum(end);
    const early = paint === undefined ? undefined : sum(paint);
    const long = tasks.filter((task) => task.at < end);
    report({
      name: start,
      start: clock.timeOrigin,
      end: clock.timeOrigin + end,
      attributes: {
        [`${start}.device`]: device,
        [`${start}.kind`]: page?.type ?? "navigate",
        [`${start}.source`]: shown?.source ?? "none",
        ...(page && (page.responseStart ?? 0) > 0 ? { [`${start}.ttfb_ms`]: Math.round(page.responseStart ?? 0) } : {}),
        ...(paint === undefined ? {} : { [`${start}.paint_ms`]: Math.round(paint) }),
        ...(early ? { [`${start}.paint_requests`]: early.requests, [`${start}.paint_bytes`]: early.bytes } : {}),
        ...(shown ? { [`${start}.useful_ms`]: Math.round(shown.at) } : {}),
        [`${start}.requests`]: whole.requests,
        [`${start}.bytes`]: whole.bytes,
        [`${start}.tasks_ms`]: Math.round(long.reduce((total, task) => total + task.ms, 0)),
        [`${start}.task_max_ms`]: Math.round(Math.max(0, ...long.map((task) => task.ms))),
      },
    });
  };
  const sendVitals = (): void => {
    if (vitalsSent) return;
    vitalsSent = true;
    takeWaiting();
    const input = inputs[Math.min(inputs.length - 1, Math.floor(inputIds.size / INPUTS_EACH))];
    report({
      name: vitals,
      start: clock.timeOrigin,
      end: clock.timeOrigin + clock.now(),
      attributes: {
        [`${start}.device`]: device,
        ...(largest === undefined ? {} : { [`${vitals}.lcp_ms`]: Math.round(largest) }),
        ...(shift === undefined ? {} : { [`${vitals}.cls`]: Math.round(shift * 10_000) / 10_000 }),
        ...(input ? { [`${vitals}.inp_ms`]: Math.round(input.ms) } : {}),
      },
    });
  };

  env.document?.addEventListener?.("visibilitychange", () => {
    if (env.document?.visibilityState !== "hidden") return;
    sendStart();
    sendVitals();
  });
  env.setTimeout(sendStart, settings.limitMs ?? 60_000);
  return Object.freeze({
    useful: (source: string): void => {
      if (shown || startSent) return;
      shown = { at: clock.now(), source: settings.sources.includes(source) ? source : "other" };
      env.setTimeout(sendStart, settings.settleMs ?? 1000);
    },
  });
}

/** A Web Vital of a page: its name in lower case and its rating, as in the event `browser.web_vital` of the semantic conventions */
export interface StartVital {
  readonly name: "cls" | "fcp" | "inp" | "lcp" | "ttfb";
  /** The time in milliseconds, or the score of a layout shift */
  readonly value: number;
  readonly rating: "good" | "needs-improvement" | "poor";
}

/** Each Web Vital: the end of its attribute in a report, the largest good value, and the largest value that is not poor (https://web.dev/articles/vitals) */
const START_VITALS = [
  ["ttfb", "ttfb_ms", 800, 1800],
  ["fcp", "paint_ms", 1800, 3000],
  ["lcp", "lcp_ms", 2500, 4000],
  ["cls", "cls", 0.1, 0.25],
  ["inp", "inp_ms", 200, 500],
] as const;

/**
 * This function gives the Web Vitals of one report of the start watch. The start report has `ttfb` and `fcp`. The report
 * of the visit has `lcp`, `cls` and `inp`. A value that the browser did not measure gives no Web Vital.
 *
 * Give each one to `vital()` of the watch of `/page-usage`. It makes the event `browser.web_vital` of the semantic
 * conventions, so a page needs no module of others to measure its Web Vitals.
 */
export function startVitals(report: StartReport): StartVital[] {
  return START_VITALS.flatMap(([name, end, good, fair]): StartVital[] => {
    const value = report.attributes[`${report.name}.${end}`];
    if (typeof value !== "number" || !Number.isFinite(value)) return [];
    return [{ name, value, rating: value <= good ? "good" : value <= fair ? "needs-improvement" : "poor" }];
  });
}

/** This function gives a value as the text of a script. No text in it can end the element `script`. */
const scriptText = (value: unknown): string =>
  JSON.stringify(value).replace(/[<\u2028\u2029]/g, (sign) => `\\u${sign.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** This function gives the assignment to a global name of the page. A name that is not a plain identifier throws a `TypeError`. */
const assign = (name: string, value: string): string => {
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) throw new TypeError(`${JSON.stringify(name)} is not a name of a global value.`);
  return `window.${name}=${value};`;
};

/**
 * This function gives the text of a classic script that makes the context of a page at `window.<name>`. Put it in a
 * `script` element in the head of the page. It loads the module `inspector` only when a person opens it.
 *
 * A build that renames functions or adds helpers to them breaks the source. Load this module from its files.
 */
export function pageContextScript(options: PageContextSettings & { readonly name: string; readonly inspector?: string | undefined }): string {
  const { name, inspector, ...given } = options;
  const settings = { ...given, sessionKey: given.sessionKey ?? SESSION_STORAGE_KEY, sessionIdleMs: given.sessionIdleMs ?? SESSION_TTL_MS };
  const load = inspector === undefined ? "" : `,function(){return import(${scriptText(inspector)})}`;
  return assign(name, `(${createPageContext.toString()})(${scriptText(settings)},window${load})`);
}

/**
 * This function gives the text of a classic script that starts the watch of a page at `window.<name>`. Each report goes to
 * the global function `report` of the page, which must exist before the script.
 */
export function startWatchScript(options: StartWatchSettings & { readonly name: string; readonly report: string }): string {
  const { name, report, ...settings } = options;
  if (!/^[A-Za-z_$][\w$]*$/.test(report)) throw new TypeError(`${JSON.stringify(report)} is not a name of a global function.`);
  return assign(name, `(${createStartWatch.toString()})(${scriptText(settings)},window,function(one){window.${report}(one)})`);
}

/** A value of an attribute of a span of a page */
export type PageSpanValue = string | number | boolean;

/** The span function of a page: it starts a span, and `end()` sends it. */
export type PageSpanOf = (
  name: string,
  attributes?: Readonly<Record<string, PageSpanValue>>,
) => { end(result?: { readonly error?: string; readonly attributes?: Readonly<Record<string, PageSpanValue>> }): void };

/** One span of the tracer port. Its functions are a part of the `Span` of the OpenTelemetry API. */
export interface PagePortSpan {
  setAttribute(key: string, value: PageSpanValue): void;
  setStatus(status: { readonly code: number; readonly message?: string }): void;
  end(): void;
}

/** The tracer port of a component: the part of the `Tracer` of the OpenTelemetry API that starts a span */
export interface PageTracer {
  startSpan(name: string, options?: { readonly attributes?: Readonly<Record<string, PageSpanValue>> }): PagePortSpan;
}

/** The status code ERROR of the OpenTelemetry API */
const STATUS_ERROR = 2;

/**
 * This function gives the tracer port of a component on the span function of a page. So a component takes one port on a
 * page with an SDK and on a page with none.
 *
 * The error of a failed span is its attribute `error.type`. The message of a status stays on the page, because it can have
 * the words of a person. A second `end()` does nothing.
 */
export function pageTracer(span: PageSpanOf): PageTracer {
  return {
    startSpan(name, options) {
      const attributes: Record<string, PageSpanValue> = { ...options?.attributes };
      const page = span(name, { ...attributes });
      let failed = false;
      let ended = false;
      return {
        setAttribute: (key, value) => {
          attributes[key] = value;
        },
        setStatus: (status) => {
          failed = status.code === STATUS_ERROR;
        },
        end: () => {
          if (ended) return;
          ended = true;
          page.end(failed ? { error: String(attributes["error.type"] ?? "error"), attributes } : { attributes });
        },
      };
    },
  };
}
