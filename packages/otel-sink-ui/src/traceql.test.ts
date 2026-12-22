import { describe, expect, it } from "vitest";
import { positionOf, problemOf, rangeOf, type SinkParams, type SinkQuery } from "./model.ts";
import { sampleQuery } from "./sample.ts";
import { readTraceql, selectedEntries, spanSetText, TRACEQL_EXAMPLES, TRACEQL_SPANS, traceqlCountText, traceqlParams, type TraceqlResult, type TraceqlRow } from "./traceql.ts";
import { TRACE_LIMIT } from "./traces.ts";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const range = rangeOf("1h", NOW);

/** An answer as the route traceql of the sink gives it (TraceqlAnswer of @mark1russell7/otel-sink) */
const SPAN = { spanId: "b1", parentId: null, service: "api", name: "GET /", startMs: NOW, durationMs: 12.5, status: 2, kind: 2, selected: { statusMessage: "bad", ".x": null } };
const TRACE = { traceId: "a1", service: "api", name: "GET /", startMs: NOW, durationMs: 20, spans: 6, failed: 1, services: ["api"], matched: 4, spanSet: [SPAN], partial: false };

const ask = async (query: string, more: SinkParams = {}, sink: SinkQuery = sampleQuery(NOW)): Promise<TraceqlResult> => {
  const result = readTraceql(await sink("traceql", { ...traceqlParams({ range, query }), ...more }));
  if (result === undefined) throw new Error("no answer");
  return result;
};

const refusal = (query: string): Promise<unknown> => ask(query).then(() => undefined, (error: unknown) => error);

describe("the parameters of a TraceQL query", () => {
  it("has the query, the range, the limits, and the service only when it is given", () => {
    const base = { query: "{ }", since: NOW - 3_600_000, until: NOW, limit: TRACE_LIMIT, spans: TRACEQL_SPANS };
    expect(traceqlParams({ range, query: "{ }" })).toEqual(base);
    expect(traceqlParams({ range, query: "{ }", service: "" })).toEqual(base);
    expect(traceqlParams({ range, query: "{ }", service: "api", limit: 5, spans: 9 })).toEqual({ ...base, service: "api", limit: 5, spans: 9 });
  });

  it("keeps the first spaces of the query, so the position of a refusal is a position in the box", async () => {
    const query = "   { status = error } >> { }";
    expect(traceqlParams({ range, query })["query"]).toBe(query);
    expect(query.slice(positionOf(await refusal(query)))).toBe(">> { }");
  });
});

describe("the answer of the route traceql", () => {
  it("reads each trace with its root, its matched count and the first spans of its span set", () => {
    const { parentId: _parent, kind: _kind, ...span } = SPAN;
    expect(readTraceql({ traces: [TRACE], scannedSpans: 9, scannedTraces: 2, complete: false })).toEqual({
      traces: [{ ...TRACE, endusers: [], spanSet: [span] }],
      scannedSpans: 9,
      scannedTraces: 2,
      complete: false,
    });
  });

  it("skips a row that is not a trace and a span with no id, and refuses an answer with no traces", () => {
    const answer = readTraceql({ traces: [{ name: "x" }, 4, { ...TRACE, spanSet: [{ name: "x" }, SPAN], partial: true }] });
    expect(answer?.traces.map((t) => [t.traceId, t.spanSet.map((s) => s.spanId), t.partial])).toEqual([["a1", ["b1"], true]]);
    expect(answer?.complete).toBe(true);
    for (const other of [null, [], "x", { problems: ["bad"] }]) expect(readTraceql(other)).toBeUndefined();
  });

  it("gives the texts of the counts", () => {
    const row = (matched: number, shown: number, partial = false): TraceqlRow => ({ ...TRACE, endusers: [], matched, partial, spanSet: Array.from({ length: shown }, () => SPAN) });
    expect([spanSetText(row(1, 1)), spanSetText(row(3, 3)), spanSetText(row(4, 3))]).toEqual(["1 matched span", "3 matched spans", "4 matched spans, the first 3"]);
    expect(spanSetText(row(4, 3, true))).toBe("4 matched spans, the first 3 (the query read only the first spans of this trace)");
    const result = (n: number): TraceqlResult => ({ traces: Array.from({ length: n }, () => row(1, 1)), scannedSpans: 0, scannedTraces: 0, complete: true });
    expect([traceqlCountText(result(1)), traceqlCountText(result(2)), traceqlCountText(result(2), 2)]).toEqual(["1 trace", "2 traces", "2 traces (the newest 2)"]);
  });

  it("gives the fields of select in the order of the query, a duration as a duration and a missing value as nil", () => {
    expect(selectedEntries({ name: "GET /", duration: 250_000_000, ".b": null, ".a": 503, "span.duration": 7 })).toEqual([
      ["name", "GET /"],
      ["duration", "250 ms"],
      [".b", "nil"],
      [".a", "503"],
      ["span.duration", "7"],
    ]);
  });
});

describe("the route traceql of the sample", () => {
  it("answers each example query with traces, each with a span set", async () => {
    for (const { query } of TRACEQL_EXAMPLES) {
      const { traces } = await ask(query);
      expect(traces.length, query).toBeGreaterThan(0);
      for (const t of traces) expect([t.matched > 0, t.spanSet.length], query).toEqual([true, Math.min(t.matched, TRACEQL_SPANS)]);
    }
  });

  it("refuses a query out of its subset with a problem and the position of the part", async () => {
    const at = async (query: string): Promise<string> => {
      const error = await refusal(query);
      expect(problemOf(error), query).toContain("The demo has no sink.");
      return query.slice(positionOf(error));
    };
    expect(await at("{ status = error } >> { }")).toBe(">> { }");
    expect(await at("{ status = failed }")).toBe("failed }");
    expect(await at("{ name = 4 }")).toBe("4 }");
    expect(await at("{ duration > 5 }")).toBe("5 }");
    expect(await at("{ nam = 4 }")).toBe("nam = 4 }");
    expect(await at("{ } | count() > 2")).toBe("count() > 2");
    expect(await at("{ } || { }")).toBe("|| { }");
    expect(await at("{ status = error")).toBe("");
  });

  it("gives no hidden service when the query function of the page adds the parameter hidden", async () => {
    const hidden = "inventory";
    const guest: SinkQuery = (route, params) => sampleQuery(NOW)(route, route === "traceql" ? { ...params, hidden } : params);
    expect(JSON.stringify(await ask("{ }", { spans: 100 }))).toContain(hidden);
    const seen = await ask("{ }", { spans: 100 }, guest);
    expect(seen.traces.length).toBeGreaterThan(0);
    expect(JSON.stringify(seen)).not.toContain(hidden);
    // A request that starts a receipt job has one more span.
    expect(seen.traces.map((t) => [t.spans, t.matched]).find(([spans, matched]) => spans !== matched || (spans !== 4 && spans !== 5))).toBeUndefined();
    expect((await ask('{ name = "stock.read" }', {}, guest)).traces).toEqual([]);
  });
});
