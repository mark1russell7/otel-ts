/**
 * The model of the saved view "TraceQL" of the traces tab, with no React. It has the parameters and the decoder of the
 * route `traceql` of otel-sink, the texts of an answer and the example queries.
 */
import { arrayOf, fieldOf, numberOf, recordOf, textOf } from "@mark1russell7/optional/read";
import { attributeText, type QueryExample, type SinkParams, type TimeRange } from "./model.ts";
import { durationText, readTraces, TRACE_LIMIT, type TraceRow } from "./traces.ts";

/** The most spans of the span set of each trace that the view asks for. The sink gives at most 100. */
export const TRACEQL_SPANS = 3;

/** The inputs of a TraceQL query */
export interface TraceqlFilter {
  readonly range: TimeRange;
  /** The query */
  readonly query: string;
  /** Only the traces with a matched span of this service, when it is given */
  readonly service?: string | undefined;
  /** The most traces of the answer */
  readonly limit?: number | undefined;
  /** The most spans of the span set of each trace */
  readonly spans?: number | undefined;
}

/**
 * This function gives the parameters of the route `traceql` for a query. The query keeps its spaces, so the position of
 * a refusal is a position in the query box. There is no parameter `hidden`: the query function of the page adds it
 * from its access rule.
 */
export const traceqlParams = (filter: TraceqlFilter): SinkParams => ({
  query: filter.query,
  since: Math.floor(filter.range.fromMs),
  until: Math.ceil(filter.range.toMs),
  limit: filter.limit ?? TRACE_LIMIT,
  spans: filter.spans ?? TRACEQL_SPANS,
  ...(filter.service === undefined || filter.service === "" ? {} : { service: filter.service }),
});

/** A span of the span set of a trace */
export interface TraceqlSpanRow {
  readonly spanId: string;
  readonly service: string;
  readonly name: string;
  readonly startMs: number;
  readonly durationMs: number;
  /** The status code of OTLP: 0 unset, 1 ok, 2 error */
  readonly status: number;
  /** The value of each field of `select`, by the text of the field. A missing value is null. */
  readonly selected: Readonly<Record<string, unknown>>;
}

/** A trace in the answer of a TraceQL query: the trace as a search gives it, and its span set */
export interface TraceqlRow extends TraceRow {
  /** The count of the spans of the span set */
  readonly matched: number;
  /** The first spans of the span set, in the order of their start */
  readonly spanSet: readonly TraceqlSpanRow[];
  /** True when the trace has too many spans, and the query read only the first of them */
  readonly partial: boolean;
}

/** The answer of a TraceQL query */
export interface TraceqlResult {
  /** The traces with a span set, the newest first */
  readonly traces: readonly TraceqlRow[];
  readonly scannedSpans: number;
  readonly scannedTraces: number;
  /** False when a limit of the scan stopped the query before the end of the range */
  readonly complete: boolean;
}

const readSetSpan = (value: unknown): TraceqlSpanRow | undefined => {
  const spanId = textOf(value, "spanId");
  const startMs = numberOf(value, "startMs");
  if (spanId === undefined || startMs === undefined) return undefined;
  return {
    spanId,
    service: textOf(value, "service") ?? "",
    name: textOf(value, "name") ?? "",
    startMs,
    durationMs: Math.max(0, numberOf(value, "durationMs") ?? 0),
    status: numberOf(value, "status") ?? 0,
    selected: recordOf(value, "selected") ?? {},
  };
};

const readRow = (value: unknown): TraceqlRow | undefined => {
  const [row] = readTraces([value]);
  if (row === undefined) return undefined;
  const spanSet = arrayOf(value, "spanSet", readSetSpan) ?? [];
  return { ...row, matched: numberOf(value, "matched") ?? spanSet.length, spanSet, partial: fieldOf(value, "partial") === true };
};

/**
 * This function decodes the answer of the route `traceql`. It skips a row that is not a trace and a span with no id or
 * no start. It gives `undefined` for an answer with no list of traces.
 */
export const readTraceql = (answer: unknown): TraceqlResult | undefined => {
  const traces = arrayOf(answer, "traces", readRow);
  if (traces === undefined) return undefined;
  return {
    traces,
    scannedSpans: numberOf(answer, "scannedSpans") ?? 0,
    scannedTraces: numberOf(answer, "scannedTraces") ?? 0,
    complete: fieldOf(answer, "complete") !== false,
  };
};

/** This function gives the text of the count of the traces of an answer. `limit` is the most traces that the view asked for. */
export const traceqlCountText = (result: TraceqlResult, limit: number = TRACE_LIMIT): string => {
  const n = result.traces.length;
  return `${n} ${n === 1 ? "trace" : "traces"}${n >= limit ? ` (the newest ${limit})` : ""}`;
};

/** This function gives the text of the span set of a trace: its count, and how many of its spans the answer has. */
export const spanSetText = (row: Pick<TraceqlRow, "matched" | "spanSet" | "partial">): string => {
  const count = `${row.matched} matched ${row.matched === 1 ? "span" : "spans"}`;
  const first = row.spanSet.length < row.matched ? `, the first ${row.spanSet.length}` : "";
  return `${count}${first}${row.partial ? " (the query read only the first spans of this trace)" : ""}`;
};

/**
 * This function gives the fields of `select` of a span with their texts, in the order of the query. The sink gives the
 * field `duration` in nanoseconds, and a missing value as null: it shows as `nil`, the word of TraceQL.
 */
export const selectedEntries = (selected: Readonly<Record<string, unknown>>): (readonly [string, string])[] =>
  Object.entries(selected).map(([field, value]) => [
    field,
    value === null ? "nil" : field === "duration" && typeof value === "number" ? durationText(value / 1e6) : attributeText(value),
  ]);

/** The example queries of the TraceQL box. Each one runs on a sink and on the sample data. */
export const TRACEQL_EXAMPLES: readonly QueryExample[] = [
  { label: "Failed spans, with their status message", query: "{ status = error } | select(statusMessage)" },
  { label: "Server spans from 200 ms", query: "{ kind = server && duration >= 200ms }" },
  { label: "Calls from checkout to inventory", query: '{ resource.service.name = "checkout" } > { resource.service.name = "inventory" }' },
];
