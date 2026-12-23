// @vitest-environment happy-dom
/**
 * The UI test of a dashboard: the sample dashboard draws a panel of each panel type. A failed read shows the record of
 * the failure with its trace, each call gets a trace context, the picker of the edit mode changes the type of a panel,
 * and a row folds. happy-dom has no layout and no canvas, so the test gives the sizes and a canvas that draws nothing.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { isRow, traceIdsOf, type Dashboard, type DashboardQuery, type PanelFailure, type QueryCall, type VariableFailure } from "./dashboard.ts";
import { DashboardPage } from "./dashboards.tsx";
import type { SinkParams, SinkRoute } from "./model.ts";
import { PANEL_TYPE_IDS, type PanelTypeId } from "./panel-types.ts";
import type { DashboardSource } from "./list-panels.ts";
import { sampleDashboard, sampleDashboards } from "./sample-dashboard.ts";
import { sampleQuery } from "./sample.ts";
import { stubLayout } from "../test/dom-stubs.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);

beforeAll(() => stubLayout(1280));
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** This function waits until `find` gives a value, and lets React apply each answer. */
const until = async <T>(find: () => T | null | undefined | false, what: string): Promise<T> => {
  for (let i = 0; i < 300; i++) {
    const found = find();
    if (found !== null && found !== undefined && found !== false) return found;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error(`${what} did not come. The page is: ${document.body.textContent?.slice(0, 400)}`);
};

/** This function renders a dashboard page and gives the function that removes it. */
const render = (props: Parameters<typeof DashboardPage>[0]): (() => void) => {
  const container = document.createElement("div");
  document.body.append(container);
  let root: Root | undefined = createRoot(container);
  act(() => root?.render(createElement(DashboardPage, props)));
  return () => {
    act(() => root?.unmount());
    root = undefined;
    container.remove();
  };
};

/** The part of the draw of each panel type that shows that the panel drew its data */
const DRAWN: Readonly<Record<PanelTypeId, string>> = {
  timeseries: ".u-over",
  barchart: ".u-over",
  stat: "[data-stat]",
  gauge: "[data-gauge] [data-share]",
  bargauge: "[data-bar]",
  table: '[role="table"], [role="grid"]',
  piechart: "[data-slice]",
  "state-timeline": "[data-run]",
  "status-history": "[data-cell]",
  heatmap: "[data-heat]",
  histogram: "[data-bin]",
  xychart: "[data-xy] circle",
  nodeGraph: "[data-edge]",
  logs: "[data-log]",
  traces: "[data-trace]",
  flamegraph: "[data-frame]",
  alertlist: "[data-alert]",
  dashlist: "[data-dashboard]",
  text: "[data-markdown] a[href]",
};

describe("the sample dashboard", () => {
  const calls: { route: SinkRoute; params: SinkParams; call: QueryCall }[] = [];
  let remove: (() => void) | undefined;
  beforeAll(() => {
    const sample = sampleQuery(NOW);
    const query: DashboardQuery = (route, params, call) => {
      calls.push({ route, params, call });
      return sample(route, params);
    };
    remove = render({ query, dashboard: sampleDashboard(), now: () => NOW, mode: "dark", dashboards: sampleDashboards() });
  });
  afterAll(() => remove?.());

  it.each(PANEL_TYPE_IDS)("draws the panel of the type %s", async (type) => {
    const panel = await until(() => document.querySelector(`[data-type="${type}"][data-state="done"]`), `the panel ${type}`);
    // The Table of @grafana/ui loads its code after the first render.
    expect(await until(() => panel.querySelector(DRAWN[type]), `the draw of ${type}`)).not.toBeNull();
  });

  it("gives each call a trace context of its own, and no panel fails", async () => {
    await until(() => document.querySelectorAll('[data-state="done"]').length >= PANEL_TYPE_IDS.length, "each panel");
    expect(document.querySelector('[data-state="failed"]')).toBeNull();
    // Each panel but the text panel and the dashboard list reads data of the sink.
    expect(calls.length).toBeGreaterThanOrEqual(PANEL_TYPE_IDS.length - 2);
    for (const { call } of calls) expect(traceIdsOf(call.traceparent)).toBeDefined();
    expect(new Set(calls.map((c) => c.call.traceparent)).size).toBe(calls.length);
  });

  it("does not draw the panels of a folded row", () => {
    expect(document.querySelector('[data-panel="folded-delay"]')).toBeNull();
    expect(document.querySelector('[data-section="folded"] button[aria-expanded="false"]')?.textContent).toContain("1 panel");
  });

  it("draws the table of the transformations with the name of its override, and the legend table of a time series", async () => {
    const table = await until(() => document.querySelector('[data-panel="heap"] [role="table"], [data-panel="heap"] [role="grid"]'), "the table");
    const text = await until(() => (table.textContent?.includes("Largest") ? table.textContent : undefined), "the column of the override");
    expect(text).toContain("space");
    expect(text).toMatch(/[KM]iB/);
    const legend = await until(() => document.querySelector('[data-panel="delay"] table'), "the legend table");
    expect(legend.textContent).toContain("Mean");
    expect(legend.textContent).toContain("Max");
  });

  it("gives the levels of a state with their words, not only a color", () => {
    const words = document.querySelector('[data-type="state-timeline"] [aria-label="Levels"]')?.textContent ?? "";
    expect(words).toMatch(/OK|Warning|Bad/);
  });
});

describe("the list panels", () => {
  const listPanel = (type: PanelTypeId, options: Record<string, unknown> = {}): Record<string, unknown> => ({ title: "T", panels: [{ id: "p", type, title: "List", gridPos: { x: 0, y: 0, w: 12, h: 6 }, options }] });

  it("shows each alert with the word of its state, its labels and its silence, the worst first", async () => {
    const remove = render({ query: sampleQuery(NOW), dashboard: listPanel("alertlist", { show: "all", limit: 2 }), now: () => NOW });
    try {
      const rows = await until(() => (document.querySelectorAll("[data-alert]").length > 0 ? [...document.querySelectorAll<HTMLElement>("[data-alert]")] : undefined), "the alerts");
      expect(rows.map((row) => row.dataset["alert"])).toEqual(["alerting", "pending"]);
      expect(rows[0]?.textContent).toMatch(/^firingErrors of checkoutservice="checkout", team="core" · since 2026-12-05 \d\d:\d\d · silenced$/);
      expect(document.querySelector('[data-panel="p"]')?.textContent).toContain("1 more");
    } finally {
      remove();
    }
  });

  it("opens a dashboard of the list, and gives a failed list as the record of the panel with its trace", async () => {
    const opened: string[] = [];
    const failures: (PanelFailure | VariableFailure)[] = [];
    const seen: QueryCall[] = [];
    const good: DashboardSource = { ...sampleDashboards(), open: (uid) => opened.push(uid) };
    const remove = render({ query: sampleQuery(NOW), dashboard: listPanel("dashlist"), dashboards: good, now: () => NOW });
    try {
      const button = await until(() => document.querySelector<HTMLElement>('[data-dashboard="checkout"] button'), "the dashboard");
      await act(async () => button.click());
      expect(opened).toEqual(["checkout"]);
    } finally {
      remove();
    }
    const bad: DashboardSource = {
      list: async (call) => {
        seen.push(call);
        throw new Error("the store is closed");
      },
    };
    const removeBad = render({ query: sampleQuery(NOW), dashboard: listPanel("dashlist"), dashboards: bad, onFailure: (f) => failures.push(f), now: () => NOW });
    try {
      await until(() => document.querySelector('[data-testid="panel-failure"]'), "the failure");
      expect(failures).toEqual([expect.objectContaining({ kind: "panel-failure", type: "dashlist", route: undefined, message: "the store is closed", traceId: traceIdsOf(seen[0]?.traceparent ?? "")?.traceId })]);
    } finally {
      removeBad();
    }
  });

  it("tells that a page with no source has no list of dashboards", async () => {
    const remove = render({ query: sampleQuery(NOW), dashboard: listPanel("dashlist"), now: () => NOW });
    try {
      await until(() => document.querySelector('[data-panel="p"]')?.textContent?.includes("This page gives no list of dashboards."), "the words");
    } finally {
      remove();
    }
  });
});

describe("a flame graph panel of the heap", () => {
  it("asks for the allocations, and writes the bytes with their unit", async () => {
    const asked: SinkParams[] = [];
    const sample = sampleQuery(NOW);
    const query: DashboardQuery = (route, params) => {
      asked.push(params);
      return sample(route, params);
    };
    const dashboard: Dashboard = { title: "T", refreshMs: 0, variables: {}, panels: [{ id: "p", type: "flamegraph", title: "Heap", gridPos: { x: 0, y: 0, w: 12, h: 8 }, options: { profile: "alloc" } }] };
    const remove = render({ query, dashboard, now: () => NOW });
    try {
      const frame = await until(() => document.querySelector("[data-frame]"), "the flame graph");
      expect(asked[0]).toMatchObject({ type: "alloc_space", unit: "bytes" });
      expect(frame.closest("svg")?.getAttribute("aria-label")).toMatch(/^Flame graph of \d+ profiles, [\d.]+ MiB of alloc_space$/);
      expect(frame.closest("svg")?.outerHTML).toMatch(/: [\d.]+ MiB \(100 %\), self /);
    } finally {
      remove();
    }
  });
});

describe("a failed read", () => {
  it("shows the record of the failure with the trace of the call, and gives it to the page", async () => {
    const traceparent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
    const failures: (PanelFailure | VariableFailure)[] = [];
    const query: DashboardQuery = async () => {
      throw { problems: ["the query has a bad label"], position: 6 };
    };
    const dashboard = { title: "T", panels: [{ id: "p", type: "stat", title: "Calls", gridPos: { x: 0, y: 0, w: 6, h: 4 }, query: { lang: "promql", text: "up{x}" } }] };
    const remove = render({ query, dashboard, traceparent: () => traceparent, onFailure: (f) => failures.push(f), now: () => NOW });
    try {
      const shown = await until(() => document.querySelector<HTMLElement>('[data-testid="panel-failure"]'), "the failure");
      expect(shown.dataset["trace"]).toBe("0af7651916cd43dd8448eb211c80319c");
      expect(shown.textContent).toContain("the query has a bad label");
      expect(shown.textContent).toContain("promql");
      expect(failures).toEqual([expect.objectContaining({ kind: "panel-failure", panel: "p", message: "the query has a bad label", position: 6, traceId: "0af7651916cd43dd8448eb211c80319c" })]);
    } finally {
      remove();
    }
  });
});

describe("the edit mode", () => {
  it("changes the type of a panel with the picker, and keeps its query", async () => {
    const changes: Dashboard[] = [];
    const dashboard = { title: "T", panels: [{ id: "p", type: "stat", title: "Busy", gridPos: { x: 0, y: 0, w: 12, h: 6 }, query: { lang: "promql", text: "max(nodejs_eventloop_utilization)" } }] };
    const remove = render({ query: sampleQuery(NOW), dashboard, editing: true, onChange: (d) => changes.push(d), now: () => NOW });
    try {
      const open = await until(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "Type: Stat"), "the picker");
      await act(async () => open.click());
      const gauge = await until(() => document.querySelector<HTMLElement>('[role="radiogroup"] [data-pick="gauge"]'), "the type list");
      expect(document.querySelectorAll('[role="radio"]').length).toBe(PANEL_TYPE_IDS.length);
      await act(async () => gauge.click());
      await until(() => document.querySelector('[data-panel="p"][data-type="gauge"][data-state="done"] [data-gauge]'), "the gauge");
      const [last] = changes.slice(-1);
      expect(last?.panels[0]).toMatchObject({ id: "p", type: "gauge", query: { lang: "promql", text: "max(nodejs_eventloop_utilization)" }, options: { min: 0, max: 1, reduce: "last" } });
    } finally {
      remove();
    }
  });

  it("folds a row and opens it again", async () => {
    const changes: Dashboard[] = [];
    const remove = render({ query: sampleQuery(NOW), dashboard: sampleDashboard(), onChange: (d) => changes.push(d), now: () => NOW });
    try {
      const title = await until(() => document.querySelector<HTMLElement>('[data-section="memory"] button[aria-expanded="true"]'), "the row title");
      expect(document.querySelector('[data-panel="heap"]')).not.toBeNull();
      await act(async () => title.click());
      expect(document.querySelector('[data-panel="heap"]')).toBeNull();
      const row = changes.at(-1)?.panels.find((item) => item.id === "memory");
      expect(row !== undefined && isRow(row) && row.collapsed && row.panels.length).toBe(5);
      await act(async () => document.querySelector<HTMLElement>('[data-section="memory"] button')?.click());
      await until(() => document.querySelector('[data-panel="heap"]'), "the panels of the open row");
    } finally {
      remove();
    }
  });
});
