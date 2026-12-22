/**
 * The junctions of the sample data. Some sample requests start a receipt job that continues in its own trace. The
 * trace of the request has a stub, and the new trace has a root with two spans. The links go both ways, as the helpers
 * of `@mark1russell7/otel-ts/spans` write them.
 */
import type { SinkParams } from "./model.ts";
import { JUNCTION_LINK, JUNCTION_ROLE, spanKey, type Junction, type Stitched, type StitchedTrace } from "./stitch.ts";
import type { LinkedBy, SpanRow, TraceDetail } from "./traces.ts";

/** The most junctions between the trace of the query and a trace of the sample answer */
const SAMPLE_DEPTH = 8;

/** The ids of the stub and of the root of a sample junction */
export interface SampleCall {
  readonly stub: { readonly traceId: string; readonly spanId: string };
  readonly root: { readonly traceId: string; readonly spanId: string };
}

/** This function makes a span the stub of a sample junction: the span has its role and the forward link to the root. */
export const sampleStub = (span: SpanRow, { root }: SampleCall): SpanRow => ({
  ...span,
  attributes: { ...span.attributes, [JUNCTION_ROLE]: "stub" },
  links: [...span.links, { ...root, attributes: { [JUNCTION_LINK]: "forward" } }],
});

/** This function gives the trace of a sample receipt job. It starts 40 ms after its stub, and ends after the request. */
export const sampleReceipt = (stub: SpanRow, { root }: SampleCall): SpanRow[] => {
  const startMs = stub.startMs + 40;
  const id = (n: number): string => (BigInt(`0x${root.spanId}`) + BigInt(n)).toString(16).padStart(16, "0");
  const span = (n: number, name: string, kind: number, start: number, durationMs: number): SpanRow => ({
    ...stub,
    traceId: root.traceId,
    spanId: id(n),
    parentId: n === 0 ? null : id(0),
    service: "receipts",
    name,
    kind,
    startMs: startMs + start,
    durationMs,
    attributes: n === 0 ? { [JUNCTION_ROLE]: "root" } : {},
    resource: { "service.name": "receipts" },
    scope: null,
    events: [],
    links: n === 0 ? [{ traceId: stub.traceId, spanId: stub.spanId, attributes: { [JUNCTION_LINK]: "back" } }] : [],
  });
  return [span(0, "write receipt", 5, 0, 420), span(1, "render PDF", 1, 10, 260), span(2, "PUT receipt.pdf", 3, 280, 120)];
};

/** This function gives the links of the spans `from` into the trace `traceId`, as the route `trace` gives them. */
export const linksInto = (from: readonly SpanRow[], traceId: string): LinkedBy[] =>
  from.flatMap((span) => span.links.filter((link) => link.traceId === traceId).map((link) => ({ traceId: span.traceId, spanId: span.spanId, linkedSpanId: link.spanId, attributes: link.attributes })));

/**
 * This function gives a sample answer of the route `trace/stitched`. It follows the links of the traces that
 * `detailOf` gives, with the rules of otel-sink. A forward link goes from a stub to a root. Each link of a root span goes back to its caller.
 */
export const sampleStitched = (params: SinkParams, detailOf: (traceId: string) => TraceDetail): Stitched => {
  const top = String(params["id"] ?? "").toLowerCase();
  const traces = new Map<string, StitchedTrace>();
  const junctions = new Map<string, Junction>();
  const add = (traceId: string, depth: number): void => {
    const { spans, logs } = detailOf(traceId);
    if (spans.length > 0) traces.set(traceId, { traceId, depth, spans, logs });
  };
  add(top, 0);
  for (const trace of traces.values()) {
    const { spans, linkedBy } = detailOf(trace.traceId);
    const forward = spans.flatMap((from) => from.links.filter((link) => link.attributes[JUNCTION_LINK] === "forward").map((to) => ({ from, to })));
    const back = linkedBy
      .filter((link) => link.traceId !== trace.traceId && link.attributes[JUNCTION_LINK] !== "forward")
      .filter((link) => detailOf(link.traceId).spans.some((span) => span.spanId === link.spanId && span.parentId === null))
      .map((link) => ({ from: { traceId: trace.traceId, spanId: link.linkedSpanId }, to: link }));
    for (const { from, to } of [...forward, ...back]) {
      const key = `${spanKey(from)} ${spanKey(to)}`;
      if (junctions.has(key)) continue;
      const known = traces.has(to.traceId);
      if (!known && trace.depth < SAMPLE_DEPTH) add(to.traceId, trace.depth + 1);
      const state = known ? "repeat" : traces.has(to.traceId) ? "open" : trace.depth < SAMPLE_DEPTH ? "missing" : "cut";
      junctions.set(key, { from: { traceId: from.traceId, spanId: from.spanId }, to: { traceId: to.traceId, spanId: to.spanId }, state });
    }
  }
  return { traces: [...traces.values()], junctions: [...junctions.values()], truncated: [...junctions.values()].some((junction) => junction.state === "cut") };
};
