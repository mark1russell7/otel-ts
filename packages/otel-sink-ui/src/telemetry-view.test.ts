// @vitest-environment happy-dom
/**
 * The UI test of the telemetry of the views: the page mounts the views over the SDK of a capture. Each panel draw is a
 * span with its queries under it, a failed panel gives one error record in its trace, and a tab change and a reload
 * are spans of user actions.
 */
import { captureTelemetry, type OwnSdkTelemetryCapture } from "@mark1russell7/rigor-testkit/otel";
import { context, SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./app.tsx";
import type { SinkParams, SinkQuery, SinkRoute } from "./model.ts";
import { sampleQuery } from "./sample.ts";
import { ATTR_PANEL, ATTR_PROFILE_KIND, ATTR_TAB, METRIC_DB_CLIENT_OPERATION_DURATION, TELEMETRY_SCOPE } from "./telemetry.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// happy-dom has no canvas. Grafana measures text on a canvas, so the test gives it a context that measures each character as 7 px.
HTMLCanvasElement.prototype.getContext = function getContext() {
  return new Proxy({ measureText: (value: string) => ({ width: value.length * 7 }) }, { get: (target, key) => (key in target ? target[key as "measureText"] : () => undefined) });
} as unknown as HTMLCanvasElement["getContext"];

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);

let root: Root | undefined;
let capture: OwnSdkTelemetryCapture;
let unregister: () => void;
let manager: AsyncLocalStorageContextManager;

beforeEach(() => {
  // The icons of @grafana/ui load by fetch, and the test has no server.
  vi.stubGlobal("fetch", async () => new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', { headers: { "content-type": "image/svg+xml" } }));
  manager = new AsyncLocalStorageContextManager().enable();
  context.setGlobalContextManager(manager);
  capture = captureTelemetry();
  unregister = capture.register();
});

afterEach(async () => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  unregister();
  await capture.shutdown();
  manager.disable();
  context.disable();
  vi.unstubAllGlobals();
});

/** The sample query, with another answer for the flame graph */
const queryWithFlame = (flame: () => Promise<unknown>): SinkQuery => {
  const sample = sampleQuery(NOW);
  return (route: SinkRoute, params: SinkParams) => (route === "flame" ? flame() : sample(route, params));
};

const mount = (query: SinkQuery): void => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(createElement(App, { query, now: () => NOW, tab: "profiles", range: "1h" })));
};

/** This function waits until the capture has a finished span of each name in `names`. */
const spansWith = async (...names: string[]): Promise<Awaited<ReturnType<OwnSdkTelemetryCapture["spans"]>>> => {
  for (let i = 0; i < 300; i++) {
    const spans = await capture.spans();
    if (names.every((name) => spans.some((span) => span.name === name))) return spans;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error(`no span ${names.join(", ")}: the spans are ${(await capture.spans()).map((s) => s.name).join(", ")}`);
};

describe("the telemetry of the views", () => {
  it("gives each panel draw a span with its query under it, and a duration point for each query", async () => {
    mount(queryWithFlame(async () => sampleQuery(NOW)("flame", {})));
    const spans = await spansWith("draw services", "draw flame graph");
    for (const [panel, route] of [["services", "services"], ["flame graph", "flame"]] as const) {
      const draw = spans.find((s) => s.name === `draw ${panel}`);
      const query = spans.find((s) => s.name === `sink ${route}`);
      expect(draw?.instrumentationScope.name).toBe(TELEMETRY_SCOPE);
      expect(draw?.attributes[ATTR_PANEL]).toBe(panel);
      expect(draw?.status.code).toBe(SpanStatusCode.UNSET);
      expect(query?.kind).toBe(SpanKind.CLIENT);
      expect(query?.parentSpanContext?.spanId).toBe(draw?.spanContext().spanId);
    }
    const routes = (await capture.metricPoints()).filter((p) => p.name === METRIC_DB_CLIENT_OPERATION_DURATION).map((p) => p.attributes["db.operation.name"]);
    expect(routes).toEqual(expect.arrayContaining(["services", "flame"]));
    expect(await capture.logRecords()).toEqual([]);
  });

  it("gives a failed panel one error record in the trace of its failed query", async () => {
    mount(queryWithFlame(() => Promise.reject(new TypeError("the sink is down"))));
    await act(async () => {});
    const spans = await spansWith("draw flame graph");
    const draw = spans.find((s) => s.name === "draw flame graph");
    const query = spans.find((s) => s.name === "sink flame");
    expect(draw?.status).toEqual({ code: SpanStatusCode.ERROR, message: "the sink is down" });
    expect(draw?.attributes["error.type"]).toBe("TypeError");
    expect(query?.status.code).toBe(SpanStatusCode.ERROR);
    const records = await capture.logRecords();
    expect(records).toHaveLength(1);
    expect(records[0]?.spanContext?.traceId).toBe(draw?.spanContext().traceId);
    expect(records[0]?.spanContext?.spanId).toBe(query?.spanContext().spanId);
    expect(document.body.textContent).toContain("the sink is down");
  });

  it("gives an answer that the panel cannot read an error record in the context of the draw", async () => {
    mount(queryWithFlame(async () => ({ not: "a flame graph" })));
    const spans = await spansWith("draw flame graph");
    const draw = spans.find((s) => s.name === "draw flame graph");
    expect(draw?.status.code).toBe(SpanStatusCode.ERROR);
    expect(spans.find((s) => s.name === "sink flame")?.status.code).toBe(SpanStatusCode.UNSET);
    const records = await capture.logRecords();
    expect(records).toHaveLength(1);
    expect(records[0]?.spanContext?.spanId).toBe(draw?.spanContext().spanId);
    expect(records[0]?.attributes).toMatchObject({ [ATTR_PANEL]: "flame graph", "exception.message": "The answer of the sink is not a flame graph." });
  });

  it("gives a change of the kind of profile a span with the kind", async () => {
    mount(sampleQuery(NOW));
    await spansWith("draw flame graph");
    const input = [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find((one) => document.querySelector(`label[for="${one.id}"]`)?.textContent === "Allocations");
    await act(async () => input?.click());
    const spans = await spansWith("change profile kind");
    expect(spans.find((s) => s.name === "change profile kind")?.attributes[ATTR_PROFILE_KIND]).toBe("alloc");
  });

  it("gives a tab change and a reload their spans", async () => {
    mount(queryWithFlame(async () => sampleQuery(NOW)("flame", {})));
    await spansWith("draw flame graph");
    const button = (label: string): HTMLElement => {
      const found = [...document.querySelectorAll<HTMLElement>("button, a, [role=tab]")].find((b) => b.textContent?.trim() === label);
      if (found === undefined) throw new Error(`no button ${label}`);
      return found;
    };
    await act(async () => button("Reload").click());
    await act(async () => button("Metrics").click());
    const spans = await spansWith("reload", "change tab");
    expect(spans.find((s) => s.name === "change tab")?.attributes[ATTR_TAB]).toBe("metrics");
    // The reload draws the flame graph again.
    expect(spans.filter((s) => s.name === "draw flame graph").length).toBeGreaterThanOrEqual(2);
  });
});
