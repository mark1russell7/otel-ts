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
/** The roots of the running test. One test can show the view more than one time. */
const roots: Root[] = [];
// The async act also ends the work that the unmount starts, so no React work is left when happy-dom goes.
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  document.body.replaceChildren();
});

/** This function shows the view over one answer of the sink, and gives its section. */
const show = async (answer: unknown, nowMs = NOW): Promise<HTMLElement> => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  const query = async (route: string): Promise<unknown> => (route === "coverage/floors" ? answer : Promise.reject(new Error(`no route ${route}`)));
  await act(async () => root.render(createElement(CoverageView, { query, theme: createTheme(), reload: 0, now: () => nowMs, narrow: false })));
  for (let i = 0; i < 100 && container.querySelector('[data-view="coverage"]') === null; i++) await act(() => new Promise((ok) => setTimeout(ok, 10)));
  return container.querySelector<HTMLElement>('[data-view="coverage"]') as HTMLElement;
};

describe("the view Coverage", () => {
  it("shows the count of the problems, the overruns, and the broken limits and floors first", async () => {
    const view = await show(sampleCoverage(NOW));
    const summary = view.querySelector('[data-testid="coverage-summary"]')?.textContent;
    expect(summary).toContain("4 problems");
    expect(summary).toContain("Checked 20 min ago");
    expect(summary).toContain("4 floors, 2 budgets, 5 limits, a window of 60 min");
    expect(summary).not.toContain("stale");
    expect([...view.querySelectorAll("[data-metric]")].map((row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent))).toEqual([["queue.depth · gateway", "318", "200"]]);
    expect([...view.querySelectorAll("[data-limit]")].map((row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent))).toEqual([
      ["lost.spans · payments", "27", "≤ 0", "broken"],
      ["cross_service.traces · all services", "312", "≥ 50", "holds"],
      ["deep.share · checkout", "94.0%", "≥ 80.0%", "holds"],
      ["orphans.share · checkout", "0.4%", "≤ 2.0%", "holds"],
      ["lag.spans · payments", "6.50 s", "≤ 60 s", "holds"],
    ]);
    expect([...view.querySelectorAll("[data-floor]")].map((row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent))).toEqual([
      ["trace_id · logs of checkout", "412", "63.0%", "≥ 90.0%", "broken"],
      ["trace_id · logs of payments", "0", "–", "≥ 90.0%", "no records"],
      ["service.version · spans of checkout", "1840", "100.0%", "≥ 100.0%", "holds"],
      ["user.id · metrics of payments", "960", "0.0%", "≤ 0.0%", "holds"],
    ]);
  });

  it("tells a service with no export from a service with no spans, and shows no empty table of the limits", async () => {
    const reading = (measure: string, unit: string, holds: boolean) => ({ limit: { service: "api", measure, limit: 1 }, unit, better: "lower", value: null, holds });
    const limits = [reading("lag.logs", "s", true), reading("orphans.count", "{span}", false)];
    const view = await show({ floors: [], limits: [{}, {}], last: { atMs: NOW, sinceMs: NOW - 1, limits } });
    expect([...view.querySelectorAll("[data-limit]")].map((row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent))).toEqual([
      ["orphans.count · api", "–", "≤ 1", "no spans"],
      ["lag.logs · api", "–", "≤ 1 s", "no export"],
    ]);
    const old = await show({ floors: [{}], last: { atMs: NOW, sinceMs: NOW - 1, readings: [] } });
    expect(old.querySelector('[data-testid="coverage-limits"]')).toBeNull();
  });

  it("shows the count of the rows that it cannot read, because one of them can be a problem", async () => {
    const summary = (view: HTMLElement) => view.querySelector('[data-testid="coverage-summary"]')?.textContent;
    const last = { atMs: NOW, sinceMs: NOW - 1, readings: [{ holds: false }] };
    expect(summary(await show({ floors: [{}], last }))).toContain("1 not readable");
    expect(summary(await show(sampleCoverage(NOW)))).not.toContain("not readable");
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
