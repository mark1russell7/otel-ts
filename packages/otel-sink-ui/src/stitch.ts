/**
 * The model of a stitched trace, with no React. A junction splits one piece of work into two traces: a stub span of the
 * caller, and a root span in a new trace. This module decodes the answer of the route `trace/stitched` of otel-sink. It
 * also puts the spans of each expanded trace under its stub, on one time axis.
 */
import { arrayOf, booleanOf, fieldOf, numberOf, textOf } from "@mark1russell7/optional/read";
import { readLogs, type LogRow } from "./model.ts";
import { readSpan, waterfall, type SpanRow, type TraceDetail, type WaterfallRow } from "./traces.ts";

/** The attribute of a span that tells its side of a junction: `stub` or `root` */
export const JUNCTION_ROLE = "junction.role";
/** The attribute of a link that tells its direction: `forward` from the stub, `back` from the root */
export const JUNCTION_LINK = "junction.link";

/** The states of the far end of a junction, as otel-sink gives them */
export const JUNCTION_STATES = ["open", "repeat", "closed", "missing", "cut"] as const;

/**
 * What the answer has at the far end of a junction. `open`: the trace. `repeat`: the trace is under an earlier
 * junction. `closed`: the reader does not see the trace. `missing`: the store does not have it. `cut`: a limit stopped the read.
 */
export type JunctionState = (typeof JUNCTION_STATES)[number];

/** One end of a junction: a span of a trace */
export interface JunctionEnd {
  readonly traceId: string;
  readonly spanId: string;
}

/** A junction: the stub of the caller, the root that continues, and what the answer has for that root */
export interface Junction {
  readonly from: JunctionEnd;
  readonly to: JunctionEnd;
  readonly state: JunctionState;
}

/** One trace of a stitched answer */
export interface StitchedTrace {
  readonly traceId: string;
  /** The count of the junctions above this trace: 0 for the open trace */
  readonly depth: number;
  readonly spans: readonly SpanRow[];
  readonly logs: readonly LogRow[];
}

/** The answer of the route `trace/stitched` */
export interface Stitched {
  readonly traces: readonly StitchedTrace[];
  readonly junctions: readonly Junction[];
  /** True when a limit of the sink stopped the read */
  readonly truncated: boolean;
}

const readEnd = (value: unknown): JunctionEnd | undefined => {
  const traceId = textOf(value, "traceId");
  const spanId = textOf(value, "spanId");
  return traceId === undefined || spanId === undefined ? undefined : { traceId, spanId };
};

const readJunction = (value: unknown): Junction | undefined => {
  const from = readEnd(fieldOf(value, "from"));
  const to = readEnd(fieldOf(value, "to"));
  const state = JUNCTION_STATES.find((known) => known === textOf(value, "state"));
  return from === undefined || to === undefined || state === undefined ? undefined : { from, to, state };
};

const readStitchedTrace = (value: unknown): StitchedTrace | undefined => {
  const traceId = textOf(value, "traceId");
  if (traceId === undefined) return undefined;
  return {
    traceId,
    depth: numberOf(value, "depth") ?? 0,
    spans: arrayOf(value, "spans", readSpan) ?? [],
    logs: readLogs(arrayOf(value, "logs", (v) => v) ?? []),
  };
};

/** This function decodes the answer of the route `trace/stitched`. It skips a junction with no ids or with a state that it does not know. */
export const readStitched = (answer: unknown): Stitched => ({
  traces: arrayOf(answer, "traces", readStitchedTrace) ?? [],
  junctions: arrayOf(answer, "junctions", readJunction) ?? [],
  truncated: booleanOf(answer, "truncated") ?? false,
});

/** This function gives the key of a span in a stitched trace. The span id alone is not sufficient: it is unique in one trace only. */
export const spanKey = (span: JunctionEnd): string => `${span.traceId.toLowerCase()}/${span.spanId.toLowerCase()}`;

/**
 * This function gives the keys of the spans of a trace that another trace continues, from the trace alone. Such a span is a stub, or
 * a span that a span of another trace links to. The view shows an expand button at each one before it reads the stitched trace.
 */
export const callSpans = (detail: Pick<TraceDetail, "spans" | "linkedBy">, traceId: string): ReadonlySet<string> => {
  const id = traceId.toLowerCase();
  const stubs = detail.spans.filter((span) => span.attributes[JUNCTION_ROLE] === "stub" || span.links.some((link) => link.attributes[JUNCTION_LINK] === "forward"));
  // A forward link into this trace comes from its caller: the trace continues that caller, not the reverse.
  const linked = detail.linkedBy.filter((link) => link.traceId.toLowerCase() !== id && link.attributes[JUNCTION_LINK] !== "forward");
  return new Set([...stubs.map((span) => spanKey(span)), ...linked.map((link) => spanKey({ traceId, spanId: link.linkedSpanId }))]);
};

/** This function gives the stub that called a trace: the far end of the back link of its root, or undefined. */
export const callerOf = (spans: readonly SpanRow[]): JunctionEnd | undefined => {
  for (const span of spans) {
    const back = span.links.find((link) => link.attributes[JUNCTION_LINK] === "back");
    if (back !== undefined) return { traceId: back.traceId, spanId: back.spanId };
  }
  return undefined;
};

/** The spans that a person expanded, by their keys, or `all` for each one */
export type Expanded = "all" | ReadonlySet<string>;

/** This function tells if the span of a key is expanded. */
export const isExpanded = (expanded: Expanded, key: string): boolean => expanded === "all" || expanded.has(key);

/** This function expands a span, or closes it when it is expanded. `calls` has the keys of each span that can expand. */
export const toggled = (expanded: Expanded, key: string, calls: Iterable<string>): Expanded => {
  const next = new Set(expanded === "all" ? calls : expanded);
  if (!next.delete(key)) next.add(key);
  return next;
};

/** One row of a stitched waterfall: a row of the waterfall, and the junctions at its span */
export interface StitchedRow extends WaterfallRow {
  readonly junctions: readonly Junction[];
}

/** The waterfall of a stitched trace: the rows of each expanded trace, on one time axis */
export interface StitchedWaterfall {
  readonly rows: readonly StitchedRow[];
  readonly startMs: number;
  readonly durationMs: number;
  /** The count of the traces in the rows */
  readonly traces: number;
}

/**
 * This function gives the waterfall of the open trace with each expanded trace under its stub. The first trace of
 * `stitched` is the open trace. The rows of an expanded trace come directly after its stub, one level deeper. The time
 * axis goes from the first start to the last end of the rows. Thus a trace that ends after its caller makes it longer.
 * Each trace is in the rows at most one time. A junction with no stub in the answer shows at the first row of its trace.
 */
export const stitchedWaterfall = (stitched: Stitched, expanded: Expanded): StitchedWaterfall => {
  const traces = new Map(stitched.traces.map((trace) => [trace.traceId.toLowerCase(), trace]));
  const spans = new Set(stitched.traces.flatMap((trace) => trace.spans.map((span) => spanKey(span))));
  const junctions = new Map<string, Junction[]>();
  const add = (key: string, junction: Junction): void => {
    const list = junctions.get(key);
    if (list === undefined) junctions.set(key, [junction]);
    else list.push(junction);
  };
  const falls = new Map([...traces].map(([id, trace]) => [id, waterfall(trace.spans).rows]));
  for (const junction of stitched.junctions) {
    const key = spanKey(junction.from);
    const first = falls.get(junction.from.traceId.toLowerCase())?.[0]?.span;
    if (spans.has(key)) add(key, junction);
    else if (first !== undefined) add(spanKey(first), junction);
  }
  const rows: StitchedRow[] = [];
  const placed = new Set<string>();
  /** The recursion is as deep as the junctions of the answer: the sink stops at 8. */
  const place = (id: string, depth: number): void => {
    placed.add(id);
    for (const row of falls.get(id) ?? []) {
      const key = spanKey(row.span);
      const here = junctions.get(key) ?? [];
      rows.push({ ...row, depth: depth + row.depth, junctions: here });
      if (!isExpanded(expanded, key)) continue;
      for (const { to, state } of here) {
        const child = to.traceId.toLowerCase();
        if (state === "open" && !placed.has(child)) place(child, depth + row.depth + 1);
      }
    }
  };
  const open = stitched.traces[0]?.traceId.toLowerCase();
  if (open !== undefined) place(open, 0);
  if (rows.length === 0) return { rows: [], startMs: 0, durationMs: 0, traces: 0 };
  let startMs = Infinity;
  let endMs = -Infinity;
  for (const { span } of rows) {
    startMs = Math.min(startMs, span.startMs);
    endMs = Math.max(endMs, span.startMs + span.durationMs);
  }
  const durationMs = endMs - startMs;
  return {
    startMs,
    durationMs,
    traces: placed.size,
    rows: rows.map((row) => {
      const offsetMs = row.span.startMs - startMs;
      return { ...row, offsetMs, left: durationMs === 0 ? 0 : offsetMs / durationMs, width: durationMs === 0 ? 0 : row.span.durationMs / durationMs };
    }),
  };
};

/** This function gives the text of a junction that has no rows to show, or undefined for an open one. */
export const junctionText = (state: JunctionState): string | undefined =>
  ({
    open: undefined,
    repeat: "This trace is in the view under an earlier span.",
    closed: "This call continues in a trace that you do not have access to.",
    missing: "The store does not have the trace that continues this call.",
    cut: "The view stops here. Open the trace to see it.",
  })[state];
