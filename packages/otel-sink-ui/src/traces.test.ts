import { describe, expect, it } from "vitest";
import { rangeOf } from "./model.ts";
import { sampleQuery, sampleSpans, sampleTraces } from "./sample.ts";
import { durationText, readTrace, readTraces, traceParams, waterfall, type SpanRow } from "./traces.ts";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);

const span = (spanId: string, parentId: string | null, startMs: number, durationMs: number): SpanRow => ({
  traceId: "t",
  spanId,
  parentId,
  service: "s",
  name: spanId,
  kind: 1,
  startMs,
  durationMs,
  status: 0,
  attributes: {},
});

describe("trace search parameters", () => {
  it("gives the window and leaves out the empty filters", () => {
    const range = rangeOf("1h", NOW);
    expect(traceParams({ range, service: "" })).toEqual({ since: NOW - 3_600_000, until: NOW, limit: 100 });
    expect(traceParams({ range, service: "gateway", name: " GET * ", minMs: 0, status: 2, limit: 5 })).toEqual({
      since: NOW - 3_600_000,
      until: NOW,
      limit: 5,
      service: "gateway",
      name: "GET *",
      status: 2,
    });
    expect(traceParams({ range, service: "", minMs: 250 })).toMatchObject({ minMs: 250 });
    expect(traceParams({ range, service: "", minMs: Number.NaN })).not.toHaveProperty("minMs");
  });
});

describe("the decoders of the trace routes", () => {
  it("reads an array of traces or the field traces, and skips a row that is not a trace", () => {
    const row = { traceId: "a", service: "gateway", name: "GET /", startMs: 5, durationMs: 9, spans: 3, failed: 1, services: ["gateway", 7, "checkout"] };
    expect(readTraces([row, { name: "no id" }, null])).toEqual([{ ...row, services: ["gateway", "checkout"] }]);
    expect(readTraces({ traces: [row] })).toHaveLength(1);
    expect(readTraces("nope")).toEqual([]);
  });

  it("reads the spans and the logs of one trace, with an empty parent as no parent", () => {
    const detail = readTrace({
      spans: [{ traceId: "t", spanId: "a", parentId: "", service: "s", name: "root", kind: 2, startMs: 1, durationMs: 4, status: 2, attributes: { k: 1 } }, { spanId: "bad" }],
      logs: [{ timeMs: 2, service: "s", severity: 17, body: "boom", traceId: "t", spanId: "a", attributes: {} }],
    });
    expect(detail.spans).toEqual([{ traceId: "t", spanId: "a", parentId: null, service: "s", name: "root", kind: 2, startMs: 1, durationMs: 4, status: 2, attributes: { k: 1 } }]);
    expect(detail.logs.map((l) => l.body)).toEqual(["boom"]);
    expect(readTrace(null)).toEqual({ spans: [], logs: [] });
  });
});

describe("the waterfall of a trace", () => {
  it("puts each span after its parent, the children by their start, with the place of each bar", () => {
    const fall = waterfall([span("late", "root", 60, 40), span("root", null, 0, 100), span("early", "root", 10, 20), span("leaf", "early", 15, 5)]);
    expect(fall.rows.map((r) => [r.span.spanId, r.depth])).toEqual([["root", 0], ["early", 1], ["leaf", 2], ["late", 1]]);
    expect(fall.durationMs).toBe(100);
    const late = fall.rows[3];
    expect(late?.left).toBeCloseTo(0.6);
    expect(late?.width).toBeCloseTo(0.4);
    expect(late?.offsetMs).toBe(60);
  });

  it("shows a span whose parent is not in the trace as an orphan root, and each span of a loop once", () => {
    const fall = waterfall([span("a", "b", 0, 10), span("b", "a", 1, 5), span("c", "gone", 2, 1)]);
    expect(fall.rows).toHaveLength(3);
    expect(new Set(fall.rows.map((r) => r.span.spanId))).toEqual(new Set(["a", "b", "c"]));
    expect(fall.rows.find((r) => r.span.spanId === "c")?.orphan).toBe(true);
  });

  it("gives width 0 to a trace of no duration, and no rows to no spans", () => {
    expect(waterfall([span("a", null, 5, 0)]).rows[0]).toMatchObject({ left: 0, width: 0 });
    expect(waterfall([])).toEqual({ rows: [], startMs: 0, durationMs: 0 });
  });

  it("does not grow the call stack for a deep trace", () => {
    const deep = Array.from({ length: 20_000 }, (_, i) => span(`s${i}`, i === 0 ? null : `s${i - 1}`, i, 20_000 - i));
    const fall = waterfall(deep);
    expect(fall.rows).toHaveLength(20_000);
    expect(fall.rows.at(-1)?.depth).toBe(19_999);
  });
});

describe("the sample traces", () => {
  it("nest under one gateway root, and each eleventh fails in inventory", () => {
    const spans = sampleSpans(NOW, 11);
    const fall = waterfall(spans);
    expect(fall.rows[0]?.span.name).toBe("GET /api/stock");
    expect(fall.rows.map((r) => r.depth)).toEqual([0, 1, 2, 2, 3, 1]);
    expect(sampleTraces(NOW)[11]).toMatchObject({ failed: 2, spans: 6, services: ["checkout", "gateway", "inventory"] });
  });

  it("are filtered by the sample query as the sink filters them", async () => {
    const query = sampleQuery(NOW);
    const range = rangeOf("15m", NOW);
    const all = readTraces(await query("traces", traceParams({ range, service: "" })));
    expect(all.length).toBe(50);
    const failed = readTraces(await query("traces", traceParams({ range, service: "inventory", status: 2 })));
    expect(failed.every((t) => t.failed > 0)).toBe(true);
    expect(failed.length).toBe(5);
    const slow = readTraces(await query("traces", traceParams({ range: rangeOf("1h", NOW), service: "", name: "GET *", minMs: 250 })));
    expect(slow.every((t) => t.name.startsWith("GET") || t.durationMs >= 250)).toBe(true);
    const detail = readTrace(await query("trace", { id: all[0]?.traceId ?? "" }));
    expect(detail.spans).toHaveLength(6);
    expect(detail.logs.every((l) => l.traceId === all[0]?.traceId)).toBe(true);
    const spanIds = new Set(detail.spans.map((s) => s.spanId));
    expect(detail.logs.length).toBeGreaterThan(0);
    expect(detail.logs.every((l) => l.spanId !== null && spanIds.has(l.spanId))).toBe(true);
  });
});

describe("the text of a duration", () => {
  it("gives microseconds, milliseconds or seconds", () => {
    expect(durationText(0.25)).toBe("250 µs");
    expect(durationText(3.456)).toBe("3.46 ms");
    expect(durationText(87.25)).toBe("87.3 ms");
    expect(durationText(1534)).toBe("1.53 s");
    expect(durationText(-1)).toBe("?");
  });
});
