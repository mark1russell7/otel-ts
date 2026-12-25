/**
 * The health of a page with no SDK: its uncaught errors, and the crashes, discards and hangs that the next load finds.
 *
 * A crashed tab sends no telemetry. The live mark of `page-lifecycle-tracker/live-mark` keeps a mark of each load in
 * `localStorage`, and the next load reports the marks of the loads that ended with no clean end. This module turns
 * those reports and the uncaught errors of the page into records, and the records into the body of an OTLP/HTTP JSON
 * export of logs (`POST /v1/logs`). It needs no SDK and no Faro: the caller sends the body, for example with `fetch`
 * and `keepalive`.
 *
 * It also turns the spans that a page made with no SDK into the body of an export of traces (`POST /v1/traces`),
 * with `toOtlpSpans()`.
 *
 * The events of the records:
 * - `otel_ts.page.error`: an uncaught error or an unhandled rejection of the page. Severity `ERROR`.
 * - `otel_ts.page.notice`: a notice of the browser on the `error` event, with no error object, for example the
 *   ResizeObserver loop notice (`BROWSER_NOTICES`). It is not an error of the page. Severity `WARN`, with a count.
 * - `otel_ts.page.crash`: a load that ended with no clean end. Severity `ERROR`.
 * - `otel_ts.page.discard`: a load that the browser discarded. Severity `WARN`.
 * - `otel_ts.page.hang`: a visible load that holds its Web Lock but does not answer. Severity `WARN`.
 * - `otel_ts.page.crash.retracted`: a load that continued after a report of a crash or a discard. Severity `INFO`.
 *
 * Each record carries the basis of its evidence. A record holds no query string and no hash. The message of an error is
 * the text of the page itself, with a limit on its length and with the known secrets removed.
 */
import { isSpanContextValid, trace } from "@opentelemetry/api";
import { cleanPath, startLiveMark, type LiveMark, type LiveMarkHandle, type LiveMarkOptions, type LiveMarkState, type StaleBasis, type StaleMarkReport, type StaleProbe } from "page-lifecycle-tracker/live-mark";
import { errorLogAttributes, errorRecord, type ErrorCause, type ErrorRecord } from "./error-record.js";
import type { AnyValue, KeyValue, LogsExport, OtlpLogRecord, OtlpSpan, TracesExport } from "./otlp-json.js";

/** The event names of the records */
export const PAGE_HEALTH_EVENTS = {
  error: "otel_ts.page.error",
  notice: "otel_ts.page.notice",
  crash: "otel_ts.page.crash",
  discard: "otel_ts.page.discard",
  hang: "otel_ts.page.hang",
  retracted: "otel_ts.page.crash.retracted",
} as const;

/** The event name of a record */
export type PageHealthEvent = (typeof PAGE_HEALTH_EVENTS)[keyof typeof PAGE_HEALTH_EVENTS];

/** The browser event of an error record: `error` for an uncaught error, `unhandledrejection` for a rejection */
export type PageErrorBasis = "error" | "unhandledrejection";

/**
 * The basis of a record: the browser event of an error, the basis of the live mark for a crash, a discard or a
 * hang, or `revived` for a retraction.
 */
export type PageHealthBasis = PageErrorBasis | StaleBasis | "revived";

/** One fact about the health of a page. It is plain JSON. */
export interface PageHealthRecord {
  readonly event: PageHealthEvent;
  /**
   * The wall time of the event, in Unix milliseconds. For a crash, a discard or a hang, it is the last beat of the
   * mark, because the load ended or stopped after that beat.
   */
  readonly timeMs: number;
  /** The wall time at which this load saw the event, in Unix milliseconds. The default is `timeMs`. */
  readonly observedMs?: number;
  readonly basis: PageHealthBasis;
  /** The path of the page, with no query string and no hash */
  readonly path: string;
  /** The id of the load that the record is about. For a crash, it is the id of the load that ended. */
  readonly loadId?: string;
  /** The error record of an `otel_ts.page.error` */
  readonly error?: ErrorRecord;
  /** The text of an `otel_ts.page.notice` */
  readonly notice?: string;
  /** The number of times that this load saw the notice, at the time of the record: 1, 10, 100 and so on */
  readonly count?: number;
  /** The probe that found the end of the load */
  readonly probe?: StaleProbe;
  /** The time from the last write of the mark to the report, in milliseconds */
  readonly ageMs?: number;
  /** The wall time of the start of the load, from its mark, in Unix milliseconds */
  readonly loadStartMs?: number;
  /** The state of the load in its last mark */
  readonly state?: LiveMarkState;
  /** The sample of the caller in the last mark */
  readonly sample?: Readonly<Record<string, number>>;
  /** The kinds of the last actions in the last mark */
  readonly actions?: readonly string[];
  /** The trace id of the active span at the error. For a crash, a discard or a hang, it is the last trace in the mark of the load. */
  readonly traceId?: string;
  /** The span id of the active span at the error, or of the last span in the mark of the load */
  readonly spanId?: string;
}

/** The part of `window` that the capture of errors uses */
export interface PageErrorTarget {
  addEventListener(type: PageErrorBasis, listener: (event: unknown) => void): void;
  removeEventListener(type: PageErrorBasis, listener: (event: unknown) => void): void;
}

/** The options of `capturePageErrors()` */
export interface PageErrorCaptureOptions {
  /** This function gets each new record. */
  readonly onRecord: (record: PageHealthRecord) => void;
  /** The default is `globalThis` where there is a `document`. */
  readonly target?: PageErrorTarget;
  /** The most characters of each message. The default is 300. */
  readonly maxMessageLength?: number;
  /** The most records of one load. The default is 20. A repeat of the same error is not a new record. */
  readonly maxPerLoad?: number;
  /** Keep the stack of each cause. The default is false, because a stack can tell the paths of a computer. */
  readonly stacks?: boolean;
  /** This function gives the id of the current load. */
  readonly loadId?: () => string | undefined;
  /** This function gives the path of the page. The default is `location.pathname`. */
  readonly path?: () => string;
  /** The wall clock, in Unix milliseconds. The default is `Date.now`. */
  readonly now?: () => number;
}

/** The capture of the errors of a page, from `capturePageErrors()` */
export interface PageErrorCapture {
  /** The number of error records of this load. A notice record is not in it. */
  readonly count: number;
  /** The number of browser notices of this load, each repeat too */
  readonly notices: number;
  /** The number of errors after the limit `maxPerLoad`, and the repeats of an error */
  readonly dropped: number;
  /** This method removes the listeners. */
  stop(): void;
}

const DEFAULT_MAX_MESSAGE_LENGTH = 300;
const DEFAULT_MAX_PER_LOAD = 20;

type Globals = {
  document?: unknown;
  location?: { pathname?: string };
  addEventListener?: PageErrorTarget["addEventListener"];
  removeEventListener?: PageErrorTarget["removeEventListener"];
};

/**
 * The texts of the notices of the browsers on the `error` event. Such an event has no error object. Its text is not an
 * error of the page. For example, the ResizeObserver notice tells that the browser delivers some resize events in
 * the next frame. A page that loops gives the notice in most frames, so the count of the notice tells a loop.
 * Chrome and Edge give the first text. Older versions of Chrome give the second.
 */
export const BROWSER_NOTICES: readonly RegExp[] = [/^ResizeObserver loop completed with undelivered notifications\.?$/, /^ResizeObserver loop limit exceeded\.?$/];

/** This function gives the text of an `error` event that is a notice of the browser (`BROWSER_NOTICES`), or undefined. */
export function browserNotice(event: unknown): string | undefined {
  try {
    const e = event as Record<string, unknown> | null | undefined;
    if (e?.["error"] !== undefined && e?.["error"] !== null) return undefined;
    const message = e?.["message"];
    return typeof message === "string" && BROWSER_NOTICES.some((notice) => notice.test(message)) ? message : undefined;
  } catch {
    return undefined;
  }
}

/** This function tells if a count is 1, 10, 100 or another power of ten. A notice gets a record only at these counts. */
function powerOfTen(n: number): boolean {
  let x = n;
  while (x >= 10 && x % 10 === 0) x /= 10;
  return x === 1;
}

/** This function gives `text` with at most `max` characters. A longer text ends with `…`. */
function cap(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

function capRecord(record: ErrorRecord, max: number): ErrorRecord {
  const causes = record.causes.map((cause): ErrorCause => ({ ...cause, message: cap(cause.message, max) }));
  return { ...record, message: cap(record.message, max), causes };
}

/** The thrown value of an `error` or an `unhandledrejection` event */
function thrownValue(basis: PageErrorBasis, event: unknown): unknown {
  const read = (key: string): unknown => {
    try {
      return (event as Record<string, unknown> | null | undefined)?.[key];
    } catch {
      return undefined;
    }
  };
  if (basis === "unhandledrejection") return read("reason");
  // A script of a different origin gives no error object, only the message `Script error.`
  return read("error") ?? read("message") ?? "Script error.";
}

function defaultPath(): string {
  return (globalThis as Globals).location?.pathname ?? "/";
}

function safePath(read: () => string): string {
  try {
    return cleanPath(read());
  } catch {
    return "/";
  }
}

function defaultTarget(): PageErrorTarget | undefined {
  const g = globalThis as Globals;
  if (g.document === undefined || typeof g.addEventListener !== "function" || typeof g.removeEventListener !== "function") return undefined;
  return g as PageErrorTarget;
}

/**
 * This function captures the uncaught errors and the unhandled rejections of the page as records. It gives
 * `undefined` where there is no `document` and no `target`, and then it registers nothing.
 *
 * Each record holds the error record of `errorRecord()`: the trace id and the span id of the active context, and
 * the cause chain with no secret. The function limits the length of each message and the number of records of
 * one load. It gives one record for each distinct error.
 *
 * A notice of the browser (`browserNotice`) is not an error. It gives an `otel_ts.page.notice` record at the counts
 * 1, 10, 100 and so on of each text in the load. Thus a loop shows as a count that grows. The notices do not use
 * the limit `maxPerLoad` of the errors.
 */
export function capturePageErrors(options: PageErrorCaptureOptions): PageErrorCapture | undefined {
  const target = options.target ?? defaultTarget();
  if (!target) return undefined;
  const maxMessageLength = options.maxMessageLength ?? DEFAULT_MAX_MESSAGE_LENGTH;
  const maxPerLoad = options.maxPerLoad ?? DEFAULT_MAX_PER_LOAD;
  const now = options.now ?? (() => Date.now());
  const readPath = options.path ?? defaultPath;
  const seen = new Set<string>();
  const noticeCounts = new Map<string, number>();
  let count = 0;
  let dropped = 0;
  let notices = 0;

  const handleNotice = (notice: string): void => {
    notices++;
    const seenBefore = noticeCounts.get(notice) ?? 0;
    const n = seenBefore + 1;
    noticeCounts.set(notice, n);
    if (!powerOfTen(n)) return;
    const timeMs = now();
    const loadId = options.loadId?.();
    options.onRecord({
      event: PAGE_HEALTH_EVENTS.notice,
      timeMs,
      basis: "error",
      path: safePath(readPath),
      ...(loadId === undefined ? {} : { loadId }),
      notice: cap(notice, maxMessageLength),
      count: n,
    });
  };

  const handle = (basis: PageErrorBasis, event: unknown): void => {
    try {
      const notice = basis === "error" ? browserNotice(event) : undefined;
      if (notice !== undefined) {
        handleNotice(notice);
        return;
      }
      if (count >= maxPerLoad) {
        dropped++;
        return;
      }
      const timeMs = now();
      const path = safePath(readPath);
      const record = capRecord(
        errorRecord(thrownValue(basis, event), { at: new Date(timeMs), stacks: options.stacks ?? false, attributes: { "url.path": path } }),
        maxMessageLength,
      );
      const key = [basis, record.name, record.message, record.code ?? "", record.causes[0]?.stack?.split("\n")[1] ?? ""].join("\u0000");
      if (seen.has(key)) {
        dropped++;
        return;
      }
      seen.add(key);
      count++;
      const loadId = options.loadId?.();
      options.onRecord({
        event: PAGE_HEALTH_EVENTS.error,
        timeMs,
        basis,
        path,
        ...(loadId === undefined ? {} : { loadId }),
        error: record,
        ...(record.traceId === undefined ? {} : { traceId: record.traceId }),
        ...(record.spanId === undefined ? {} : { spanId: record.spanId }),
      });
    } catch {
      // The capture of an error never throws in the handler of the page
    }
  };
  const onError = (event: unknown): void => handle("error", event);
  const onRejection = (event: unknown): void => handle("unhandledrejection", event);
  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  let stopped = false;

  return {
    get count() {
      return count;
    },
    get dropped() {
      return dropped;
    },
    get notices() {
      return notices;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      target.removeEventListener("error", onError);
      target.removeEventListener("unhandledrejection", onRejection);
    },
  };
}

const VERDICT_EVENTS = {
  crash: PAGE_HEALTH_EVENTS.crash,
  discard: PAGE_HEALTH_EVENTS.discard,
  hang: PAGE_HEALTH_EVENTS.hang,
} as const;

/** The ids of a trace, as the live mark of a load keeps them */
export interface PageTraceIds {
  /** The trace id: 32 hex digits in lower case */
  readonly traceId: string;
  /** The span id: 16 hex digits in lower case */
  readonly spanId?: string | undefined;
}

/** This function gives the ids of the active trace, or `undefined` when no span is active. */
export type PageTraceReader = () => PageTraceIds | undefined;

/**
 * The ids of the last trace of a mark. A version of `page-lifecycle-tracker` with no option `trace` writes none. The
 * mark comes from `localStorage`, so a text that is not an id does not go into the record: a collector refuses the
 * whole export for one bad id.
 */
function markTrace(mark: LiveMark): Pick<PageHealthRecord, "traceId" | "spanId"> {
  const given = (mark as LiveMark & { readonly trace?: unknown }).trace as Partial<Record<keyof PageTraceIds, unknown>> | null | undefined;
  const traceId = given?.traceId;
  if (typeof traceId !== "string" || !/^(?!0+$)[0-9a-f]{32}$/.test(traceId)) return {};
  const spanId = given?.spanId;
  return typeof spanId === "string" && /^(?!0+$)[0-9a-f]{16}$/.test(spanId) ? { traceId, spanId } : { traceId };
}

/** The ids of the active span of OpenTelemetry. A page with no SDK has none. */
function activeTrace(): PageTraceIds | undefined {
  const active = trace.getActiveSpan()?.spanContext();
  return active !== undefined && isSpanContextValid(active) ? { traceId: active.traceId, spanId: active.spanId } : undefined;
}

/** The facts of a mark that go into each record about its load */
function markFacts(mark: LiveMark): Pick<PageHealthRecord, "path" | "loadId" | "loadStartMs" | "state" | "sample" | "actions" | "traceId" | "spanId"> {
  return {
    path: mark.path,
    loadId: mark.id,
    loadStartMs: mark.start,
    state: mark.state,
    ...(mark.sample ? { sample: mark.sample } : {}),
    ...(mark.actions ? { actions: mark.actions } : {}),
    ...markTrace(mark),
  };
}

/**
 * This function gives the record of a report of the live mark: a crash, a discard or a hang. The time of the event
 * is the last beat of the mark, and `observedMs` is the time of the report.
 */
export function staleMarkRecord(report: StaleMarkReport, observedMs: number): PageHealthRecord {
  return {
    event: VERDICT_EVENTS[report.verdict],
    timeMs: report.mark.beat,
    observedMs,
    basis: report.basis,
    ...markFacts(report.mark),
    probe: report.probe,
    ageMs: report.age,
  };
}

/** This function gives the record of a load that continued after a report: `otel_ts.page.crash.retracted`. */
export function revivedRecord(mark: LiveMark, timeMs: number): PageHealthRecord {
  return { event: PAGE_HEALTH_EVENTS.retracted, timeMs, basis: "revived", ...markFacts(mark) };
}

/** The severity of each event, as the number and the text of OTLP */
const SEVERITY: Readonly<Record<PageHealthEvent, readonly [number, string]>> = {
  "otel_ts.page.error": [17, "ERROR"],
  "otel_ts.page.notice": [13, "WARN"],
  "otel_ts.page.crash": [17, "ERROR"],
  "otel_ts.page.discard": [13, "WARN"],
  "otel_ts.page.hang": [13, "WARN"],
  "otel_ts.page.crash.retracted": [9, "INFO"],
};

type AttributeValue = string | number | boolean | readonly (string | number | boolean | null | undefined)[] | null | undefined;

function anyValue(value: string | number | boolean): AnyValue {
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  return Number.isSafeInteger(value) ? { intValue: value } : { doubleValue: value };
}

function keyValue(key: string, value: AttributeValue): KeyValue | undefined {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    const values = (value as readonly unknown[]).filter((each): each is string | number | boolean => each !== null && each !== undefined).map(anyValue);
    return { key, value: { arrayValue: { values } } };
  }
  return { key, value: anyValue(value as string | number | boolean) };
}

/** The time of `ms` in nanoseconds, as a string of digits, or `undefined` for a time that is not a finite number */
function nanos(ms: number | undefined): string | undefined {
  return typeof ms === "number" && Number.isFinite(ms) ? (BigInt(Math.trunc(ms)) * 1_000_000n).toString() : undefined;
}

function bodyOf(record: PageHealthRecord): string {
  if (record.error) return `${record.error.name}: ${record.error.message}`;
  if (record.notice !== undefined) return record.notice;
  return `${record.event} ${record.path}`;
}

/** The attributes of an error record, with no second `url.path` */
function errorPairs(error: ErrorRecord | undefined): [string, AttributeValue][] {
  if (!error) return [];
  return Object.entries(errorLogAttributes(error))
    .filter(([key]) => key !== "url.path")
    .map(([key, value]): [string, AttributeValue] => [key, value as AttributeValue]);
}

/**
 * This function gives the OTLP log record of one record. A time that is not a finite number is left out of the log
 * record. The observed time is `observedMs`, or else `timeMs`.
 */
export function toOtlpLogRecord(record: PageHealthRecord): OtlpLogRecord {
  const [severityNumber, severityText] = SEVERITY[record.event];
  const pairs: [string, AttributeValue][] = [
    ["otel_ts.page.health.basis", record.basis],
    ["url.path", record.path],
    ["otel_ts.page.load.id", record.loadId],
    ["otel_ts.page.health.probe", record.probe],
    ["otel_ts.page.health.age_ms", record.ageMs],
    ["otel_ts.page.load.start_ms", record.loadStartMs],
    ["otel_ts.page.state", record.state],
    ["otel_ts.page.actions", record.actions],
    ["otel_ts.page.notice.count", record.count],
    ...Object.entries(record.sample ?? {}).map(([key, value]): [string, AttributeValue] => [`otel_ts.page.sample.${key}`, value]),
    ...errorPairs(record.error),
  ];
  const attributes = pairs.map(([key, value]) => keyValue(key, value)).filter((pair): pair is KeyValue => pair !== undefined);
  const time = nanos(record.timeMs);
  const observed = nanos(record.observedMs) ?? time;
  return {
    ...(time === undefined ? {} : { timeUnixNano: time }),
    ...(observed === undefined ? {} : { observedTimeUnixNano: observed }),
    severityNumber,
    severityText,
    eventName: record.event,
    body: { stringValue: bodyOf(record) },
    ...(record.traceId === undefined ? {} : { traceId: record.traceId }),
    ...(record.spanId === undefined ? {} : { spanId: record.spanId }),
    attributes,
  };
}

/** The name of the instrumentation scope of the records */
export const PAGE_HEALTH_SCOPE = "@mark1russell7/otel-ts/page-health";

/**
 * This function gives the body of an OTLP/HTTP JSON export of logs (`POST /v1/logs`) with the records. The
 * resource holds the attributes of `resource`, for example `service.name`. A record whose time is not a finite
 * number is left out, so one bad record does not stop the others.
 */
export function toOtlpLogs(records: readonly PageHealthRecord[], resource: Readonly<Record<string, string | number | boolean>> = {}): LogsExport {
  const attributes = Object.entries(resource)
    .map(([key, value]) => keyValue(key, value))
    .filter((pair): pair is KeyValue => pair !== undefined);
  return {
    resourceLogs: [
      {
        resource: { attributes },
        scopeLogs: [{ scope: { name: PAGE_HEALTH_SCOPE }, logRecords: records.filter((record) => Number.isFinite(record.timeMs)).map(toOtlpLogRecord) }],
      },
    ],
  };
}

/** One span of a page that has no SDK. It is plain JSON. */
export interface PageSpan {
  /** The trace id, as 32 hex digits */
  readonly traceId: string;
  /** The span id, as 16 hex digits */
  readonly spanId: string;
  /** The span id of the parent in the same trace */
  readonly parentSpanId?: string | undefined;
  readonly name: string;
  readonly kind: "internal" | "client";
  /** The wall time of the start, in Unix milliseconds. A fraction keeps microseconds. */
  readonly start: number;
  /** The wall time of the end, in Unix milliseconds */
  readonly end: number;
  /** True for a span that failed */
  readonly error?: boolean | undefined;
  readonly attributes?: Readonly<Record<string, unknown>> | undefined;
}

/** The options of `toOtlpSpans()` */
export interface PageSpanOptions {
  /** The keys of the attributes that stay. Each other attribute of a span is dropped. */
  readonly attributes: ReadonlySet<string>;
  /** The attributes of the resource, for example `service.name`. The allow-list does not apply to them. */
  readonly resource?: Readonly<Record<string, string | number | boolean>>;
  /** The name of the instrumentation scope. The default is `PAGE_HEALTH_SCOPE`. */
  readonly scope?: string;
}

/** The most characters of the text value of an attribute of a span of a page. A longer text is cut. */
export const PAGE_SPAN_MAX_VALUE_CHARS = 200;

/** The kept attributes of a span: text, finite numbers and booleans under a key of the allow-list */
function spanAttributes(attributes: PageSpan["attributes"], allowed: ReadonlySet<string>): KeyValue[] {
  return Object.entries(attributes ?? {}).flatMap(([key, value]): KeyValue[] => {
    if (!allowed.has(key)) return [];
    if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return [{ key, value: anyValue(value) }];
    if (typeof value !== "string") return [];
    // A path keeps no query and no hash: they can hold the words of a search
    const text = key === "url.path" ? cleanPath(value) : value;
    return [{ key, value: { stringValue: text.slice(0, PAGE_SPAN_MAX_VALUE_CHARS) } }];
  });
}

/** The time of `ms` in nanoseconds, with its microseconds, or `undefined` for a time that OTLP cannot hold */
function spanNanos(ms: number): string | undefined {
  const micros = Math.round(ms * 1000);
  return Number.isFinite(micros) ? (BigInt(micros) * 1000n).toString() : undefined;
}

function otlpSpan(span: PageSpan, allowed: ReadonlySet<string>): OtlpSpan[] {
  const start = spanNanos(span.start);
  const end = spanNanos(Math.max(span.start, span.end));
  if (start === undefined || end === undefined) return [];
  return [
    {
      traceId: span.traceId,
      spanId: span.spanId,
      ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
      name: span.name,
      // OTLP: 1 is INTERNAL, 3 is CLIENT
      kind: span.kind === "client" ? 3 : 1,
      startTimeUnixNano: start,
      endTimeUnixNano: end,
      attributes: spanAttributes(span.attributes, allowed),
      // OTLP: 2 is ERROR, 0 is UNSET
      status: { code: span.error === true ? 2 : 0 },
    },
  ];
}

/**
 * This function gives the body of an OTLP/HTTP JSON export of traces (`POST /v1/traces`) with the spans of a page.
 * It keeps only the attributes of `options.attributes`, so a page cannot send other text. A text value of
 * `url.path` keeps no query string and no hash. A span that ends before its start ends at its start. A span with a
 * time that is not a finite number is left out. The function does not check the ids: the caller does.
 */
export function toOtlpSpans(spans: readonly PageSpan[], options: PageSpanOptions): TracesExport {
  const attributes = Object.entries(options.resource ?? {})
    .map(([key, value]) => keyValue(key, value))
    .filter((pair): pair is KeyValue => pair !== undefined);
  return {
    resourceSpans: [
      {
        resource: { attributes },
        scopeSpans: [{ scope: { name: options.scope ?? PAGE_HEALTH_SCOPE }, spans: spans.flatMap((span) => otlpSpan(span, options.attributes)) }],
      },
    ],
  };
}

/** The facts of one call of `send` of `watchPageHealth()` */
export interface PageHealthSend {
  /**
   * True when the page hides or ends, or when the watch stops. The page can be gone before an answer comes, so a
   * `fetch` of this call needs `keepalive`.
   */
  readonly last: boolean;
}

/** The timer and the events of the page that the buffer of `watchPageHealth()` uses */
export interface PageHealthBufferEnv {
  /** This function runs `task` in the next task of the page. The default is `setTimeout(task, 0)`. */
  readonly nextTask: (task: () => void) => void;
  /** This function calls `listener` when the page hides or ends. It gives the function that removes the listener. */
  readonly onLeave: (listener: () => void) => () => void;
}

/** The options of `watchPageHealth()` */
export interface WatchPageHealthOptions {
  /**
   * This function sends records. For example, it posts `toOtlpLogs(records, resource)` to a collector. An error or
   * a rejection of it does not stop the watch.
   */
  readonly send: (records: readonly PageHealthRecord[], info: PageHealthSend) => unknown;
  /**
   * With `true`, the watch keeps the records of one task of the page, and sends them together in the next task. It
   * sends them at once when the page hides or ends, and at `stop()`. Thus 20 errors in one task make one request, not
   * 20. The default is `false`: each record goes to `send` at once. A test gives its own timer and events.
   */
  readonly buffer?: boolean | PageHealthBufferEnv;
  /**
   * The options of the live mark, or `false` for no live mark. The watch sets `onRevived`. The function `trace` gives
   * the ids of the active trace, and the mark keeps the last ones. The default gives the active span of OpenTelemetry. A
   * page that makes its spans with no SDK gives its own function.
   */
  readonly liveMark?: false | (Omit<LiveMarkOptions, "onRevived" | "trace"> & { readonly trace?: PageTraceReader });
  /** The options of the capture of errors, or `false` for no capture. The watch sets `onRecord` and `loadId`. */
  readonly errors?: false | Omit<PageErrorCaptureOptions, "onRecord" | "loadId">;
  /** The wall clock, in Unix milliseconds. The default is `Date.now`. */
  readonly now?: () => number;
}

/** The watch of the health of a page, from `watchPageHealth()` */
export interface PageHealthWatch {
  /** The live mark of this load, or `undefined` where there is none */
  readonly liveMark: LiveMarkHandle | undefined;
  /** The capture of errors, or `undefined` where there is none */
  readonly errors: PageErrorCapture | undefined;
  /** This promise resolves after the watch sent the records of the stale marks. It never rejects. */
  readonly ready: Promise<void>;
  /** This method stops the capture and the live mark. It sends the records that wait in the buffer. */
  stop(): void;
}

/** The next task and the end of this page. A program with no `document` has no end of a page. */
const PAGE_BUFFER_ENV: PageHealthBufferEnv = {
  nextTask: (task) => void setTimeout(task, 0),
  onLeave: (listener) => {
    const page = globalThis as { document?: { visibilityState?: string } & Partial<EventTarget> } & Partial<EventTarget>;
    const onHidden = (): void => {
      if (page.document?.visibilityState === "hidden") listener();
    };
    page.document?.addEventListener?.("visibilitychange", onHidden);
    page.addEventListener?.("pagehide", listener);
    return () => {
      page.document?.removeEventListener?.("visibilitychange", onHidden);
      page.removeEventListener?.("pagehide", listener);
    };
  },
};

/** The records of one task of the page, which go to `send` together */
interface RecordBuffer {
  add(records: readonly PageHealthRecord[]): void;
  /** This method sends the records that wait. */
  flush(last: boolean): void;
  stop(): void;
}

function recordBuffer(env: PageHealthBufferEnv, send: (records: readonly PageHealthRecord[], last: boolean) => void): RecordBuffer {
  let waiting: PageHealthRecord[] = [];
  let planned = false;
  const flush = (last: boolean): void => {
    const records = waiting;
    waiting = [];
    send(records, last);
  };
  const removeLeave = env.onLeave(() => flush(true));
  return {
    add(records) {
      waiting.push(...records);
      if (planned || waiting.length === 0) return;
      planned = true;
      env.nextTask(() => {
        planned = false;
        flush(false);
      });
    },
    flush,
    stop() {
      removeLeave();
      flush(true);
    },
  };
}

/**
 * This function watches the health of the page. It starts the live mark of the load and the capture of errors. It
 * sends the crashes, discards and hangs of the earlier loads, each uncaught error, and a retraction for each load
 * that continued after a report. It needs no SDK.
 *
 * The watch looks for stale marks one time, at its start. A load that becomes stale after that start is found by a
 * later load. Each record goes to `send` at once, or with the records of its task when `buffer` is on. Where there is no
 * `document`, it registers nothing.
 */
export function watchPageHealth(options: WatchPageHealthOptions): PageHealthWatch {
  const now = options.now ?? (() => Date.now());
  const sendNow = (records: readonly PageHealthRecord[], last: boolean): void => {
    if (records.length === 0) return;
    try {
      const result = options.send(records, { last });
      if (typeof (result as { then?: unknown } | null | undefined)?.then === "function") (result as Promise<unknown>).then(undefined, () => {});
    } catch {
      // A failed send does not stop the watch
    }
  };
  const buffer = options.buffer ? recordBuffer(options.buffer === true ? PAGE_BUFFER_ENV : options.buffer, sendNow) : undefined;
  const deliver = (records: readonly PageHealthRecord[]): void => (buffer ? buffer.add(records) : sendNow(records, false));

  const startMark = (given: Exclude<WatchPageHealthOptions["liveMark"], false>): LiveMarkHandle | undefined => {
    // A value and not a literal: page-lifecycle-tracker 0.1.3 has no option `trace`, and it ignores the function.
    const markOptions = { trace: activeTrace, ...given, onRevived: (mark: LiveMark) => deliver([revivedRecord(mark, now())]) };
    return startLiveMark(markOptions);
  };
  const liveMark = options.liveMark === false ? undefined : startMark(options.liveMark);
  const errors =
    options.errors === false
      ? undefined
      : capturePageErrors({
          now,
          ...options.errors,
          onRecord: (record) => deliver([record]),
          loadId: () => liveMark?.loadId,
        });
  const ready = liveMark
    ? liveMark.collectStale().then(
        (reports) => {
          deliver(reports.map((report) => staleMarkRecord(report, now())));
          // `ready` tells that the watch sent the records, so they do not wait for the next task
          buffer?.flush(false);
        },
        () => {},
      )
    : Promise.resolve();

  return {
    liveMark,
    errors,
    ready,
    stop() {
      errors?.stop();
      liveMark?.stop();
      buffer?.stop();
    },
  };
}
