// @vitest-environment happy-dom
import type { GrafanaTheme2 } from "@grafana/data";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LogDetails, SpanLogs } from "./details.tsx";
import { rangeOf, type LogRow, type SinkParams, type SinkQuery } from "./model.ts";
import { PointsList } from "./points-view.tsx";
import { sampleQuery } from "./sample.ts";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);

/** The parts of a theme that the details read. Node.js cannot load @grafana/data: it imports names from the CommonJS lodash. */
const theme = {
  colors: { background: { canvas: "#111" }, text: { primary: "#eee", secondary: "#aaa", link: "#6cf" }, border: { weak: "#333" } },
  typography: { fontFamilyMonospace: "monospace", fontWeightMedium: 500, bodySmall: { fontSize: "12px" }, h5: { fontSize: "16px" } },
} as unknown as GrafanaTheme2;

const log: LogRow = {
  timeMs: NOW,
  service: "api",
  severity: 17,
  body: "payment failed",
  traceId: "a".repeat(32),
  spanId: "b".repeat(16),
  attributes: { "code.function": "pay", "enduser.id": "u1", "request.id": "r1" },
  resource: { "service.version": "1.2.0", "service.instance.id": "i1", "host.name": "h1" },
  scope: { name: "lib", version: "1.0.0" },
};

let host: HTMLElement;
let root: Root;
const show = (node: ReactNode): Promise<void> => act(async () => root.render(node));
const press = (button: Element | null | undefined): Promise<void> =>
  act(async () => {
    if (!(button instanceof HTMLButtonElement)) throw new Error("The view has no such button.");
    button.click();
  });
/** The pairs of the part of the details with this test id, each as "key=value" */
const pairsOf = (testId: string): string[] =>
  [...host.querySelectorAll(`[data-testid="${testId}"] dt`)].map((key) => `${key.textContent}=${key.nextElementSibling?.textContent}`);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("the log records of a span", () => {
  it("open the full record: the scope, the context keys, the attributes and the resource", async () => {
    await show(createElement(SpanLogs, { logs: [log], theme, narrow: false }));
    expect(host.querySelector('[data-testid="log-details"]')).toBeNull();
    await press(host.querySelector("[data-span-log] button"));
    expect(pairsOf("log-details")).toContain("Scope=lib 1.0.0");
    expect(pairsOf("context")).toEqual(["enduser.id=u1", "request.id=r1"]);
    expect(pairsOf("attributes")).toEqual(["code.function=pay"]);
    expect(pairsOf("resource")).toEqual(["service.version=1.2.0", "service.instance.id=i1", "host.name=h1"]);
    await press(host.querySelector("[data-span-log] button"));
    expect(host.querySelector('[data-testid="log-details"]')).toBeNull();
  });

  it("show no empty part for a record of a sink before 0.4.10", async () => {
    await show(createElement(LogDetails, { row: { ...log, attributes: {}, resource: null, scope: null }, theme, narrow: false }));
    expect(pairsOf("log-details").map((pair) => pair.split("=")[0])).toEqual(["Time", "Service", "Severity", "Trace id", "Span id"]);
    expect(host.querySelectorAll("section")).toHaveLength(0);
  });

  it("open their trace and their span from the logs view", async () => {
    const opened: unknown[] = [];
    await show(createElement(LogDetails, { row: log, theme, narrow: false, onTrace: (...ids) => opened.push(ids) }));
    for (const button of host.querySelectorAll("dd button")) await press(button);
    expect(opened).toEqual([[log.traceId], [log.traceId, log.spanId]]);
  });
});

describe("the points of a metric", () => {
  const props = { metric: "v8js.memory.heap.used", range: rangeOf("1h", NOW), service: "checkout", theme, narrow: false, reload: 0 };

  it("show the newest points, and the full record of the newest one open", async () => {
    const asked: [string, SinkParams][] = [];
    const sample = sampleQuery(NOW);
    const query: SinkQuery = (route, params) => {
      asked.push([route, params]);
      return sample(route, params);
    };
    await show(createElement(PointsList, { ...props, query, first: true }));
    expect(asked).toEqual([["points", expect.objectContaining({ name: "v8js.memory.heap.used", service: "checkout" })]]);
    expect(host.querySelectorAll("[data-point]")).toHaveLength(20);
    expect(host.querySelectorAll('[data-testid="point-details"]')).toHaveLength(1);
    expect(pairsOf("point-details")).toContain("Scope=@opentelemetry/instrumentation-runtime-node 0.20.0");
    expect(pairsOf("attributes")).toEqual(["v8js.heap.space.name=new_space"]);
    expect(pairsOf("resource").slice(0, 2)).toEqual(["service.version=1.4.0", "service.instance.id=checkout-7f9c0-4100"]);
  });

  it("show the problem of a sink that gives no points", async () => {
    await show(createElement(PointsList, { ...props, first: false, query: async () => Promise.reject(new Error("no route points")) }));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("no route points");
  });
});
