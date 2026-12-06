/**
 * The model of the traces view, with no React. It has the parameters of a trace search and the waterfall of one trace.
 * It also has the decoders of the answers of the routes `traces` and `trace` of otel-sink.
 */
import { arrayOf, numberOf, readArray, readText, recordOf, textOf } from "@mark1russell7/optional/read";
import type { LogRow, SinkParams, TimeRange } from "./model.ts";
import { readLogs } from "./model.ts";

/** The most traces of one search */
export const TRACE_LIMIT = 100;

/** The status codes of OTLP of a span */
export const SPAN_STATUS = { unset: 0, ok: 1, error: 2 } as const;

/** The names of the span kinds of OTLP, by their number */
export const SPAN_KINDS: Readonly<Record<number, string>> = { 0: "unspecified", 1: "internal", 2: "server", 3: "client", 4: "producer", 5: "consumer" };

/** The filters of a trace search. A trace is in the result when one of its spans matches each filter. */
export interface TraceFilter {
  readonly range: TimeRange;
  /** One service, or the empty text for all */
  readonly service: string;
  /** A span name, or a prefix with a last `*`. The empty text is no filter. */
  readonly name?: string | undefined;
  /** The least duration of a span in milliseconds */
  readonly minMs?: number | undefined;
  /** The status code of a span: 0 unset, 1 ok, 2 error */
  readonly status?: number | undefined;
  readonly limit?: number | undefined;
}

/** This function gives the parameters of the route `traces` of a filter. It leaves out each empty filter. */
export const traceParams = (filter: TraceFilter): SinkParams => {
  const name = filter.name?.trim() ?? "";
  return {
    since: Math.floor(filter.range.fromMs),
    until: Math.ceil(filter.range.toMs),
    limit: filter.limit ?? TRACE_LIMIT,
    ...(filter.service === "" ? {} : { service: filter.service }),
    ...(name === "" ? {} : { name }),
    ...(filter.minMs === undefined || !Number.isFinite(filter.minMs) || filter.minMs <= 0 ? {} : { minMs: filter.minMs }),
    ...(filter.status === undefined ? {} : { status: filter.status }),
  };
};

/** A trace in the result of a search */
export interface TraceRow {
  readonly traceId: string;
  /** The service of the root span */
  readonly service: string;
  /** The name of the root span */
  readonly name: string;
  readonly startMs: number;
  readonly durationMs: number;
  readonly spans: number;
  readonly failed: number;
  readonly services: readonly string[];
}

/** A span of one trace */
export interface SpanRow {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentId: string | null;
  readonly service: string;
  readonly name: string;
  readonly kind: number | null;
  readonly startMs: number;
  readonly durationMs: number;
  readonly status: number;
  readonly attributes: Readonly<Record<string, unknown>>;
}

/** One trace: its spans and its log records */
export interface TraceDetail {
  readonly spans: readonly SpanRow[];
  readonly logs: readonly LogRow[];
}

const readTraceRow = (value: unknown): TraceRow | undefined => {
  const traceId = textOf(value, "traceId");
  const startMs = numberOf(value, "startMs");
  if (traceId === undefined || startMs === undefined) return undefined;
  return {
    traceId,
    service: textOf(value, "service") ?? "",
    name: textOf(value, "name") ?? "",
    startMs,
    durationMs: Math.max(0, numberOf(value, "durationMs") ?? 0),
    spans: numberOf(value, "spans") ?? 0,
    failed: numberOf(value, "failed") ?? 0,
    services: arrayOf(value, "services", readText) ?? [],
  };
};

const readSpan = (value: unknown): SpanRow | undefined => {
  const traceId = textOf(value, "traceId");
  const spanId = textOf(value, "spanId");
  const startMs = numberOf(value, "startMs");
  if (traceId === undefined || spanId === undefined || startMs === undefined) return undefined;
  const parentId = textOf(value, "parentId");
  return {
    traceId,
    spanId,
    parentId: parentId === undefined || parentId === "" ? null : parentId,
    service: textOf(value, "service") ?? "",
    name: textOf(value, "name") ?? "",
    kind: numberOf(value, "kind") ?? null,
    startMs,
    durationMs: Math.max(0, numberOf(value, "durationMs") ?? 0),
    status: numberOf(value, "status") ?? 0,
    attributes: recordOf(value, "attributes") ?? {},
  };
};

/** This function decodes the answer of the route `traces`: an array, or the field `traces`. It skips a row that is not a trace. */
export const readTraces = (answer: unknown): readonly TraceRow[] => readArray(answer, readTraceRow) ?? arrayOf(answer, "traces", readTraceRow) ?? [];

/** This function decodes the answer of the route `trace`: its spans and its logs. It skips a row that is not a span. */
export const readTrace = (answer: unknown): TraceDetail => ({ spans: arrayOf(answer, "spans", readSpan) ?? [], logs: readLogs(arrayOf(answer, "logs", (v) => v) ?? []) });

/** One row of the waterfall: a span, its depth in the tree and its place on the time axis of the trace */
export interface WaterfallRow {
  readonly span: SpanRow;
  /** 0 for a root span */
  readonly depth: number;
  /** The time from the start of the trace to the start of the span */
  readonly offsetMs: number;
  /** The start of the bar, from 0 to 1 of the trace */
  readonly left: number;
  /** The width of the bar, from 0 to 1 of the trace. A span of no duration gets 0. */
  readonly width: number;
  /** True when the parent of the span is not in the trace: the span is a root of the view, not of the trace */
  readonly orphan: boolean;
}

/** The waterfall of one trace: its rows in tree order, and the start and the duration of the trace */
export interface Waterfall {
  readonly rows: readonly WaterfallRow[];
  readonly startMs: number;
  readonly durationMs: number;
}

const byStart = (a: SpanRow, b: SpanRow): number => a.startMs - b.startMs || a.spanId.localeCompare(b.spanId);

/**
 * This function gives the waterfall of the spans of a trace. Each span comes after its parent, and the children of a
 * span come by their start. A span whose parent is not in the trace is a root, marked `orphan`. A loop of parents
 * cannot hide a span: each span is in the result once.
 */
export const waterfall = (spans: readonly SpanRow[]): Waterfall => {
  if (spans.length === 0) return { rows: [], startMs: 0, durationMs: 0 };
  const startMs = Math.min(...spans.map((s) => s.startMs));
  const endMs = Math.max(...spans.map((s) => s.startMs + s.durationMs));
  const durationMs = endMs - startMs;
  const ids = new Set(spans.map((s) => s.spanId));
  const children = new Map<string, SpanRow[]>();
  for (const span of spans) {
    if (span.parentId === null || !ids.has(span.parentId) || span.parentId === span.spanId) continue;
    children.set(span.parentId, [...(children.get(span.parentId) ?? []), span]);
  }
  const rows: WaterfallRow[] = [];
  const seen = new Set<string>();
  const place = (span: SpanRow, depth: number, orphan: boolean): void => {
    // An explicit stack: a deep trace does not grow the call stack.
    const stack: { span: SpanRow; depth: number; orphan: boolean }[] = [{ span, depth, orphan }];
    while (stack.length > 0) {
      const next = stack.pop();
      if (next === undefined || seen.has(next.span.spanId)) continue;
      seen.add(next.span.spanId);
      const offsetMs = next.span.startMs - startMs;
      rows.push({
        span: next.span,
        depth: next.depth,
        offsetMs,
        left: durationMs === 0 ? 0 : offsetMs / durationMs,
        width: durationMs === 0 ? 0 : next.span.durationMs / durationMs,
        orphan: next.orphan,
      });
      const kids = [...(children.get(next.span.spanId) ?? [])].sort(byStart).reverse();
      for (const kid of kids) stack.push({ span: kid, depth: next.depth + 1, orphan: false });
    }
  };
  const roots = spans.filter((s) => s.parentId === null || s.parentId === s.spanId).sort(byStart);
  for (const root of roots) place(root, 0, false);
  for (const span of [...spans].sort(byStart)) if (!seen.has(span.spanId)) place(span, 0, span.parentId !== null);
  return { rows, startMs, durationMs };
};

/** This function gives the text of a duration: microseconds under 1 ms, milliseconds under 1 s, else seconds. */
export const durationText = (ms: number): string => {
  if (!Number.isFinite(ms) || ms < 0) return "?";
  if (ms < 1) return `${Math.round(ms * 1000)} µs`;
  if (ms < 1000) return `${Number(ms.toFixed(ms < 10 ? 2 : 1))} ms`;
  return `${Number((ms / 1000).toFixed(2))} s`;
};
