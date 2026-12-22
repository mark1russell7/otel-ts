// @vitest-environment happy-dom
/**
 * The test of the teardown of the DOM stubs. The tooltip of @grafana/ui starts a timer and does not stop it when its
 * chart goes. A timer that ends after happy-dom is gone stops the test run with "window is not defined".
 */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, beforeAll, expect, it } from "vitest";
import { DashboardPage } from "../src/dashboards.tsx";
import { sampleQuery } from "../src/sample.ts";
import { restoreLayout, stubLayout, TOOLTIP_TIMER_MS } from "./dom-stubs.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
const real = globalThis.setTimeout;

/** The open timers of the tooltip, with the delay of each timer */
const open = new Map<symbol, number>();
/** The delay of each timer that the tooltip started */
const delays: number[] = [];

beforeAll(() => {
  stubLayout(1280);
  globalThis.setTimeout = ((run: (...args: unknown[]) => void, delay = 0, ...args: unknown[]) => {
    if (!(new Error("the caller").stack ?? "").includes("TooltipPlugin2")) return real(run, delay, ...args);
    const id = Symbol("timer");
    open.set(id, delay);
    delays.push(delay);
    return real(() => {
      open.delete(id);
      run(...args);
    }, delay);
  }) as typeof setTimeout;
});
afterAll(() => {
  globalThis.setTimeout = real;
});

it("leaves no timer of the tooltip open after the teardown", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const panel = { id: "p", type: "timeseries", title: "Busy", gridPos: { x: 0, y: 0, w: 12, h: 6 }, query: { lang: "promql", text: "max(nodejs_eventloop_utilization)" } };
  act(() => root.render(createElement(DashboardPage, { query: sampleQuery(NOW), dashboard: { title: "T", panels: [panel] }, now: () => NOW })));
  for (let i = 0; i < 300 && delays.length === 0; i++) await act(() => new Promise((ok) => real(ok, 10)));
  // The chart started its tooltip, and the teardown knows the longest delay of the tooltip.
  expect(delays.length).toBeGreaterThan(0);
  expect(Math.max(...delays)).toBeLessThanOrEqual(TOOLTIP_TIMER_MS);
  act(() => root.unmount());
  container.remove();
  await restoreLayout();
  expect([...open.values()]).toEqual([]);
});
