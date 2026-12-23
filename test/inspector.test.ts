import { describe, expect, it } from "vitest";
import { ROOT_CONTEXT, TraceFlags, trace } from "@opentelemetry/api";
import { contextWith, defineContextKeys } from "../src/context.js";
import { CONTEXT_SOURCE, inspectContext, readContext, recentSignals, type InspectorSpan } from "../src/inspector.js";

const TRACE = "0af7651916cd43dd8448eb211c80319c";
const SPAN = "b7ad6b7169203331";

describe("inspectContext", () => {
  it("takes each value from the first source that has one, and names the source", () => {
    const view = inspectContext({
      keys: ["session.id", "workspace"],
      sources: [
        { name: "context", values: { "session.id": "s-1", workspace: "" } },
        { name: "localStorage", values: { workspace: "team-a", "session.id": "s-2" } },
      ],
    });
    expect(view.keys).toEqual([
      { key: "session.id", state: "set", value: "s-1", source: "context", conflicts: [{ source: "localStorage", value: "s-2" }] },
      { key: "workspace", state: "set", value: "team-a", source: "localStorage", conflicts: [] },
    ]);
    expect(view.missing).toEqual([]);
  });

  it("shows a key with no value as missing, and an optional key as absent", () => {
    const view = inspectContext({ keys: ["enduser.id", "record.id", "page.id"], optional: ["record.id"], sources: [{ name: "shim", values: { "page.id": "p-1", "enduser.id": null } }] });
    expect(view.keys.map((key) => [key.key, key.state])).toEqual([
      ["enduser.id", "missing"],
      ["record.id", "absent"],
      ["page.id", "set"],
    ]);
    expect(view.missing).toEqual(["enduser.id"]);
  });

  it("gives no trace for an invalid span context", () => {
    expect(inspectContext({ keys: [], sources: [], active: { traceId: "0".repeat(32), spanId: SPAN } }).trace).toBeUndefined();
    expect(inspectContext({ keys: [], sources: [], active: { traceId: TRACE, spanId: "xyz" } }).trace).toBeUndefined();
    expect(inspectContext({ keys: [], sources: [], active: { traceId: TRACE, spanId: SPAN, sampled: true } }).trace).toEqual({ traceId: TRACE, spanId: SPAN, sampled: true });
  });

  it("keeps the newest spans and log records first, to the limit", () => {
    const spans: InspectorSpan[] = [1, 3, 2].map((at) => ({ name: `s${at}`, traceId: TRACE, spanId: SPAN, startMs: at }));
    const view = inspectContext({ keys: [], sources: [], spans, logs: [{ body: "a", timeMs: 1 }, { body: "b", timeMs: 5 }], limit: 2 });
    expect(view.spans.map((span) => span.name)).toEqual(["s3", "s2"]);
    expect(view.logs.map((log) => log.body)).toEqual(["b", "a"]);
  });

  it("marks a baggage entry of a key that is not defined", () => {
    const view = inspectContext({ keys: [{ key: "session.id", cardinality: "high", propagate: "internal", maxLength: 256 }], sources: [], baggage: { "session.id": "s", other: "x" } });
    expect(view.baggage).toEqual([
      { key: "other", value: "x", defined: false },
      { key: "session.id", value: "s", defined: true },
    ]);
  });
});

describe("readContext", () => {
  const keys = defineContextKeys({ "inspector.test.page": { cardinality: "high", propagate: "none" } });

  it("reads the active span, the baggage and each defined key of a context", () => {
    const from = trace.setSpanContext(contextWith({ "session.id": "s-9", "inspector.test.page": "p-9" }, ROOT_CONTEXT), { traceId: TRACE, spanId: SPAN, traceFlags: TraceFlags.SAMPLED });
    const view = readContext({ from, keys: ["route"], optional: ["request.id", "record.id"], sources: () => [{ name: "router", values: { route: "/orders/" } }] });

    expect(view.trace).toEqual({ traceId: TRACE, spanId: SPAN, sampled: true });
    const byKey = Object.fromEntries(view.keys.map((key) => [key.key, key]));
    expect(byKey["session.id"]).toMatchObject({ state: "set", value: "s-9", source: CONTEXT_SOURCE, cardinality: "high", propagate: "internal" });
    expect(byKey["inspector.test.page"]).toMatchObject({ state: "set", value: "p-9", source: CONTEXT_SOURCE, propagate: "none" });
    expect(byKey["route"]).toMatchObject({ state: "set", value: "/orders/", source: "router" });
    expect(byKey["request.id"]?.state).toBe("absent");
    expect(view.missing).toEqual(["enduser.id", "otel_ts.workspace.id", "client.address"]);
    expect(view.baggage).toEqual([{ key: "session.id", value: "s-9", defined: true }]);
    expect(keys.rules.has("inspector.test.page")).toBe(true);
  });

  it("gives no trace and each common key as missing in the root context", () => {
    const view = readContext({ from: ROOT_CONTEXT });
    expect(view.trace).toBeUndefined();
    expect(view.missing).toEqual(expect.arrayContaining(["enduser.id", "session.id", "request.id", "record.id", "otel_ts.workspace.id", "client.address"]));
  });
});

describe("recentSignals", () => {
  it("keeps the last spans and log records of its processors, to the limit", () => {
    const recent = recentSignals(2);
    for (const name of ["a", "b", "c"]) {
      recent.spanProcessor.onEnd({
        name,
        spanContext: () => ({ traceId: TRACE, spanId: SPAN }),
        parentSpanContext: { spanId: "1111111111111111" },
        startTime: [1, 500_000_000],
        duration: [0, 2_000_000],
        status: { code: name === "c" ? 2 : 0 },
      });
    }
    recent.logProcessor.onEmit({ body: { a: 1 }, severityText: "WARN", hrTime: [2, 0], spanContext: { traceId: TRACE, spanId: SPAN } });
    recent.addLog({ body: "plain", timeMs: 3000 });

    expect(recent.spans().map((span) => span.name)).toEqual(["b", "c"]);
    expect(recent.spans()[1]).toEqual({ name: "c", traceId: TRACE, spanId: SPAN, parentSpanId: "1111111111111111", startMs: 1500, durationMs: 2, error: true });
    expect(recent.logs()).toEqual([
      { body: '{"a":1}', timeMs: 2000, severity: "WARN", traceId: TRACE, spanId: SPAN },
      { body: "plain", timeMs: 3000 },
    ]);
    const view = readContext({ from: ROOT_CONTEXT, recent });
    expect(view.spans.map((span) => span.name)).toEqual(["c", "b"]);
    expect(view.logs[0]?.body).toBe("plain");
  });
});
