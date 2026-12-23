import { describe, expect, it } from "vitest";
import { rangeOf } from "./model.ts";
import { sampleQuery, sampleSpans, sampleTraces } from "./sample.ts";
import {
  durationText,
  eventPlace,
  linkedTraces,
  linkTarget,
  personChoices,
  personText,
  readTrace,
  readTraces,
  shortId,
  spanPerson,
  traceParams,
  waterfall,
  type SpanLink,
  type SpanRow,
} from "./traces.ts";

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
  statusMessage: null,
  resource: null,
  scope: null,
  events: [],
  links: [],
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

  it("sends the person of the person menu, and no person for the empty text", () => {
    const range = rangeOf("1h", NOW);
    expect(traceParams({ range, service: "", status: 2, enduser: "ana" })).toMatchObject({ status: 2, enduser: "ana" });
    expect(traceParams({ range, service: "", enduser: "" })).not.toHaveProperty("enduser");
  });
});

describe("the person menu", () => {
  it("lists the known persons and the persons of the traces, once each and in order, and none for a reader with no persons", () => {
    expect(personChoices([], [{ endusers: ["bo", "ana"] }, { endusers: ["ana", ""] }, { endusers: [] }])).toEqual(["ana", "bo"]);
    // A pick of ana gives only the traces of ana: the menu still lists bo.
    expect(personChoices(["ana", "bo"], [{ endusers: ["ana"] }])).toEqual(["ana", "bo"]);
    // A guest gets the traces with no persons, so the view shows no menu.
    expect(personChoices([], [{ endusers: [] }, { endusers: [] }])).toEqual([]);
  });

  it("keeps the traces of one person in the sample search", async () => {
    const query = sampleQuery(NOW);
    expect(((await query("traces", { since: NOW - 3_600_000 })) as unknown[]).length).toBeGreaterThan(0);
    expect(await query("traces", { since: NOW - 3_600_000, enduser: "ana" })).toEqual([]);
  });

  it("gives the short text of the persons of a trace", () => {
    expect([personText([]), personText(["ana"]), personText(["ana", "bo", "cy"])]).toEqual(["", "ana", "ana +2"]);
  });

  it("reads the person of a span from its attributes, else from its resource", () => {
    const base = span("a", null, 0, 1);
    expect(spanPerson(base)).toBeUndefined();
    expect(spanPerson({ ...base, resource: { "enduser.id": "ana", "enduser.source": "tailnet" } })).toBe("ana");
    expect(spanPerson({ ...base, attributes: { "enduser.id": "bo" }, resource: { "enduser.id": "ana" } })).toBe("bo");
    expect(spanPerson({ ...base, attributes: { "enduser.id": 7 }, resource: { "enduser.id": "" } })).toBeUndefined();
  });
});

describe("the decoders of the trace routes", () => {
  it("reads an array of traces or the field traces, and skips a row that is not a trace", () => {
    const row = { traceId: "a", service: "gateway", name: "GET /", startMs: 5, durationMs: 9, spans: 3, failed: 1, services: ["gateway", 7, "checkout"] };
    expect(readTraces([row, { name: "no id" }, null])).toEqual([{ ...row, services: ["gateway", "checkout"], endusers: [] }]);
    expect(readTraces([{ ...row, endusers: ["ana", 3, "bo"] }])[0]?.endusers).toEqual(["ana", "bo"]);
    expect(readTraces({ traces: [row] })).toHaveLength(1);
    expect(readTraces("nope")).toEqual([]);
  });

  it("reads the spans and the logs of one trace, with an empty parent as no parent", () => {
    const detail = readTrace({
      spans: [{ traceId: "t", spanId: "a", parentId: "", service: "s", name: "root", kind: 2, startMs: 1, durationMs: 4, status: 2, attributes: { k: 1 } }, { spanId: "bad" }],
      logs: [{ timeMs: 2, service: "s", severity: 17, body: "boom", traceId: "t", spanId: "a", attributes: {} }],
    });
    expect(detail.spans).toEqual([
      { traceId: "t", spanId: "a", parentId: null, service: "s", name: "root", kind: 2, startMs: 1, durationMs: 4, status: 2, attributes: { k: 1 }, statusMessage: null, resource: null, scope: null, events: [], links: [] },
    ]);
    expect(detail.logs.map((l) => l.body)).toEqual(["boom"]);
    expect(readTrace(null)).toEqual({ spans: [], logs: [], linkedBy: [] });
  });

  it("reads the full span of otel-sink 0.4.10: status message, resource, scope, events, links, and the links into the trace", () => {
    const detail = readTrace({
      spans: [
        {
          traceId: "t",
          spanId: "a",
          parentId: null,
          service: "s",
          name: "root",
          startMs: 1,
          durationMs: 4,
          status: 2,
          attributes: {},
          statusMessage: "boom",
          resource: { "host.name": "h1" },
          scope: { name: "lib", version: null },
          events: [{ timeMs: 2.5, name: "exception", attributes: { "exception.type": "E" } }, { name: "no time" }],
          links: [{ traceId: "u", spanId: "b", attributes: { r: 1 } }, { spanId: "no trace" }],
        },
      ],
      logs: [],
      linkedBy: [{ traceId: "v", spanId: "c", linkedSpanId: "a", attributes: {} }, { traceId: "v", spanId: "d" }],
    });
    expect(detail.spans[0]).toMatchObject({
      statusMessage: "boom",
      resource: { "host.name": "h1" },
      scope: { name: "lib", version: null },
      events: [{ timeMs: 2.5, name: "exception", attributes: { "exception.type": "E" } }],
      links: [{ traceId: "u", spanId: "b", attributes: { r: 1 } }],
    });
    expect(detail.linkedBy).toEqual([{ traceId: "v", spanId: "c", linkedSpanId: "a", attributes: {} }]);
  });
});

describe("the events and the links of a span", () => {
  it("places an event on the bar of its span, from 0 at its start to 1 at its end", () => {
    const bar = { startMs: 100, durationMs: 40 };
    expect(eventPlace(bar, 100)).toBe(0);
    expect(eventPlace(bar, 110)).toBe(0.25);
    expect(eventPlace(bar, 140)).toBe(1);
  });

  it("puts an event out of its span at the nearest end, and each event of a span of no duration at 0", () => {
    expect(eventPlace({ startMs: 100, durationMs: 40 }, 90)).toBe(0);
    expect(eventPlace({ startMs: 100, durationMs: 40 }, 500)).toBe(1);
    expect(eventPlace({ startMs: 100, durationMs: 0 }, 100)).toBe(0);
    expect(eventPlace({ startMs: 100, durationMs: 40 }, Number.NaN)).toBe(0);
  });

  it("gives each other trace that the links name one time, in order, up to a most", () => {
    const linked = (spanId: string, links: readonly SpanLink[]): SpanRow => ({ ...span(spanId, null, 0, 1), traceId: "T", links });
    const to = (traceId: string): SpanLink => ({ traceId, spanId: "x", attributes: {} });
    const spans = [linked("a", [to("B"), to("t"), to("c")]), linked("b", [to("b"), to("d")])];
    expect(linkedTraces(spans, "T")).toEqual(["b", "c", "d"]);
    expect(linkedTraces(spans, "T", 2)).toEqual(["b", "c"]);
    expect(linkedTraces([], "T")).toEqual([]);
  });

  it("opens a span of the open trace, a trace that the store has, and nothing for a missing or unchecked target", () => {
    const here = { traceId: "aa", spanIds: new Set(["s1"]) };
    const stored = new Map([
      ["bb", true],
      ["cc", false],
    ]);
    expect(linkTarget("AA", "s1", here, stored)).toBe("span");
    expect(linkTarget("aa", "gone", here, stored)).toBe("missing");
    expect(linkTarget("BB", "s9", here, stored)).toBe("trace");
    expect(linkTarget("cc", "s9", here, stored)).toBe("missing");
    expect(linkTarget("dd", "s9", here, stored)).toBe("unknown");
  });

  it("gives a short form of a long id", () => {
    expect(shortId("5eed000b5eed000b5eed000b5eed000b")).toBe("5eed000b…");
    expect(shortId("abc")).toBe("abc");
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

  it("have the full record: a failed trace links out and is linked by its retry, and the oldest records have no context", async () => {
    const query = sampleQuery(NOW);
    const traces = sampleTraces(NOW);
    const failed = readTrace(await query("trace", { id: traces[11]?.traceId ?? "" }));
    const span = failed.spans.find((s) => s.status === 2 && s.parentId !== null);
    expect(span).toMatchObject({ statusMessage: "stock service answered 503", scope: { name: "@opentelemetry/instrumentation-http" } });
    expect(Object.keys(span?.resource ?? {})).toHaveLength(13);
    expect(span?.events.map((e) => e.name)).toEqual(["cache miss", "exception"]);
    // One link goes to a trace that the store has, and one to a trace that it does not have.
    const answers = await Promise.all((span?.links ?? []).map(async (l) => readTrace(await query("trace", { id: l.traceId })).spans.length));
    expect(answers).toEqual([6, 0]);
    expect(failed.linkedBy).toEqual([{ traceId: traces[10]?.traceId, spanId: sampleSpans(NOW, 10)[0]?.spanId, linkedSpanId: failed.spans[0]?.spanId, attributes: { "link.reason": "retry of a failed request" } }]);
    const old = sampleSpans(NOW, 190);
    expect(old.every((s) => s.resource === null && s.scope === null && s.events.length === 0 && s.links.length === 0)).toBe(true);
  });
});

describe("the text of a duration", () => {
  it("gives microseconds, milliseconds or seconds", () => {
    expect(durationText(0.25)).toBe("250 µs");
    expect(durationText(3.456)).toBe("3.46 ms");
    expect(durationText(87.25)).toBe("87.3 ms");
    expect(durationText(1534)).toBe("1.53 s");
    // A value that rounds to the next unit shows in that unit.
    expect(durationText(0.9996)).toBe("1 ms");
    expect(durationText(999.96)).toBe("1 s");
    expect(durationText(0)).toBe("0 µs");
    expect(durationText(Number.NaN)).toBe("?");
    expect(durationText(-1)).toBe("?");
  });
});
