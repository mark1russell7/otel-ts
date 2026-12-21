// @vitest-environment happy-dom
/**
 * The bench case of the draw of a dashboard of 12 panels: from the mount to the draw of each panel, on the sample data.
 * It runs with `vitest bench --run src/dashboard-draw.bench.ts`, not in the test run. It checks that each panel drew
 * in each run, and it writes the times as one JSON line. It has no time limit: the time is of happy-dom with no
 * layout, so it compares two versions of the code on one computer, in CI.
 */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { stubLayout } from "../test/dom-stubs.ts";
import { DashboardPage } from "./dashboards.tsx";
import { sampleDashboard } from "./sample-dashboard.ts";
import { sampleQuery } from "./sample.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);

/** The panels of the case: the first 12 panels of the sample dashboard, with no rows */
const PANELS = 12;

/** The dashboard of the case */
const dashboard = (): Record<string, unknown> => {
  const all = (sampleDashboard()["panels"] as readonly Record<string, unknown>[]).filter((item) => item["type"] !== "row");
  return { title: "Bench", panels: all.slice(0, PANELS) };
};

beforeAll(() => stubLayout(1280));
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** This function mounts the dashboard, waits until each panel drew, and removes it. */
const drawOnce = async (): Promise<void> => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(createElement(DashboardPage, { query: sampleQuery(NOW), dashboard: dashboard(), now: () => NOW })));
  for (let i = 0; i < 500 && container.querySelectorAll('[data-state="done"]').length < PANELS; i++) await act(() => new Promise((ok) => setTimeout(ok, 1)));
  if (container.querySelectorAll('[data-state="done"]').length < PANELS) throw new Error("the dashboard did not draw each panel");
  act(() => root.unmount());
  container.remove();
};

describe("the bench of a dashboard", () => {
  test(`the draw of ${PANELS} panels`, async ({ bench }) => {
    let runs = 0;
    const result = await bench(`draw of ${PANELS} panels`, async () => {
      await drawOnce();
      runs += 1;
    }).run({ iterations: 5, warmupIterations: 1, time: 0 });
    expect(runs).toBeGreaterThanOrEqual(5);
    process.stdout.write(`${JSON.stringify({ record: "bench", case: `dashboard-draw-${PANELS}`, runs, result })}\n`);
  }, 120_000);
});
