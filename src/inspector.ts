/**
 * The entry `@mark1russell7/otel-ts/inspector`: the model of the context inspector of a page.
 *
 * The inspector shows the context of the page at one time: the active trace id and span id, the baggage, each
 * context key with its value and the source of the value, and the last spans and log records of the page.
 *
 * - `inspectContext()` is a pure function. It takes the facts as data and gives the inspection. A key that has no
 *   value in a source is missing, unless the input names it as optional.
 * - `readContext()` reads the facts from `@opentelemetry/api` and the entry `/context`: the active span, the baggage,
 *   the defined context keys, and the sources of the host. Then it calls `inspectContext()`.
 * - `recentSignals()` keeps the last spans and log records. Its processors fit a tracer provider and a logger
 *   provider. A page with no SDK adds its own records with `addSpan()` and `addLog()`.
 *
 * This entry depends on `@opentelemetry/api` only. The panel is the entry `/inspector-view`.
 *
 * @packageDocumentation
 */
import { context, propagation, trace, type Context } from "@opentelemetry/api";
import { contextKeyRules, contextValues, type ContextKeyRule } from "./context-keys.js";

/** The default count of the spans and of the log records that an inspection keeps */
export const DEFAULT_RECENT_LIMIT = 20;

/** The name of the source of the values of the active context (`contextValues()` of the entry `/context`) */
export const CONTEXT_SOURCE = "context";

/** A set of context values from one place of the page, for example the context, a storage or a shim */
export interface ContextSource {
  /** The name of the source, for example "context" or "localStorage" */
  readonly name: string;
  /** The value of each key. An empty text, `null` or `undefined` is no value. */
  readonly values: Readonly<Record<string, string | null | undefined>>;
}

/** One span of the page, as the inspector shows it */
export interface InspectorSpan {
  readonly name: string;
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  /** The start, in Unix milliseconds */
  readonly startMs: number;
  /** The duration, in milliseconds. A span that did not end has no duration. */
  readonly durationMs?: number;
  /** True when the span ended with an error */
  readonly error?: boolean;
}

/** One log record of the page, as the inspector shows it */
export interface InspectorLog {
  /** The body of the record, as text */
  readonly body: string;
  /** The time, in Unix milliseconds */
  readonly timeMs: number;
  readonly severity?: string;
  readonly traceId?: string;
  readonly spanId?: string;
}

/** The facts that `inspectContext()` reads */
export interface InspectorInput {
  /** The keys to show, in this order. A rule gives the cardinality and the propagation of the key. */
  readonly keys: readonly (string | ContextKeyRule)[];
  /** The keys that can have no value. Such a key with no value is "absent", not "missing". */
  readonly optional?: readonly string[];
  /** The sources of the values. The first source with a value of a key gives the value. */
  readonly sources: readonly ContextSource[];
  /** The span context of the active span */
  readonly active?: { readonly traceId: string; readonly spanId: string; readonly sampled?: boolean } | undefined;
  /** The entries of the active baggage */
  readonly baggage?: Readonly<Record<string, string>>;
  /** The recent spans, in any order */
  readonly spans?: readonly InspectorSpan[];
  /** The recent log records, in any order */
  readonly logs?: readonly InspectorLog[];
  /** The count of the spans and of the log records to keep. Default: `DEFAULT_RECENT_LIMIT`. */
  readonly limit?: number;
}

/**
 * The state of a key:
 * - "set": a source gives a value.
 * - "missing": no source gives a value, and the key is not optional. This is a gap.
 * - "absent": no source gives a value, and the key is optional.
 */
export type InspectedKeyState = "set" | "missing" | "absent";

/** One key of an inspection */
export interface InspectedKey {
  readonly key: string;
  readonly state: InspectedKeyState;
  /** The value of the first source that has one */
  readonly value?: string;
  /** The name of that source */
  readonly source?: string;
  /** The other sources with a different value. A different value can be a bug of the page. */
  readonly conflicts: readonly { readonly source: string; readonly value: string }[];
  readonly cardinality?: ContextKeyRule["cardinality"];
  readonly propagate?: ContextKeyRule["propagate"];
}

/** One baggage entry of an inspection */
export interface InspectedBaggage {
  readonly key: string;
  readonly value: string;
  /** True when a call of `defineContextKeys` defined the key. An entry of a key that is not defined does not become an attribute. */
  readonly defined: boolean;
}

/** The context of the page at one time */
export interface ContextInspection {
  /** The active trace, or undefined when no span is active */
  readonly trace?: { readonly traceId: string; readonly spanId: string; readonly sampled: boolean };
  readonly keys: readonly InspectedKey[];
  /** The names of the keys with the state "missing", in the order of `keys` */
  readonly missing: readonly string[];
  readonly baggage: readonly InspectedBaggage[];
  /** The last spans, the newest first */
  readonly spans: readonly InspectorSpan[];
  /** The last log records, the newest first */
  readonly logs: readonly InspectorLog[];
}

const INVALID_TRACE = /^0+$/;
const TRACE_ID = /^[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;

function hasValue(value: string | null | undefined): value is string {
  return typeof value === "string" && value !== "";
}

function newestFirst<T>(items: readonly T[] | undefined, time: (item: T) => number, limit: number): readonly T[] {
  if (!items || limit <= 0) return [];
  // The input is the oldest first, so a reverse before the stable sort puts the later item of two equal times first
  return [...items].reverse().sort((a, b) => time(b) - time(a)).slice(0, limit);
}

/**
 * The inspection of a set of facts. The function is pure: the same input gives the same output.
 *
 * A key appears one time, at its first place in `keys`. A trace id or a span id that is not valid (all zeros, or not
 * hex of the W3C length) gives no trace.
 */
export function inspectContext(input: InspectorInput): ContextInspection {
  const optional = new Set(input.optional ?? []);
  const seen = new Set<string>();
  const keys: InspectedKey[] = [];
  for (const entry of input.keys) {
    const rule = typeof entry === "string" ? undefined : entry;
    const key = typeof entry === "string" ? entry : entry.key;
    if (seen.has(key)) continue;
    seen.add(key);
    const found = input.sources.flatMap((source) => {
      const value = source.values[key];
      return hasValue(value) ? [{ source: source.name, value }] : [];
    });
    const first = found[0];
    const conflicts = first ? found.filter((one) => one.value !== first.value) : [];
    keys.push({
      key,
      state: first ? "set" : optional.has(key) ? "absent" : "missing",
      ...(first ? { value: first.value, source: first.source } : {}),
      conflicts,
      ...(rule ? { cardinality: rule.cardinality, propagate: rule.propagate } : {}),
    });
  }
  const defined = new Set(input.keys.filter((entry): entry is ContextKeyRule => typeof entry !== "string").map((rule) => rule.key));
  const baggage = Object.entries(input.baggage ?? {})
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => ({ key, value, defined: defined.has(key) }));
  const active = input.active;
  const validTrace = active !== undefined && TRACE_ID.test(active.traceId) && !INVALID_TRACE.test(active.traceId) && SPAN_ID.test(active.spanId) && !INVALID_TRACE.test(active.spanId);
  const limit = input.limit ?? DEFAULT_RECENT_LIMIT;
  return {
    ...(validTrace ? { trace: { traceId: active.traceId, spanId: active.spanId, sampled: active.sampled ?? false } } : {}),
    keys,
    missing: keys.filter((key) => key.state === "missing").map((key) => key.key),
    baggage,
    spans: newestFirst(input.spans, (span) => span.startMs, limit),
    logs: newestFirst(input.logs, (log) => log.timeMs, limit),
  };
}

/** The structural shape of a span that a span processor gets at its end (`ReadableSpan` of `@opentelemetry/sdk-trace`) */
export interface EndedSpanLike {
  readonly name: string;
  spanContext(): { readonly traceId: string; readonly spanId: string };
  readonly parentSpanContext?: { readonly spanId: string } | undefined;
  readonly startTime: readonly [number, number];
  readonly duration: readonly [number, number];
  readonly status: { readonly code: number };
}

/** The structural shape of a log record that a log record processor gets (`SdkLogRecord` of `@opentelemetry/sdk-logs`) */
export interface EmittedLogLike {
  readonly body?: unknown;
  readonly severityText?: string | undefined;
  readonly hrTime: readonly [number, number];
  readonly spanContext?: { readonly traceId: string; readonly spanId: string } | undefined;
}

/** The last spans and log records of a page, for the inspector */
export interface RecentSignals {
  /** A span processor: add it to the tracer provider of the page */
  readonly spanProcessor: {
    onStart(): void;
    onEnd(span: EndedSpanLike): void;
    forceFlush(): Promise<void>;
    shutdown(): Promise<void>;
  };
  /** A log record processor: add it to the logger provider of the page */
  readonly logProcessor: {
    onEmit(record: EmittedLogLike): void;
    forceFlush(): Promise<void>;
    shutdown(): Promise<void>;
  };
  /** Add a span of a page with no SDK */
  addSpan(span: InspectorSpan): void;
  /** Add a log record of a page with no SDK */
  addLog(log: InspectorLog): void;
  /** The kept spans, the oldest first */
  spans(): readonly InspectorSpan[];
  /** The kept log records, the oldest first */
  logs(): readonly InspectorLog[];
}

const hrMs = (time: readonly [number, number]): number => time[0] * 1000 + time[1] / 1e6;

function bodyText(body: unknown): string {
  if (typeof body === "string") return body;
  if (body === undefined || body === null) return "";
  try {
    return JSON.stringify(body) ?? String(body);
  } catch {
    return String(body);
  }
}

/** The status code ERROR of `@opentelemetry/api` */
const STATUS_ERROR = 2;

/**
 * A store of the last `limit` spans and the last `limit` log records. It keeps only names, ids, times and bodies,
 * and no attribute. The default limit is `DEFAULT_RECENT_LIMIT`.
 */
export function recentSignals(limit = DEFAULT_RECENT_LIMIT): RecentSignals {
  const spans: InspectorSpan[] = [];
  const logs: InspectorLog[] = [];
  const push = <T>(list: T[], item: T): void => {
    list.push(item);
    if (list.length > limit) list.splice(0, list.length - limit);
  };
  const done = (): Promise<void> => Promise.resolve();
  const addSpan = (span: InspectorSpan): void => push(spans, span);
  const addLog = (log: InspectorLog): void => push(logs, log);
  return {
    spanProcessor: {
      onStart: () => undefined,
      onEnd(span) {
        const ids = span.spanContext();
        const parent = span.parentSpanContext?.spanId;
        addSpan({
          name: span.name,
          traceId: ids.traceId,
          spanId: ids.spanId,
          ...(parent ? { parentSpanId: parent } : {}),
          startMs: hrMs(span.startTime),
          durationMs: hrMs(span.duration),
          ...(span.status.code === STATUS_ERROR ? { error: true } : {}),
        });
      },
      forceFlush: done,
      shutdown: done,
    },
    logProcessor: {
      onEmit(record) {
        addLog({
          body: bodyText(record.body),
          timeMs: hrMs(record.hrTime),
          ...(record.severityText ? { severity: record.severityText } : {}),
          ...(record.spanContext ? { traceId: record.spanContext.traceId, spanId: record.spanContext.spanId } : {}),
        });
      },
      forceFlush: done,
      shutdown: done,
    },
    addSpan,
    addLog,
    spans: () => [...spans],
    logs: () => [...logs],
  };
}

/** The options of `readContext()` */
export interface ReadContextOptions {
  /** The context to read. Default: the active context. */
  readonly from?: Context;
  /** More keys to show after the defined keys, for example the keys that only a source of the host gives */
  readonly keys?: readonly string[];
  /** The keys that can have no value. Default: none. */
  readonly optional?: readonly string[];
  /** The sources of the host, after the source "context". A function runs at each read. */
  readonly sources?: readonly ContextSource[] | (() => readonly ContextSource[]);
  /** The last spans and log records */
  readonly recent?: Pick<RecentSignals, "spans" | "logs">;
  readonly limit?: number;
}

/**
 * The inspection of the active context (or `from`): the active span, the baggage, the value of each key that
 * `defineContextKeys` defined (source "context"), then the sources of the host, and the recent signals.
 */
export function readContext(options: ReadContextOptions = {}): ContextInspection {
  const from = options.from ?? context.active();
  const span = trace.getSpanContext(from);
  const baggage: Record<string, string> = {};
  for (const [key, entry] of propagation.getBaggage(from)?.getAllEntries() ?? []) baggage[key] = entry.value;
  const host = typeof options.sources === "function" ? options.sources() : (options.sources ?? []);
  return inspectContext({
    keys: [...contextKeyRules(), ...(options.keys ?? [])],
    ...(options.optional ? { optional: options.optional } : {}),
    sources: [{ name: CONTEXT_SOURCE, values: contextValues(from) }, ...host],
    ...(span ? { active: { traceId: span.traceId, spanId: span.spanId, sampled: (span.traceFlags & 1) === 1 } } : {}),
    baggage,
    ...(options.recent ? { spans: options.recent.spans(), logs: options.recent.logs() } : {}),
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
  });
}
