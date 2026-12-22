/**
 * The model of the traces view, with no React. It has the parameters of a trace search and the waterfall of one trace.
 * It also has the decoders of the answers of the routes `traces` and `trace` of otel-sink.
 */
import { arrayOf, numberOf, readArray, readText, recordOf, textOf } from "@mark1russell7/optional/read";
import { formatOnScale, quantity, type Scale } from "@mark1russell7/quantity";
import type { LogRow, Page, Resource, Scope, SinkParams, SinkQuery, TimeRange } from "./model.ts";
import { queryPage, readLogs, readPage, readResource, readScope } from "./model.ts";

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
  /** A person: the attribute `enduser.id` of a span or of its resource. The empty text is no filter. */
  readonly enduser?: string | undefined;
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
    ...(filter.enduser === undefined || filter.enduser === "" ? {} : { enduser: filter.enduser }),
  };
};

/**
 * This function gives the persons of the person menu: the persons that the view knows, and the persons of the traces
 * of `rows`, in the order of their ids. A reader whose answers carry no person (a guest) gets no person, so the view
 * shows no menu.
 */
export const personChoices = (known: readonly string[], rows: readonly Pick<TraceRow, "endusers">[]): readonly string[] =>
  [...new Set([...known, ...rows.flatMap((row) => row.endusers)])].filter((person) => person !== "").sort();

/** This function gives the person of a span, as a sink reads it: `enduser.id` of the span, else of its resource, else `undefined`. */
export const spanPerson = (span: Pick<SpanRow, "attributes" | "resource">): string | undefined => {
  const of = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
  return of(span.attributes["enduser.id"]) ?? of(span.resource?.["enduser.id"]);
};

/** This function gives the short text of the persons of a trace, for example `ana` or `ana +2`. A trace with no person gives the empty text. */
export const personText = (endusers: readonly string[]): string =>
  endusers.length === 0 ? "" : endusers.length === 1 ? (endusers[0] ?? "") : `${endusers[0] ?? ""} +${String(endusers.length - 1)}`;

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
  /** The persons of the spans (`enduser.id`). A sink before the person filter, and a reader who does not see the persons, give none. */
  readonly endusers: readonly string[];
}

/** An event of a span at one time, for example an exception */
export interface SpanEvent {
  /** The time of the event, in milliseconds since the epoch */
  readonly timeMs: number;
  readonly name: string;
  readonly attributes: Readonly<Record<string, unknown>>;
}

/** A link of a span to a span of a trace: the same trace or another one */
export interface SpanLink {
  readonly traceId: string;
  readonly spanId: string;
  readonly attributes: Readonly<Record<string, unknown>>;
}

/** A link into a trace: the span with the link, and the span of this trace that it goes to */
export interface LinkedBy {
  /** The trace of the span with the link */
  readonly traceId: string;
  /** The span with the link */
  readonly spanId: string;
  /** The span of this trace that the link goes to */
  readonly linkedSpanId: string;
  readonly attributes: Readonly<Record<string, unknown>>;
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
  /** The message of the status, or null when the span has none */
  readonly statusMessage: string | null;
  /** The resource of the span, or null for a span from a sink before 0.4.10 */
  readonly resource: Resource | null;
  /** The instrumentation scope of the span, or null when it has none */
  readonly scope: Scope | null;
  /** The events of the span. A span from a sink before 0.4.10 has none. */
  readonly events: readonly SpanEvent[];
  /** The links of the span to other spans. A span from a sink before 0.4.10 has none. */
  readonly links: readonly SpanLink[];
}

/** One trace: its spans, its log records and the links into it from other spans */
export interface TraceDetail {
  readonly spans: readonly SpanRow[];
  readonly logs: readonly LogRow[];
  /** The links to the spans of this trace, from spans of this trace and of other traces */
  readonly linkedBy: readonly LinkedBy[];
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
    endusers: arrayOf(value, "endusers", readText) ?? [],
  };
};

/** This function decodes one span of an answer. It gives undefined when the ids or the start are not there. */
export const readSpan = (value: unknown): SpanRow | undefined => {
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
    statusMessage: textOf(value, "statusMessage") ?? null,
    resource: readResource(value),
    scope: readScope(value),
    events: arrayOf(value, "events", readEvent) ?? [],
    links: arrayOf(value, "links", readLink) ?? [],
  };
};

const readEvent = (value: unknown): SpanEvent | undefined => {
  const timeMs = numberOf(value, "timeMs");
  if (timeMs === undefined || !Number.isFinite(timeMs)) return undefined;
  return { timeMs, name: textOf(value, "name") ?? "", attributes: recordOf(value, "attributes") ?? {} };
};

const readLink = (value: unknown): SpanLink | undefined => {
  const traceId = textOf(value, "traceId");
  const spanId = textOf(value, "spanId");
  if (traceId === undefined || traceId === "" || spanId === undefined) return undefined;
  return { traceId, spanId, attributes: recordOf(value, "attributes") ?? {} };
};

const readLinkedBy = (value: unknown): LinkedBy | undefined => {
  const link = readLink(value);
  const linkedSpanId = textOf(value, "linkedSpanId");
  return link === undefined || linkedSpanId === undefined ? undefined : { ...link, linkedSpanId };
};

/** This function decodes the answer of the route `traces`: an array, or the field `traces`. It skips a row that is not a trace. */
export const readTraces = (answer: unknown): readonly TraceRow[] => readArray(answer, readTraceRow) ?? arrayOf(answer, "traces", readTraceRow) ?? [];

/** This function decodes the answer of the route `traces/page`: `{ traces, total, next }`. */
export const readTracePage = (answer: unknown): Page<TraceRow> => readPage(answer, "traces", readTraceRow);

/** This function reads a page of a trace search: the route `traces/page`, or the route `traces` for a query function with no pages. */
export const queryTracePage = (query: SinkQuery, filter: TraceFilter, cursor: string | undefined): Promise<Page<TraceRow>> =>
  queryPage(query, { route: "traces/page", field: "traces", fallback: "traces", readRows: readTraces, readRow: readTraceRow, params: traceParams(filter), cursor });

/**
 * This function decodes the answer of the route `trace`: its spans, its logs and the links into it. It skips a row
 * that is not a span, an event with no time and a link with no trace id. An answer of a sink before 0.4.10 has no
 * field `linkedBy`: it gives no links.
 */
export const readTrace = (answer: unknown): TraceDetail => ({
  spans: arrayOf(answer, "spans", readSpan) ?? [],
  logs: readLogs(arrayOf(answer, "logs", (v) => v) ?? []),
  linkedBy: arrayOf(answer, "linkedBy", readLinkedBy) ?? [],
});

/**
 * This function gives the place of an event on the bar of its span: 0 at the start of the span, 1 at its end. An event
 * out of the span goes to the nearest end, and each event of a span of no duration goes to 0.
 */
export const eventPlace = (span: Pick<SpanRow, "startMs" | "durationMs">, timeMs: number): number => {
  if (!(span.durationMs > 0) || !Number.isFinite(timeMs)) return 0;
  return Math.min(1, Math.max(0, (timeMs - span.startMs) / span.durationMs));
};

/** The most other traces that a trace view asks the store for, to know if it has them */
export const LINK_CHECKS = 20;

/**
 * This function gives the other traces that the links of the spans name, each one time, in the order of the spans and
 * their links. The view asks the store for at most `max` of them.
 */
export const linkedTraces = (spans: readonly SpanRow[], traceId: string, max: number = LINK_CHECKS): string[] =>
  [...new Set(spans.flatMap((s) => s.links.map((l) => l.traceId.toLowerCase())).filter((id) => id !== traceId.toLowerCase()))].slice(0, Math.max(0, max));

/**
 * Where a link goes: `span`, a span of the open trace; `trace`, a trace that the store has; `missing`, a trace or a span
 * that the store does not have; `unknown`, a trace that the view did not check (yet). Only `span` and `trace` open.
 */
export type LinkTarget = "span" | "trace" | "missing" | "unknown";

/** The open trace of a view: its id and the ids of its spans */
export interface OpenTrace {
  readonly traceId: string;
  readonly spanIds: ReadonlySet<string>;
}

/**
 * This function gives the target of a link to `traceId` and `spanId`. A link into the open trace goes to its span, when
 * the trace has that span. `stored` tells which other traces the store has: true, false, or no entry for no answer.
 */
export const linkTarget = (traceId: string, spanId: string, open: OpenTrace, stored: ReadonlyMap<string, boolean>): LinkTarget => {
  const id = traceId.toLowerCase();
  if (id === open.traceId.toLowerCase()) return open.spanIds.has(spanId) ? "span" : "missing";
  const known = stored.get(id);
  return known === undefined ? "unknown" : known ? "trace" : "missing";
};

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

/** This function gives a short form of the id of a trace or a span: its first 8 digits and an ellipsis. A short id stays. */
export const shortId = (id: string): string => (id.length > 10 ? `${id.slice(0, 8)}…` : id);

/** The scale of the duration of a span: whole microseconds, milliseconds with 3 digits, then seconds */
const SPAN_SCALE: Scale = {
  steps: [
    { unit: "us", digits: 0 },
    { unit: "ms", digits: 2, significant: 3 },
    { unit: "s", digits: 2 },
  ],
};

/**
 * This function gives the text of a duration: microseconds under 1 ms, milliseconds under 1 s, else seconds. The text
 * comes from `formatOnScale` of `@mark1russell7/quantity`, so 999.96 ms gives `1 s` and not `1000 ms`.
 */
export const durationText = (ms: number): string =>
  Number.isFinite(ms) && ms >= 0 ? formatOnScale(quantity(ms, "ms"), SPAN_SCALE) : "?";
