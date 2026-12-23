// @vitest-environment happy-dom
/**
 * The UI test of the live mode of a dashboard. The test gives the sizes of the sink and the clock, so it knows which
 * panel must read again. A panel keeps its draw while the next answer loads, and each other panel stays as it is.
 */
import { fakeClock } from "@mark1russell7/algebra/clock";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { makeSnapshot, snapshotQuery, type Snapshot } from "./dashboard-manage.ts";
import { readDashboard, traceIdsOf, type DashboardQuery, type QueryCall } from "./dashboard.ts";
import { DashboardPage } from "./dashboards.tsx";
import { LIVE_CALL, LIVE_POLL_MS } from "./live-panels.ts";
import type { SinkParams, SinkRoute, TimeRange } from "./model.ts";
import { sampleQuery } from "./sample.ts";
import { restoreLayout, stubLayout } from "../test/dom-stubs.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
const HOUR = 3_600_000;
const RANGE: TimeRange = { fromMs: NOW - HOUR, toMs: NOW };
const DASHBOARD = {
  title: "Live",
  panels: [
    { id: "busy", type: "stat", title: "Busy", gridPos: { x: 0, y: 0, w: 12, h: 6 }, query: { lang: "promql", text: "max(nodejs_eventloop_utilization)" } },
    { id: "lines", type: "logs", title: "Lines", gridPos: { x: 12, y: 0, w: 12, h: 6 }, query: { lang: "logql", text: '{service=~".+"}' } },
  ],
};

let remove: (() => void) | undefined;
beforeAll(() => stubLayout(1280));
afterAll(restoreLayout);
afterEach(() => {
  remove?.();
  remove = undefined;
});

const until = async <T>(find: () => T | null | undefined | false, what: string): Promise<T> => {
  for (let i = 0; i < 300; i++) {
    const found = find();
    if (found !== null && found !== undefined && found !== false) return found;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error(`${what} did not come. The page is: ${document.body.textContent?.slice(0, 400)}`);
};

/** This function renders the dashboard with sizes and a clock that the test changes. */
const render = (extra: Partial<Parameters<typeof DashboardPage>[0]> = {}) => {
  const clock = fakeClock(0);
  const state = { nowMs: NOW, points: 10, logs: 10, down: false, hold: undefined as Promise<void> | undefined };
  const calls: { readonly route: SinkRoute; readonly params: SinkParams; readonly call: QueryCall }[] = [];
  const sample = sampleQuery(NOW);
  const query: DashboardQuery = async (route, params, call) => {
    calls.push({ route, params, call });
    if (route === "stats") {
      if (state.down) throw new Error("the sink is away");
      return { sizes: { points: { rows: state.points, bytes: 1 }, logs: { rows: state.logs, bytes: 1 }, events: {} } };
    }
    await state.hold;
    return sample(route, params);
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(createElement(DashboardPage, { query, dashboard: DASHBOARD, range: RANGE, now: () => state.nowMs, clock, ...extra })));
  remove = () => {
    act(() => root.unmount());
    container.remove();
  };
  const of = (panel: string) => calls.filter((one) => one.call.panel === panel);
  return { clock, state, calls, of, step: () => act(() => clock.advance(LIVE_POLL_MS)) };
};
const button = (name: string) => [...document.querySelectorAll("button")].find((one) => one.textContent === name);
const drawn = () => document.querySelectorAll('[data-panel][data-state="done"]').length === 2;

describe("the live mode of a dashboard", () => {
  it("reads only the panel whose records arrive, up to the time of the arrival, and keeps its draw in the load", async () => {
    const page = render({ live: true });
    await until(() => drawn() && page.of(LIVE_CALL).length === 1, "the first draw");
    const lines = page.of("lines").length;
    const busy = page.of("busy").length;

    // No new record: a poll and no read of a panel.
    await page.step();
    await until(() => page.of(LIVE_CALL).length === 2, "the second poll");
    expect([page.of("busy").length, page.of("lines").length]).toEqual([busy, lines]);

    // New metric points: the panel of the metric reads again, and the panel of the logs does not.
    let release = (): void => undefined;
    page.state.hold = new Promise((ok) => (release = ok));
    page.state.points += 1;
    page.state.nowMs = NOW + 60_000;
    await page.step();
    const next = await until(() => page.of("busy")[busy], "the read of the metric panel");
    expect(next.params).toMatchObject({ since: NOW + 60_000 - HOUR, until: NOW + 60_000 });
    expect(document.querySelector('[data-panel="busy"]')?.getAttribute("data-state")).toBe("loading");
    expect(document.querySelector('[data-panel="busy"] [data-stat]')).not.toBeNull();
    release();
    await until(drawn, "the new draw");
    expect(page.of("lines")).toHaveLength(lines);
    // Each poll has a trace of its own, as each other call has.
    expect(new Set(page.of(LIVE_CALL).map(({ call }) => traceIdsOf(call.traceparent)?.traceId)).size).toBe(page.of(LIVE_CALL).length);
  });

  it("is off by default, starts and stops with the button, and holds the panels still after the stop", async () => {
    const modes: boolean[] = [];
    const page = render({ onLive: (on) => modes.push(on) });
    await until(drawn, "the first draw");
    await page.step();
    expect(page.of(LIVE_CALL)).toHaveLength(0);

    page.state.nowMs = NOW + 5000;
    await act(async () => button("Live")?.click());
    await until(() => drawn() && page.of("busy").at(-1)?.params["until"] === NOW + 5000, "the live read");
    expect(button("Stop live")?.getAttribute("aria-pressed")).toBe("true");

    await act(async () => button("Stop live")?.click());
    const count = page.calls.length;
    page.state.points += 1;
    await page.step();
    expect(page.calls).toHaveLength(count);
    expect(page.clock.pending).toBe(0);
    expect(modes).toEqual([true, false]);
  });

  it("tells a failed live read in the bar, keeps the panels, and goes on after it", async () => {
    const page = render({ live: true });
    await until(() => drawn() && page.of(LIVE_CALL).length === 1, "the first draw");
    page.state.down = true;
    await page.step();
    const problem = await until(() => document.querySelector('[data-testid="live-problem"]'), "the problem");
    expect(problem.textContent).toContain("the sink is away");
    expect(drawn()).toBe(true);
    page.state.down = false;
    await page.step();
    await until(() => document.querySelector('[data-testid="live-problem"]') === null, "the end of the problem");
  });

  it("changes nothing in a snapshot, because no record arrives in it", async () => {
    const first = render();
    await until(drawn, "the first draw");
    const answers = Object.fromEntries(["busy", "lines"].map((id) => [id, { route: "promql" as const, params: {}, answer: {} }]));
    const snapshot = makeSnapshot({ dashboard: readDashboard(DASHBOARD).dashboard, range: RANGE, answers, atMs: NOW }) as Snapshot;
    expect(await snapshotQuery(snapshot)("stats", {}, { traceparent: "", panel: LIVE_CALL })).toEqual({ sizes: {} });
    expect(first.of(LIVE_CALL)).toHaveLength(0);
  });
});
