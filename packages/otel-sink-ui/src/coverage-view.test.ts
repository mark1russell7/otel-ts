// @vitest-environment happy-dom
/** The UI test of the view Coverage: its summary, its problems and its state with no gate. */
import { createTheme } from "@grafana/data";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { CoverageView } from "./coverage-view.tsx";
import { sampleCoverage } from "./sample.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  document.body.replaceChildren();
});

/** This function shows the view over one answer of the sink, and gives its section. */
const show = async (answer: unknown, nowMs = NOW): Promise<HTMLElement> => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const query = async (route: string): Promise<unknown> => (route === "coverage/floors" ? answer : Promise.reject(new Error(`no route ${route}`)));
  await act(async () => root?.render(createElement(CoverageView, { query, theme: createTheme(), reload: 0, now: () => nowMs, narrow: false })));
  for (let i = 0; i < 100 && container.querySelector('[data-view="coverage"]') === null; i++) await act(() => new Promise((ok) => setTimeout(ok, 10)));
  return container.querySelector<HTMLElement>('[data-view="coverage"]') as HTMLElement;
};

describe("the view Coverage", () => {
  it("shows the count of the problems, the overruns and the broken floors first", async () => {
    const view = await show(sampleCoverage(NOW));
    const summary = view.querySelector('[data-testid="coverage-summary"]')?.textContent;
    expect(summary).toContain("3 problems");
    expect(summary).toContain("Checked 20 min ago");
    expect(summary).toContain("4 floors, 2 budgets, a window of 60 min");
    expect(summary).not.toContain("stale");
    expect([...view.querySelectorAll("[data-metric]")].map((row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent))).toEqual([["queue.depth · gateway", "318", "200"]]);
    expect([...view.querySelectorAll("[data-floor]")].map((row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent))).toEqual([
      ["trace_id · logs of checkout", "412", "63.0%", "≥ 90.0%", "broken"],
      ["trace_id · logs of payments", "0", "–", "≥ 90.0%", "no records"],
      ["service.version · spans of checkout", "1840", "100.0%", "≥ 100.0%", "holds"],
      ["user.id · metrics of payments", "960", "0.0%", "≤ 0.0%", "holds"],
    ]);
  });

  it("marks an old check as stale", async () => {
    expect((await show(sampleCoverage(NOW), NOW + 2 * 60 * 60_000)).querySelector('[data-testid="coverage-summary"]')?.textContent).toContain("stale");
  });

  it("does not show a green count before the first check", async () => {
    const summary = (await show({ floors: [{}], last: null })).querySelector('[data-testid="coverage-summary"]')?.textContent;
    expect(summary).toContain("No check yet");
    expect(summary).not.toContain("problems");
  });

  it("tells how to give a gate to a sink that has none", async () => {
    const view = await show({ floors: [], last: null });
    expect(view.textContent).toContain("SINK_COVERAGE");
    expect(view.querySelector('[data-testid="coverage-summary"]')).toBeNull();
  });
});
