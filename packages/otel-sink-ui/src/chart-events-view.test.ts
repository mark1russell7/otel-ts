// @vitest-environment happy-dom
/**
 * The UI test of the events on a chart: the bar of the kinds, the marks and regions on the plot, the card of an event,
 * the filter of the kinds for one chart, and the add, the change and the delete of a note.
 */
import { createTheme } from "@grafana/data";
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ChartEventsContext, EventsOnChart, type ChartEventSettings } from "./chart-events-view.tsx";
import type { NoteRequest } from "./chart-events.ts";
import type { SinkParams, SinkRoute } from "./model.ts";
import { sampleChartEvents } from "./sample.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// Grafana loads its icons with fetch. The test has no server, so each icon is an empty SVG.
globalThis.fetch = (async () => new Response("<svg></svg>", { headers: { "content-type": "image/svg+xml" } })) as typeof fetch;
HTMLCanvasElement.prototype.getContext = function getContext() {
  return new Proxy({ measureText: (value: string) => ({ width: value.length * 7 }) }, { get: (target, key) => (key in target ? target[key as "measureText"] : () => undefined) });
} as unknown as HTMLCanvasElement["getContext"];

const NOW = Date.UTC(2026, 11, 21, 12);
const MINUTE = 60_000;
const RANGE = { fromMs: NOW - 60 * MINUTE, toMs: NOW };
/** The plot of the fake chart: 600 px wide, so each pixel is 6 s of the range */
const PLOT = { left: 40, top: 10, width: 600, height: 200, right: 640, bottom: 210, x: 40, y: 10, toJSON: () => ({}) };

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const until = async <T>(find: () => T | null | undefined | false): Promise<T> => {
  for (let i = 0; i < 200; i++) {
    const found = find();
    if (found !== null && found !== undefined && found !== false) return found;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error(`the element did not come. The page is: ${document.body.textContent?.slice(0, 600)}`);
};
const all = (selector: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(selector)];
const button = (label: string): HTMLButtonElement | undefined => all("button").find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
const kinds = (selector: string, attribute: string): string[] => all(selector).map((e) => e.getAttribute(attribute) ?? "");

/** A chart with the plot `.u-over` of uPlot at the box `PLOT` */
const FakeChart = ({ box = () => PLOT as DOMRect }: { readonly box?: () => DOMRect }): ReactNode =>
  createElement("div", {
    className: "u-over",
    ref: (element: HTMLDivElement | null) => {
      if (element !== null) element.getBoundingClientRect = box;
    },
  });

/**
 * A chart of Grafana with a legend: its plot comes some frames after the chart, when the legend has its size. Only the
 * chart renders then, and not the layer of the events. The test calls `plotReady` at that time.
 */
let plotReady: (() => void) | undefined;
const LateChart = (): ReactNode => {
  const [drawn, setDrawn] = useState(false);
  plotReady = () => setDrawn(true);
  return createElement("div", {}, drawn ? createElement(FakeChart) : null);
};

/** This function types a value into an input of React: the native setter, then an input event. */
const type = async (input: HTMLInputElement, value: string): Promise<void> => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const mount = (settings: ChartEventSettings, onPlotClick?: () => void, box?: () => DOMRect): void => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const chart = createElement(EventsOnChart, { range: RANGE, theme: createTheme(), children: createElement(FakeChart, box === undefined ? {} : { box }) });
  act(() => root?.render(createElement(ChartEventsContext.Provider, { value: settings }, createElement("div", { onClick: (event: MouseEvent) => ((event.target as Element).classList.contains("u-over") ? onPlotClick?.() : undefined) }, chart))));
};

describe("the events on a chart", () => {
  it("draws the marks on a plot that comes after the events", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const settings: ChartEventSettings = { query: async (_route, params) => sampleChartEvents(NOW, params), service: "", reload: 0 };
    const chart = createElement(EventsOnChart, { range: RANGE, theme: createTheme(), children: createElement(LateChart) });
    act(() => root?.render(createElement(ChartEventsContext.Provider, { value: settings }, chart)));
    await until(() => all("button[data-kind]").length === 5);
    expect(all("[data-mark]")).toEqual([]);
    act(() => plotReady?.());
    await until(() => all("[data-mark]").length === 5);
  });

  it.each([
    ["moves by a part of a pixel at each measurement", (n: number) => ({ ...PLOT, left: PLOT.left + (n % 2) / 10 })],
    ["has a side with no number", () => ({ ...PLOT, height: Number.NaN })],
  ])("draws the marks one time on a plot that %s", async (_, box) => {
    let n = 0;
    mount({ query: async (_route, params) => sampleChartEvents(NOW, params), service: "", reload: 0 }, undefined, () => box(n++) as DOMRect);
    await until(() => all("[data-mark]").length === 5);
    expect(document.querySelector<HTMLElement>('[data-testid="chart-marks"]')?.style.width).toBe("600px");
  });

  it("shows the kinds, the marks, the regions and the card of an event, and hides a kind on this chart", async () => {
    const asked: SinkParams[] = [];
    mount({
      query: async (route: SinkRoute, params: SinkParams) => {
        expect(route).toBe("chart-events");
        asked.push(params);
        return sampleChartEvents(NOW, params);
      },
      service: "",
      reload: 0,
    });
    await until(() => all("[data-mark]").length === 5);
    expect(asked[0]).toEqual({ since: RANGE.fromMs, until: RANGE.toMs, limit: 500 });
    expect(kinds('[role="group"] button[data-kind]', "data-kind")).toEqual(["alert.fired", "note", "restart.service", "ci.run", "deploy.site"]);
    expect(kinds("[data-region]", "data-region")).toEqual(["ci.run", "deploy.site"]);
    // The marks are in the box of the plot: 9 minutes ago is at 600 - 90 px.
    const marks = document.querySelector<HTMLElement>('[data-testid="chart-marks"]');
    expect([marks?.style.left, marks?.style.width]).toEqual(["40px", "600px"]);
    const alert = document.querySelector<HTMLElement>('[data-mark="alert.fired"]');
    expect(alert?.style.left).toBe(`${String(600 - 90 - 5)}px`);
    expect(alert?.getAttribute("aria-label")).toMatch(/^alert\.fired, .*: checkout error rate over 5%$/);
    // The card of the deploy has its text, its region and its link.
    await act(async () => document.querySelector<HTMLElement>('[data-mark="deploy.site"]')?.click());
    const card = await until(() => document.querySelector<HTMLElement>('[data-testid="event-card"]'));
    expect(card.textContent).toContain("checkout 2.4.0 deployed");
    expect(card.textContent).toContain("tags: prod");
    expect(card.querySelector("a")?.getAttribute("href")).toBe("https://example.com/deploys/2.4.0");
    expect(card.querySelector("a")?.getAttribute("rel")).toBe("noopener noreferrer");
    // With no write function, a note has no Edit and no Delete, and the bar has no "Add note".
    expect(button("Edit")).toBeUndefined();
    expect(button("Add note")).toBeUndefined();
    // A click on a kind hides its events on this chart, and closes the card of that kind.
    await act(async () => document.querySelector<HTMLElement>('[role="group"] button[data-kind="deploy.site"]')?.click());
    expect(kinds("[data-mark]", "data-mark")).not.toContain("deploy.site");
    expect(document.querySelector('[data-testid="event-card"]')).toBeNull();
    expect(document.querySelector('[data-kind="deploy.site"]')?.getAttribute("aria-pressed")).toBe("false");
    await act(async () => document.querySelector<HTMLElement>('[role="group"] button[data-kind="deploy.site"]')?.click());
    expect(kinds("[data-mark]", "data-mark")).toContain("deploy.site");
  });

  it("adds a note with Ctrl+click on the chart, and changes and deletes it from its card", async () => {
    const sent: NoteRequest[] = [];
    let loads = 0;
    let chartClicks = 0;
    mount(
      {
        query: async (_route: SinkRoute, params: SinkParams) => {
          loads += 1;
          return sampleChartEvents(NOW, params);
        },
        service: "",
        reload: 0,
        write: async (request) => {
          sent.push(request);
          return {};
        },
      },
      () => (chartClicks += 1),
    );
    await until(() => all("[data-mark]").length === 5);
    // Ctrl+click at 300 px of the plot: the middle of the range. It does not reach the click of the chart, which sets the range of a bar.
    const plot = document.querySelector<HTMLElement>(".u-over");
    await act(async () => plot?.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true, clientX: PLOT.left + 300 })));
    const form = await until(() => document.querySelector<HTMLFormElement>('form[aria-label="New note"]'));
    expect(chartClicks).toBe(0);
    await type(form.querySelector<HTMLInputElement>('input[aria-label="Text"]')!, "Cache flushed");
    await type(form.querySelector<HTMLInputElement>('input[aria-label="Tags"]')!, "ops, cache");
    await act(async () => button("Add")?.click());
    await until(() => sent.length === 1);
    expect(sent[0]).toEqual({ method: "POST", path: "/api/annotations", body: { time: NOW - 30 * MINUTE, timeEnd: null, text: "Cache flushed", tags: ["ops", "cache"] } });
    // After the write, the chart reads its events again.
    await until(() => loads === 2 && document.querySelector('[data-testid="note-form"]') === null);
    // A plain click reaches the chart.
    await act(async () => plot?.click());
    expect(chartClicks).toBe(1);
    // The note of the sample has the id 1: Edit gives a full change, Delete a delete.
    await act(async () => document.querySelector<HTMLElement>('[data-mark="note"]')?.click());
    await act(async () => button("Edit")?.click());
    const edit = await until(() => document.querySelector<HTMLFormElement>('form[aria-label="Change the note"]'));
    expect(edit.querySelector<HTMLInputElement>('input[aria-label="Text"]')?.value).toBe("Load test starts");
    expect(edit.querySelector<HTMLInputElement>('input[aria-label="Tags"]')?.value).toBe("test");
    await type(edit.querySelector<HTMLInputElement>('input[aria-label="Text"]')!, "Load test ends");
    await act(async () => button("Save")?.click());
    await until(() => sent.length === 2);
    expect(sent[1]).toEqual({ method: "PUT", path: "/api/annotations/1", body: { time: NOW - 22 * MINUTE, timeEnd: null, text: "Load test ends", tags: ["test"] } });
    await until(() => document.querySelector('[data-testid="note-form"]') === null);
    await act(async () => document.querySelector<HTMLElement>('[data-mark="note"]')?.click());
    await act(async () => button("Delete")?.click());
    await until(() => sent.length === 3);
    expect(sent[2]).toEqual({ method: "DELETE", path: "/api/annotations/1" });
  });

  it("shows the problem of a refused note, and keeps the form", async () => {
    mount({
      query: async (_route: SinkRoute, params: SinkParams) => sampleChartEvents(NOW, params),
      service: "",
      reload: 0,
      write: async () => {
        throw new Error("the sink has 100000 notes: delete a note first");
      },
    });
    await act(async () => (await until(() => button("Add note")))?.click());
    const form = await until(() => document.querySelector<HTMLFormElement>('form[aria-label="New note"]'));
    await act(async () => button("Add")?.click());
    expect(form.querySelector('[role="alert"]')?.textContent).toBe("Type the text of the note.");
    await type(form.querySelector<HTMLInputElement>('input[aria-label="Text"]')!, "x");
    await act(async () => button("Add")?.click());
    await until(() => form.querySelector('[role="alert"]')?.textContent?.includes("100000 notes"));
    expect(document.querySelector('[data-testid="note-form"]')).not.toBeNull();
  });

  it("shows no events, and the chart, when the sink does not answer the route", async () => {
    mount({ query: async () => Promise.reject(new Error("404 Not Found")), service: "", reload: 0 });
    const problem = await until(() => document.querySelector('[data-testid="chart-events-problem"]'));
    expect(problem.textContent).toContain("404");
    expect(document.querySelector(".u-over")).not.toBeNull();
  });
});
