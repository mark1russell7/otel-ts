// @vitest-environment happy-dom
/**
 * The UI test of the time range of a dashboard: a drag on the chart of one panel zooms each panel, an auto refresh
 * moves a preset range to the new time so that a new record shows, and a hidden tab sends no query.
 */
import { fakeClock } from "@mark1russell7/algebra/clock";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { DashboardQuery, QueryCall } from "./dashboard.ts";
import { DashboardPage } from "./dashboards.tsx";
import { LIVE_CALL, LIVE_POLL_MS } from "./live-panels.ts";
import type { SinkParams, SinkRoute, TimeRange } from "./model.ts";
import { sampleQuery } from "./sample.ts";
import { restoreLayout, stubLayout } from "../test/dom-stubs.ts";
import { drag, plotWidth, stubPlotBox } from "../test/plot-drag.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
const HOUR = 3_600_000;
const MINUTE = 60_000;
const DASHBOARD = {
  title: "Times",
  panels: [
    { id: "heap", type: "timeseries", title: "Heap", gridPos: { x: 0, y: 0, w: 12, h: 8 }, query: { lang: "promql", text: "v8js_memory_heap_used" } },
    { id: "busy", type: "stat", title: "Busy", gridPos: { x: 12, y: 0, w: 12, h: 4 }, query: { lang: "promql", text: "max(nodejs_eventloop_utilization)" } },
    { id: "lines", type: "logs", title: "Lines", gridPos: { x: 12, y: 4, w: 12, h: 4 }, query: { lang: "logql", text: '{service=~".+"}' } },
  ],
};
const PANELS = DASHBOARD.panels.map((panel) => panel.id);

let remove: (() => void) | undefined;
let unstub: (() => void) | undefined;
let visibility: DocumentVisibilityState = "visible";
const setVisibility = (state: DocumentVisibilityState): void => {
  visibility = state;
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeAll(() => {
  stubLayout(1280);
  unstub = stubPlotBox();
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => visibility === "hidden" });
});
afterAll(async () => {
  unstub?.();
  Reflect.deleteProperty(document, "visibilityState");
  Reflect.deleteProperty(document, "hidden");
  await restoreLayout();
});
afterEach(() => {
  remove?.();
  remove = undefined;
  visibility = "visible";
});

const until = async <T>(find: () => T | null | undefined | false, what: string): Promise<T> => {
  for (let i = 0; i < 300; i++) {
    const found = find();
    if (found !== null && found !== undefined && found !== false) return found;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error(`${what} did not come. The page is: ${document.body.textContent?.slice(0, 400)}`);
};

/** This function renders the dashboard with a wall clock and a timer clock that the test moves. */
const render = (extra: Partial<Parameters<typeof DashboardPage>[0]> = {}) => {
  const clock = fakeClock(0);
  const state = { nowMs: NOW };
  const calls: { readonly route: SinkRoute; readonly params: SinkParams; readonly call: QueryCall }[] = [];
  const query: DashboardQuery = async (route, params, call) => {
    calls.push({ route, params, call });
    // The sample has records up to the time of the read, so a range that ends later shows a newer record.
    return route === "stats" ? { sizes: { points: { rows: 1, bytes: 1 }, logs: { rows: 1, bytes: 1 } } } : sampleQuery(state.nowMs)(route, params);
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const now = (): number => state.nowMs;
  act(() => root.render(createElement(DashboardPage, { query, dashboard: DASHBOARD, now, clock, ...extra })));
  remove = () => {
    act(() => root.unmount());
    container.remove();
  };
  const of = (panel: string) => calls.filter((one) => one.call.panel === panel);
  /** The time range of the last query of each panel */
  const ranges = () => PANELS.map((id) => ({ fromMs: of(id).at(-1)?.params["since"], toMs: of(id).at(-1)?.params["until"] }));
  return { clock, state, calls, of, ranges };
};
type Page = ReturnType<typeof render>;

const button = (name: string) => [...document.querySelectorAll("button")].find((one) => one.textContent === name);
const drawn = () => document.querySelectorAll('[data-panel][data-state="done"]').length === PANELS.length;
const reads = (page: Page, range: TimeRange, what: string) =>
  until(() => drawn() && page.ranges().every((one) => one.fromMs === range.fromMs && one.toMs === range.toMs), what);
const plot = () => until(() => document.querySelector('[data-panel="heap"] .u-over'), "the chart of the panel");

const LAST_HOUR: TimeRange = { fromMs: NOW - HOUR, toMs: NOW };
const MIDDLE: TimeRange = { fromMs: NOW - 45 * MINUTE, toMs: NOW - 15 * MINUTE };

describe("a drag on the chart of a panel", () => {
  it("zooms each panel of the dashboard to the times of the drag, and the button ends the zoom", async () => {
    const zooms: (TimeRange | undefined)[] = [];
    const page = render({ range: "1h", onZoom: (range) => zooms.push(range) });
    await reads(page, LAST_HOUR, "the first draw");
    expect(button("Reset zoom")).toBeUndefined();

    await drag(await plot(), 0.25, 0.75);
    await reads(page, MIDDLE, "the read of the dragged range");
    expect(zooms).toEqual([MIDDLE]);

    // A drag of a few pixels is not a zoom.
    const over = await plot();
    const count = page.calls.length;
    await drag(over, 0.5, 0.5 + 0.2 / plotWidth(over));
    expect(page.calls).toHaveLength(count);

    await act(async () => button("Reset zoom")?.click());
    await reads(page, LAST_HOUR, "the range of the page");
    expect(zooms).toEqual([MIDDLE, undefined]);
    expect(button("Reset zoom")).toBeUndefined();
  }, 20_000);

  it("stops the live mode, and the start of the live mode ends the zoom", async () => {
    const modes: boolean[] = [];
    const page = render({ range: "1h", live: true, onLive: (on) => modes.push(on) });
    await until(() => drawn() && page.of(LIVE_CALL).length === 1, "the first draw");
    await drag(await plot(), 0.25, 0.75);
    await reads(page, MIDDLE, "the read of the dragged range");
    expect(modes).toEqual([false]);
    expect(page.clock.pending).toBe(0);

    await act(async () => button("Live")?.click());
    await reads(page, LAST_HOUR, "the live range");
    expect(modes).toEqual([false, true]);
    expect(button("Reset zoom")).toBeUndefined();
  }, 20_000);
});

describe("the auto refresh of a dashboard", () => {
  const refreshed = { ...DASHBOARD, refreshMs: 5000 };

  it("moves a preset range to the new time, so each panel reads the new records", async () => {
    const page = render({ dashboard: refreshed, range: "1h" });
    await reads(page, LAST_HOUR, "the first draw");
    page.state.nowMs = NOW + 5000;
    await act(async () => page.clock.advance(5000));
    // The draw of the last answer stays while the new one loads.
    expect(document.querySelector('[data-panel="busy"] [data-stat]')).not.toBeNull();
    await reads(page, { fromMs: NOW + 5000 - HOUR, toMs: NOW + 5000 }, "the read of the moved range");
    expect(PANELS.map((id) => page.of(id).length)).toEqual([2, 2, 2]);
  }, 20_000);

  it("keeps the times of an absolute range and of a zoom, and reads them again", async () => {
    const page = render({ dashboard: refreshed, range: LAST_HOUR });
    await reads(page, LAST_HOUR, "the first draw");
    page.state.nowMs = NOW + 5000;
    await act(async () => page.clock.advance(5000));
    await until(() => page.of("lines").length === 2 && drawn(), "the read of the refresh");
    expect(page.ranges()).toEqual(PANELS.map(() => LAST_HOUR));

    await drag(await plot(), 0.25, 0.75);
    await reads(page, MIDDLE, "the read of the dragged range");
    page.state.nowMs = NOW + 10_000;
    await act(async () => page.clock.advance(5000));
    await until(() => page.of("lines").length === 4 && drawn(), "the read of the zoom");
    expect(page.ranges()).toEqual(PANELS.map(() => MIDDLE));
  }, 20_000);

  it("sends no query from a hidden tab, and reads the new range at once when the tab shows", async () => {
    const page = render({ dashboard: refreshed, range: "1h" });
    await reads(page, LAST_HOUR, "the first draw");
    const count = page.calls.length;
    act(() => setVisibility("hidden"));
    await act(async () => page.clock.advance(60_000));
    expect(page.calls).toHaveLength(count);
    page.state.nowMs = NOW + 60_000;
    await act(async () => setVisibility("visible"));
    await reads(page, { fromMs: NOW + 60_000 - HOUR, toMs: NOW + 60_000 }, "the read when the tab shows");
  }, 20_000);

  it("starts no live poll in a hidden tab, and polls at once when the tab shows", async () => {
    visibility = "hidden";
    const page = render({ range: "1h", live: true });
    await reads(page, LAST_HOUR, "the first draw");
    await act(async () => page.clock.advance(3 * LIVE_POLL_MS));
    expect(page.of(LIVE_CALL)).toHaveLength(0);
    await act(async () => setVisibility("visible"));
    expect(page.of(LIVE_CALL)).toHaveLength(1);
    await until(drawn, "the live draw");
    await act(async () => page.clock.advance(LIVE_POLL_MS));
    expect(page.of(LIVE_CALL)).toHaveLength(2);
  }, 20_000);
});
