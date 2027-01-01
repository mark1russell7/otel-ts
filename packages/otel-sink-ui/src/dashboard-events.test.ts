// @vitest-environment happy-dom
/**
 * The UI test of the events on the panels of a dashboard: the marks on each panel with a time axis, one read for all
 * panels, the filter of one panel, the note of a Ctrl+click, and the span of the read in the trace of the page.
 */
import { fakeClock } from "@mark1russell7/algebra/clock";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { context } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { EVENTS_CALL, type EventsFailure, type NoteTrace, type NoteRequest } from "./chart-events.ts";
import { sharedReads } from "./dashboard-events.tsx";
import { makeSnapshot, readSnapshot, recordAnswers, snapshotQuery, type Snapshot } from "./dashboard-manage.ts";
import type { DashboardStore } from "./dashboard-store.ts";
import { readDashboard, traceIdsOf, type DashboardQuery, type QueryCall } from "./dashboard.ts";
import { DashboardManagerPage, DashboardPage, type DashboardEvents } from "./dashboards.tsx";
import { LIVE_POLL_MS } from "./live-panels.ts";
import type { SinkParams, SinkRoute, TimeRange } from "./model.ts";
import { TIME_PANEL_IDS as TIME_TYPES } from "./panel-types.ts";
import { sampleQuery } from "./sample.ts";
import { restoreLayout, stubLayout } from "../test/dom-stubs.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 11, 21, 12);
const HOUR = 3_600_000;
const FIXED = { fromMs: NOW - HOUR, toMs: NOW };
const PAGE_TRACE = "0af7651916cd43dd8448eb211c80319c";
const PAGE = `00-${PAGE_TRACE}-b7ad6b7169203331-01`;
const UP = { lang: "promql", text: "max(nodejs_eventloop_utilization)" };
/** The box of each plot on the screen: 600 px for the range of one hour, so each pixel is 6 s */
const PLOT = { left: 40, top: 10, width: 600, height: 200, right: 640, bottom: 210, x: 40, y: 10, toJSON: () => ({}) } as DOMRect;
const KINDS = ["alert.fired", "ci.run", "deploy.site", "note", "restart.service"];

const boxOf = Element.prototype.getBoundingClientRect;
beforeAll(() => {
  stubLayout(1280);
  // happy-dom has no layout, so each plot gets one box. The code of uPlot and of the panels runs as in a browser.
  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    return this.matches(".u-over, [data-time-plot]") ? PLOT : boxOf.call(this);
  };
});
afterAll(async () => {
  Element.prototype.getBoundingClientRect = boxOf;
  await restoreLayout();
});

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
const render = (page: ReactElement): void => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(page));
};

const until = async <T>(find: () => T | null | undefined | false, what: string): Promise<T> => {
  for (let i = 0; i < 300; i++) {
    const found = find();
    if (found !== null && found !== undefined && found !== false) return found;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error(`${what} did not come. The page is: ${document.body.textContent?.slice(0, 400)}`);
};
const marks = (panel: string): string[] => [...document.querySelectorAll(`[data-panel="${panel}"] [data-mark]`)].map((one) => one.getAttribute("data-mark") ?? "").toSorted();
const click = (element: Element | null | undefined): Promise<void> => act(async () => (element as HTMLElement | null | undefined)?.click());
const button = (label: string): HTMLElement | undefined => [...document.querySelectorAll("button")].find((one) => one.textContent?.trim() === label);

const DASHBOARD = {
  title: "T",
  panels: [...TIME_TYPES, "stat" as const].map((type, i) => ({ id: type, type, title: type, gridPos: { x: (i % 2) * 12, y: Math.floor(i / 2) * 8, w: 12, h: 8 }, query: UP })),
};

/** The query function of a page: it keeps the calls of the events */
const page = (): { readonly query: DashboardQuery; readonly reads: { readonly params: SinkParams; readonly call: QueryCall }[] } => {
  const reads: { params: SinkParams; call: QueryCall }[] = [];
  return {
    reads,
    query: async (route: SinkRoute, params: SinkParams, call: QueryCall) => {
      if (route === "chart-events") reads.push({ params, call });
      return sampleQuery(NOW)(route, params);
    },
  };
};
const mount = (query: DashboardQuery, events?: DashboardEvents): void => render(createElement(DashboardPage, { query, dashboard: DASHBOARD, now: () => NOW, range: "1h", ...(events === undefined ? {} : { events }) }));

/** A store with one dashboard */
const oneDashboard = (): DashboardStore =>
  ({
    list: async () => [{ uid: "one", title: "T", tags: [], folder: "", starred: false, version: 1, updatedMs: NOW }],
    load: async () => ({ uid: "one", version: 1, dashboard: DASHBOARD }),
    save: async () => ({ kind: "saved", version: 2 }),
  }) as unknown as DashboardStore;

describe("the events on the panels of a dashboard", () => {
  it("shows the marks on each panel with a time axis, with one read for all panels", async () => {
    const { query, reads } = page();
    mount(query, {});
    for (const type of TIME_TYPES) {
      await until(() => marks(type).length === KINDS.length, `the marks of ${type}`);
      expect(marks(type)).toEqual(KINDS);
    }
    expect(reads.map((one) => one.params)).toEqual([{ since: NOW - HOUR, until: NOW, limit: 500 }]);
    expect(reads[0]?.call.panel).toBe(EVENTS_CALL);
    // A stat has no time axis, so it has no bar of the kinds.
    expect(document.querySelector('[data-panel="stat"] [data-testid="chart-events"]')).toBeNull();
    // The card has the link of the event.
    await click(document.querySelector('[data-panel="heatmap"] [data-mark="deploy.site"]'));
    expect(document.querySelector('[data-panel="heatmap"] [data-testid="event-card"] a')?.getAttribute("href")).toBe("https://example.com/deploys/2.4.0");
  });

  it("hides a kind on one panel only, and keeps the filter when the panels read again", async () => {
    const { query, reads } = page();
    mount(query, {});
    await until(() => marks("timeseries").length === KINDS.length && marks("barchart").length === KINDS.length, "the marks");
    await click(document.querySelector('[data-panel="timeseries"] button[data-kind="ci.run"]'));
    const rest = KINDS.filter((kind) => kind !== "ci.run");
    expect(marks("timeseries")).toEqual(rest);
    expect(marks("barchart")).toEqual(KINDS);
    await click(button("Refresh"));
    await until(() => reads.length === 2 && document.querySelectorAll('[data-state="loading"]').length === 0 && marks("timeseries").length > 0, "the refresh");
    expect(marks("timeseries")).toEqual(rest);
  });

  it("adds a note with a Ctrl+click on a cell, and each panel reads the events again one time", async () => {
    const { query, reads } = page();
    const sent: NoteRequest[] = [];
    mount(query, { write: async (request) => sent.push(request) });
    await until(() => marks("status-history").length === KINDS.length, "the marks");
    const cell = await until(() => document.querySelector('[data-panel="status-history"] [data-cell]'), "a cell");
    await act(async () => cell.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true, clientX: PLOT.left - 10 })));
    expect(document.querySelector('[data-testid="note-form"]')).toBeNull();
    await act(async () => cell.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true, clientX: PLOT.left + 300 })));
    const text = await until(() => document.querySelector<HTMLInputElement>('[data-testid="note-form"] input[aria-label="Text"]'), "the form");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(text, "Cache flushed");
      text.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button("Add"));
    await until(() => reads.length === 2, "the second read");
    expect(sent).toEqual([{ method: "POST", path: "/api/annotations", body: { time: NOW - HOUR / 2, timeEnd: null, text: "Cache flushed", tags: [] } }]);
    await act(() => new Promise((ok) => setTimeout(ok, 50)));
    expect(reads).toHaveLength(2);
  });

  it("asks for the service and the names of the page, and shows no events with no setting", async () => {
    const some = page();
    mount(some.query, { service: "web", names: ["deploy.*", "note"] });
    await until(() => some.reads.length > 0, "the read");
    expect(some.reads[0]?.params).toEqual({ since: NOW - HOUR, until: NOW, limit: 500, service: "web", name: "deploy.*,note" });
    act(() => root?.unmount());
    const none = page();
    mount(none.query);
    await until(() => document.querySelector('[data-panel="timeseries"] .u-over'), "the chart");
    expect(none.reads).toEqual([]);
    expect(document.querySelector('[data-testid="chart-events"]')).toBeNull();
  });

  it("does not show the events of the old service while the new service loads", async () => {
    let open: (() => void) | undefined;
    const query: DashboardQuery = async (route, params) => {
      if (route === "chart-events" && params["service"] === "api") await new Promise<void>((ok) => (open = ok));
      return sampleQuery(NOW)(route, params);
    };
    const of = (service: string) => createElement(DashboardPage, { query, dashboard: DASHBOARD, now: () => NOW, range: FIXED, events: { service } });
    render(of("web"));
    await until(() => document.querySelector('[data-panel="timeseries"] button[data-kind]'), "the events of web");
    act(() => root?.render(of("api")));
    await until(() => open, "the read of api");
    expect(document.querySelector('[data-panel="timeseries"] button[data-kind]')).toBeNull();
    expect(document.querySelector('[data-panel="timeseries"] [data-testid="chart-events"]')?.textContent).toContain("loading…");
    await act(async () => open?.());
  });

  it("shows that a new range loads, and keeps the events after a small move of the range", async () => {
    let open: (() => void) | undefined;
    const held = new Set<number>();
    const query: DashboardQuery = async (route, params) => {
      if (route === "chart-events" && held.has(Number(params["until"]))) await new Promise<void>((ok) => (open = ok));
      return sampleQuery(NOW)(route, params);
    };
    const of = (range: TimeRange) => createElement(DashboardPage, { query, dashboard: DASHBOARD, now: () => NOW, range, events: {} });
    const kinds = (): number => document.querySelectorAll('[data-panel="timeseries"] button[data-kind]').length;
    render(of(FIXED));
    await until(() => kinds() === KINDS.length, "the events");
    held.add(NOW + 60_000);
    act(() => root?.render(of({ fromMs: FIXED.fromMs + 60_000, toMs: NOW + 60_000 })));
    await until(() => open, "the read after a small move");
    expect(kinds()).toBe(KINDS.length);
    await act(async () => open?.());
    open = undefined;
    held.add(NOW + 120_000);
    act(() => root?.render(of({ fromMs: NOW - 24 * HOUR, toMs: NOW + 120_000 })));
    await until(() => open, "the read of a new range");
    expect(kinds()).toBe(0);
    expect(document.querySelector('[data-panel="timeseries"] [data-testid="chart-events"]')?.textContent).toContain("loading…");
    await act(async () => open?.());
  });

  it("reads the events again in the live mode when only an event arrives", async () => {
    const clock = fakeClock(0);
    const { query, reads } = page();
    let events = 1;
    let nowMs = NOW;
    const live: DashboardQuery = async (route, params, call) => (route === "stats" ? { sizes: { points: { rows: 1 }, events: { rows: events } } } : query(route, params, call));
    render(createElement(DashboardPage, { query: live, dashboard: DASHBOARD, now: () => nowMs, range: FIXED, clock, live: true, events: {} }));
    await until(() => marks("timeseries").length === KINDS.length && document.querySelectorAll('[data-state="loading"]').length === 0, "the marks");
    const before = reads.length;
    events = 2;
    nowMs = NOW + 5000;
    await act(async () => clock.advance(LIVE_POLL_MS));
    await until(() => reads.length > before, "the read after the event");
    expect(reads.at(-1)?.params["until"]).toBe(NOW + 5000);
  });

  it("does not refresh while the read of the events runs", async () => {
    const clock = fakeClock(0);
    let reads = 0;
    let open: (() => void) | undefined;
    const query: DashboardQuery = async (route, params) => {
      if (route === "chart-events" && ++reads === 1) await new Promise<void>((ok) => (open = ok));
      return sampleQuery(NOW)(route, params);
    };
    render(createElement(DashboardPage, { query, dashboard: { ...DASHBOARD, refreshMs: 5000 }, now: () => NOW, range: "1h", clock, events: {} }));
    await until(() => open !== undefined && document.querySelectorAll('[data-state="done"]').length === DASHBOARD.panels.length, "the panels");
    await act(async () => clock.advance(15_000));
    expect(reads).toBe(1);
    await act(async () => open?.());
    await until(() => marks("timeseries").length === KINDS.length, "the marks");
    await act(async () => clock.advance(5000));
    await until(() => reads === 2, "the refresh");
  });

  it("refreshes again after a refresh replaced a read of the events that never ends", async () => {
    const clock = fakeClock(0);
    let reads = 0;
    const query: DashboardQuery = async (route, params) => {
      if (route === "chart-events" && ++reads === 1) await new Promise<never>(() => undefined);
      return sampleQuery(NOW)(route, params);
    };
    render(createElement(DashboardPage, { query, dashboard: { ...DASHBOARD, refreshMs: 5000 }, now: () => NOW, range: "1h", clock, events: {} }));
    await until(() => reads === 1 && document.querySelectorAll('[data-state="done"]').length === DASHBOARD.panels.length, "the panels");
    await click(button("Refresh"));
    await until(() => marks("timeseries").length === KINDS.length, "the marks of the second read");
    await act(async () => clock.advance(5000));
    await until(() => reads === 3, "the auto refresh");
  });

  it("keeps the events in a snapshot, and draws them with no sink", async () => {
    const { query, reads } = page();
    const recorder = recordAnswers(query);
    mount(recorder.query, {});
    await until(() => marks("heatmap").length === KINDS.length, "the marks");
    const { dashboard } = readDashboard(DASHBOARD);
    const taken = makeSnapshot({ dashboard, range: FIXED, answers: recorder.answers(), atMs: NOW }) as Snapshot;
    const kept = readSnapshot(JSON.parse(JSON.stringify(taken))) as Snapshot;
    act(() => root?.unmount());
    const draw = (one: Snapshot): void => render(createElement(DashboardPage, { query: snapshotQuery(one), dashboard: one.dashboard, range: one.range, now: () => NOW, events: {} }));
    draw(kept);
    for (const type of TIME_TYPES) await until(() => marks(type).length === KINDS.length, `the marks of ${type} in the snapshot`);
    expect(reads).toHaveLength(1);
    // A snapshot of a dashboard with no events says so. It does not say that the range has no event.
    act(() => root?.unmount());
    const { [EVENTS_CALL]: _events, ...answers } = kept.answers;
    draw({ ...kept, answers });
    await until(() => document.querySelector('[data-testid="chart-events-problem"]')?.textContent?.includes("The snapshot has no events."), "the problem");
  });

  it("gives each SVG chart a plot at the place of its cells", async () => {
    mount(page().query);
    for (const [type, cells] of [["state-timeline", "[data-run] > rect"], ["status-history", "rect[data-cell]"], ["heatmap", "rect[data-heat]"]] as const) {
      const plot = await until(() => document.querySelector(`[data-panel="${type}"] [data-time-plot]`), `the plot of ${type}`);
      const of = (element: Element, name: string): number => Number(element.getAttribute(name));
      const all = [...document.querySelectorAll(`[data-panel="${type}"] ${cells}`)];
      expect(all.length).toBeGreaterThan(0);
      const start = Math.min(...all.map((cell) => of(cell, "x")));
      const end = Math.max(...all.map((cell) => of(cell, "x") + of(cell, "width")));
      const slack = of(plot, "width") / 20;
      // The sample has points in the full range, so its cells fill the plot from the first cell to the last one.
      expect([type, Math.abs(start - of(plot, "x")) <= slack, Math.abs(end - of(plot, "x") - of(plot, "width")) <= slack]).toEqual([type, true, true]);
    }
  });

  it("shows the events in the preview of the panel editor", async () => {
    render(createElement(DashboardPage, { query: page().query, dashboard: DASHBOARD, editing: true, now: () => NOW, range: "1h", events: {} }));
    await click(await until(() => document.querySelector('button[aria-label="Edit panel timeseries"]'), "the button Edit"));
    await until(() => document.querySelectorAll('[data-testid="panel-preview"] [data-mark]').length === KINDS.length, "the marks of the preview");
  });

  it("shows the events on a dashboard of a playlist", async () => {
    const store = { ...oneDashboard(), playlists: async () => [{ uid: "tv", name: "Wall", interval: "1m", items: [{ type: "dashboard_by_uid", value: "one" }] }] } as unknown as DashboardStore;
    render(createElement(DashboardManagerPage, { store, query: page().query, now: () => NOW, range: "1h", events: {} }));
    await click(await until(() => button("Play Wall"), "the playlist"));
    await until(() => document.querySelectorAll('[data-screen="play"] [data-panel="timeseries"] [data-mark]').length === KINDS.length, "the marks");
  });

  it("shows the events on a dashboard of the manager", async () => {
    const { query } = page();
    render(createElement(DashboardManagerPage, { store: oneDashboard(), query, open: "one", now: () => NOW, range: "1h", events: {} }));
    await until(() => marks("timeseries").length === KINDS.length, "the marks");
  });
});

describe("the telemetry of the events of a dashboard", () => {
  it("gives the draws and the one read their spans in the trace of the page, and a refused read an error", async () => {
    const manager = new AsyncLocalStorageContextManager().enable();
    context.setGlobalContextManager(manager);
    const capture = captureTelemetry();
    const unregister = capture.register();
    try {
      const failures: EventsFailure[] = [];
      const { query, reads } = page();
      const failing: DashboardQuery = async (route, params, call) => {
        const answer = await query(route, params, call);
        if (route === "chart-events" && reads.length === 2) throw new TypeError("no events");
        return answer;
      };
      render(createElement(DashboardPage, { query: failing, dashboard: DASHBOARD, now: () => NOW, range: "1h", traceparent: () => PAGE, events: { onFailure: (failure) => failures.push(failure) } }));
      await until(() => marks("heatmap").length === KINDS.length, "the marks");
      await click(button("Refresh"));
      await until(() => document.querySelector('[data-panel="heatmap"] [data-testid="chart-events-problem"]')?.textContent?.includes("no events"), "the problem");
      const all = await capture.spans();
      const draws = all.filter((span) => span.name === "draw chart events");
      expect(draws).toHaveLength(2 * TIME_TYPES.length);
      expect(new Set(draws.map((span) => span.spanContext().traceId))).toEqual(new Set([PAGE_TRACE]));
      const spans = all.filter((span) => span.name === "sink chart-events");
      for (const span of spans) expect(draws.map((draw) => draw.spanContext().spanId)).toContain(span.parentSpanContext?.spanId);
      expect(spans.map((span) => [span.spanContext().traceId, span.attributes["error.type"]])).toEqual([
        [PAGE_TRACE, undefined],
        [PAGE_TRACE, "TypeError"],
      ]);
      expect(reads.map((one) => traceIdsOf(one.call.traceparent)?.spanId)).toEqual(spans.map((span) => span.spanContext().spanId));
      // The page gets one record of the refused read, with the trace of its span.
      expect(failures).toEqual([{ kind: "events-failure", operation: "chart-events", message: "no events", traceId: PAGE_TRACE, spanId: spans[1]?.spanContext().spanId, atMs: NOW }]);
      // The panel itself does not fail.
      expect(document.querySelector('[data-state="failed"]')).toBeNull();
    } finally {
      unregister();
      await capture.shutdown();
      manager.disable();
      context.disable();
    }
  });

  it("gives the write of a note a span, and a refused write an error", async () => {
    const capture = captureTelemetry();
    const unregister = capture.register();
    try {
      const calls: (NoteTrace | undefined)[] = [];
      const failures: EventsFailure[] = [];
      const write = async (_request: NoteRequest, call?: NoteTrace): Promise<never> => {
        calls.push(call);
        throw new TypeError("the sink refused the note");
      };
      render(createElement(DashboardPage, { query: page().query, dashboard: DASHBOARD, now: () => NOW, range: "1h", traceparent: () => PAGE, events: { write, onFailure: (failure) => failures.push(failure) } }));
      await until(() => marks("timeseries").length === KINDS.length, "the marks");
      await click(document.querySelector('[data-panel="timeseries"] [data-mark="note"]'));
      await click(button("Delete"));
      await until(() => document.querySelector('[data-testid="event-card"] [role="alert"]')?.textContent?.includes("refused"), "the problem");
      const [span, ...rest] = (await capture.spans()).filter((one) => one.name === "sink delete note");
      expect(rest).toEqual([]);
      expect([span?.spanContext().traceId, span?.attributes["error.type"]]).toEqual([PAGE_TRACE, "TypeError"]);
      const spanId = span?.spanContext().spanId;
      expect(calls.map((call) => traceIdsOf(call?.traceparent ?? ""))).toEqual([{ traceId: PAGE_TRACE, spanId }]);
      expect(failures).toEqual([{ kind: "events-failure", operation: "delete note", message: "the sink refused the note", traceId: PAGE_TRACE, spanId, atMs: NOW }]);
    } finally {
      unregister();
      await capture.shutdown();
    }
  });
});

describe("the shared reads", () => {
  it("sends equal reads one time while the first one runs, and reads again after its end", async () => {
    let sent = 0;
    const read = sharedReads(async () => ++sent);
    const both = [read("chart-events", { since: 1 }), read("chart-events", { since: 1 }), read("chart-events", { since: 2 })];
    expect(await Promise.all(both)).toEqual([1, 1, 2]);
    expect(await read("chart-events", { since: 1 })).toBe(3);
  });

  it("reads again after a failure", async () => {
    let sent = 0;
    const read = sharedReads(async () => (++sent === 1 ? Promise.reject(new Error("down")) : sent));
    await expect(read("chart-events", { since: 1 })).rejects.toThrow("down");
    expect(await read("chart-events", { since: 1 })).toBe(2);
  });
});
