/**
 * The parts that `/page-health` and `/page-usage` share. They are the buffer of one task, the ids of the active span and
 * the values of OTLP.
 */
import { isSpanContextValid, trace } from "@opentelemetry/api";
import type { AnyValue, KeyValue, LogsExport, OtlpLogRecord } from "./otlp-json.js";

/** The ids of a trace, as the live mark of a load keeps them */
export interface PageTraceIds {
  /** The trace id: 32 hex digits in lower case */
  readonly traceId: string;
  /** The span id: 16 hex digits in lower case */
  readonly spanId?: string | undefined;
}

/** The ids of the active span of OpenTelemetry. A page with no SDK has none. */
export function activeTrace(): PageTraceIds | undefined {
  const active = trace.getActiveSpan()?.spanContext();
  return active !== undefined && isSpanContextValid(active) ? { traceId: active.traceId, spanId: active.spanId } : undefined;
}

/** The value of an attribute of a record. An absent value gives no attribute. */
export type AttributeValue = string | number | boolean | readonly (string | number | boolean | null | undefined)[] | null | undefined;

/** This function gives the value of OTLP of a text, a number or a boolean. */
export function anyValue(value: string | number | boolean): AnyValue {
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
export function nanos(ms: number | undefined): string | undefined {
  return typeof ms === "number" && Number.isFinite(ms) ? (BigInt(Math.trunc(ms)) * 1_000_000n).toString() : undefined;
}

/** This function gives the attributes of OTLP. A pair with no value is left out. */
export function keyValues(pairs: Iterable<readonly [string, AttributeValue]>): KeyValue[] {
  return [...pairs].map(([key, value]) => keyValue(key, value)).filter((pair): pair is KeyValue => pair !== undefined);
}

/** This function gives the body of an export of logs with one resource and one scope. */
export function logsExport(scope: string, logRecords: OtlpLogRecord[], resource: Readonly<Record<string, string | number | boolean>>): LogsExport {
  return { resourceLogs: [{ resource: { attributes: keyValues(Object.entries(resource)) }, scopeLogs: [{ scope: { name: scope }, logRecords }] }] };
}

/** The timer and the events of the page that the buffer of the records uses */
export interface PageBufferEnv {
  /** This function runs `task` in the next task of the page. The default is `setTimeout(task, 0)`. */
  readonly nextTask: (task: () => void) => void;
  /** This function calls `listener` when the page hides or ends. It gives the function that removes the listener. */
  readonly onLeave: (listener: () => void) => () => void;
}

/** The next task and the end of this page. A program with no `document` has no end of a page. */
export const PAGE_BUFFER_ENV: PageBufferEnv = {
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

/**
 * This function gives a `send` that does not fail the page: it catches an error and a rejection of `send`. It does not
 * call `send` with no records.
 */
export function quietSend<Entry>(send: (records: readonly Entry[], info: { readonly last: boolean }) => unknown): (records: readonly Entry[], last: boolean) => void {
  return (records, last) => {
    if (records.length === 0) return;
    try {
      const result = send(records, { last });
      if (typeof (result as { then?: unknown } | null | undefined)?.then === "function") (result as Promise<unknown>).then(undefined, () => {});
    } catch {
      // A failed send does not stop the watch
    }
  };
}

/** The records of one task of the page, which go to `send` together */
export interface RecordBuffer<Entry> {
  add(records: readonly Entry[]): void;
  /** This method sends the records that wait. */
  flush(last: boolean): void;
  stop(): void;
}

/** This function keeps the records of one task, and gives them to `send` in the next task, or when the page hides or ends. */
export function recordBuffer<Entry>(env: PageBufferEnv, send: (records: readonly Entry[], last: boolean) => void): RecordBuffer<Entry> {
  let waiting: Entry[] = [];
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
