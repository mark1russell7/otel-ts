// @vitest-environment happy-dom
/**
 * The UI test of the time range: the page draws the log volume with uPlot, a reader drags over the chart, and the
 * views read the dragged range. Then the reader zooms out, moves the range back and forward, types an absolute range
 * and picks a preset again. Each step checks the range of the next query and the link of the page.
 *
 * happy-dom has no layout and no canvas. The test gives the views a width, a canvas context and paths that draw
 * nothing, and a box for the plot area of uPlot. The code of uPlot and of the zoom plugin of Grafana runs as in a browser.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { App } from "./app.tsx";
import type { ViewLink } from "./link.ts";
import type { SinkParams, SinkRoute } from "./model.ts";
import { sampleQuery } from "./sample.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
const HOUR = 3_600_000;
const WIDTH = 1000;
/** The place of the plot area of uPlot on the page. Its width and height are the ones that uPlot sets on it. */
const PLOT = { left: 100, top: 40 };

/** This function gives the width in pixels that uPlot gives its plot area */
const plotWidth = (over: Element): number => Number.parseFloat((over as HTMLElement).style.width);

let root: Root | undefined;
const restore: (() => void)[] = [];

beforeAll(() => {
  // Each observed element is WIDTH pixels wide, so the views draw their charts.
  class FixedObserver {
    private readonly callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }
    observe(target: Element): void {
      this.callback([{ target, contentRect: { width: WIDTH, height: 400 } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    unobserve(): void {}
    disconnect(): void {}
  }
  const observer = globalThis.ResizeObserver;
  globalThis.ResizeObserver = FixedObserver as unknown as typeof ResizeObserver;
  restore.push(() => (globalThis.ResizeObserver = observer));
  // A canvas context that draws nothing. Each text is 6 pixels for each sign.
  const context = new Proxy({} as Record<string | symbol, unknown>, {
    get: (target, key) => {
      if (key === "measureText") return (text: string) => ({ width: text.length * 6, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 });
      if (key in target) return target[key];
      return () => undefined;
    },
    set: (target, key, value) => {
      target[key] = value;
      return true;
    },
  });
  // The paths of the line charts: a path that keeps nothing.
  const g = globalThis as { Path2D?: unknown };
  const path2d = g.Path2D;
  g.Path2D ??= new Proxy(class {}, { construct: () => new Proxy({}, { get: () => () => undefined }) });
  restore.push(() => (g.Path2D = path2d));
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = (() => context) as unknown as typeof getContext;
  restore.push(() => (HTMLCanvasElement.prototype.getContext = getContext));
  // The plot area of uPlot has its box. The other elements have the empty box of happy-dom.
  const rect = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    if (this.classList.contains("u-over")) {
      const width = plotWidth(this);
      const height = Number.parseFloat((this as HTMLElement).style.height) || 100;
      const box = { left: PLOT.left, top: PLOT.top, width, height, x: PLOT.left, y: PLOT.top, right: PLOT.left + width, bottom: PLOT.top + height };
      return { ...box, toJSON: () => box } as DOMRect;
    }
    return rect.call(this);
  };
  restore.push(() => (Element.prototype.getBoundingClientRect = rect));
  // The icons of the buttons load their SVG files with fetch. The test has no server, so each icon is empty.
  const fetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>", { headers: { "content-type": "image/svg+xml" } })) as typeof fetch;
  restore.push(() => (globalThis.fetch = fetch));
});

afterAll(() => {
  for (const undo of restore.reverse()) undo();
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

/** This function waits until `find` gives an element, and lets React apply each answer of the sample. */
const until = async <T>(find: () => T | null | undefined, what = "the element"): Promise<T> => {
  for (let i = 0; i < 100; i++) {
    const found = find();
    if (found !== null && found !== undefined && found !== false) return found;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error(`${what} did not come`);
};

const click = async (element: Element): Promise<void> => {
  await act(async () => (element as HTMLElement).click());
};

// uPlot ignores a move with no movement while a button is down, so each move has a movement of one pixel.
const mouse = (type: string, x: number, target: EventTarget): void => {
  const init = { bubbles: true, cancelable: true, button: 0, buttons: type === "mouseup" ? 0 : 1, clientX: x, clientY: PLOT.top + 50, movementX: 1, movementY: 1 };
  target.dispatchEvent(new MouseEvent(type, init));
};

/** This function drags over the plot area from the part `f0` to the part `f1` of its width, from its left side. */
const drag = async (over: Element, f0: number, f1: number): Promise<void> => {
  const width = plotWidth(over);
  const [x0, x1] = [f0 * width, f1 * width];
  await act(async () => {
    mouse("mouseenter", PLOT.left + x0, over);
    mouse("mousemove", PLOT.left + x0, over);
    mouse("mousedown", PLOT.left + x0, over);
    mouse("mousemove", PLOT.left + (x0 + x1) / 2, over);
    mouse("mousemove", PLOT.left + x1, over);
    mouse("mouseup", PLOT.left + x1, document);
  });
};

const setInput = async (input: HTMLInputElement, value: string): Promise<void> => {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("the time range of the page", () => {
  // This scenario has many steps, each a real render and a wait. A shared CI runner takes more than the default 5 s.
  it("takes the range of a drag on the log volume, and zooms out, shifts, takes a typed range and a preset", async () => {
    const logCalls: SinkParams[] = [];
    const links: ViewLink[] = [];
    const sample = sampleQuery(NOW);
    const query = (route: SinkRoute, params: SinkParams): Promise<unknown> => {
      if (route === "logs/page") logCalls.push(params);
      return sample(route, params);
    };
    const lastLogs = (): SinkParams | undefined => logCalls.at(-1);
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => root?.render(createElement(App, { query, now: () => NOW, tab: "logs", onLink: (link: ViewLink) => void links.push(link) })));

    // The first range is the preset of the last hour.
    await until(() => lastLogs(), "the first query");
    expect(lastLogs()).toMatchObject({ since: NOW - HOUR, until: NOW });

    // A drag from 1/4 to 3/4 of the plot area of the last hour gives the half hour in the middle.
    const over = await until(() => document.querySelector(".u-over"), "the log volume chart");
    expect(plotWidth(over)).toBeGreaterThan(100);
    await drag(over, 0.25, 0.75);
    const dragged = { since: NOW - 45 * 60_000, until: NOW - 15 * 60_000 };
    await until(() => lastLogs()?.["since"] === dragged.since, "the query of the dragged range");
    expect(lastLogs()).toMatchObject(dragged);
    expect(document.querySelector("[data-otel-sink-ui]")?.getAttribute("data-range")).toBe("absolute");
    expect(links.at(-1)).toMatchObject({ from: dragged.since, to: dragged.until });
    expect(links.at(-1)?.range).toBeUndefined();

    // A drag of a few pixels is not a zoom: the range does not change.
    const calls = logCalls.length;
    await drag(await until(() => document.querySelector(".u-over")), 0.5, 0.5 + 2 / plotWidth(over));
    await act(() => new Promise((ok) => setTimeout(ok, 30)));
    expect(logCalls.length).toBe(calls);

    // Zoom out: the same center, two times the width.
    await click(document.querySelector('button[aria-label="Zoom out"]')!);
    await until(() => lastLogs()?.["since"] === NOW - HOUR, "the query of the zoom out");
    expect(lastLogs()).toMatchObject({ since: NOW - HOUR, until: NOW });

    // Back by half the range, then forward again.
    await click(document.querySelector('button[aria-label="Earlier range"]')!);
    await until(() => lastLogs()?.["since"] === NOW - 1.5 * HOUR, "the query of the shift back");
    expect(lastLogs()).toMatchObject({ since: NOW - 1.5 * HOUR, until: NOW - 0.5 * HOUR });
    await click(document.querySelector('button[aria-label="Later range"]')!);
    await until(() => lastLogs()?.["since"] === NOW - HOUR, "the query of the shift forward");

    // A typed absolute range. A bad end shows its problem and changes nothing.
    await click([...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-expanded") !== null && /to/.test(b.textContent ?? ""))!);
    const from = await until(() => document.querySelector<HTMLInputElement>('input[aria-label="From"]'), "the form of an absolute range");
    const to = document.querySelector<HTMLInputElement>('input[aria-label="To"]')!;
    await setInput(from, "2026-12-05T13:00:00Z");
    await setInput(to, "not a time");
    await act(async () => from.form?.requestSubmit());
    expect(document.querySelector('form[aria-label="Absolute time range"] [role="status"]')?.textContent).toBe("Type the end as YYYY-MM-DD HH:mm:ss");
    await setInput(to, "2026-12-05T13:20:00Z");
    await act(async () => from.form?.requestSubmit());
    await until(() => lastLogs()?.["since"] === NOW - 2 * HOUR, "the query of the typed range");
    expect(lastLogs()).toMatchObject({ since: NOW - 2 * HOUR, until: NOW - 100 * 60_000 });
    expect(document.querySelector('form[aria-label="Absolute time range"]')).toBeNull();

    // A preset takes the place of the absolute range.
    await click([...document.querySelectorAll("label")].find((l) => l.textContent === "6h")!);
    await until(() => lastLogs()?.["since"] === NOW - 6 * HOUR, "the query of the preset");
    expect(document.querySelector("[data-otel-sink-ui]")?.getAttribute("data-range")).toBe("6h");
    expect(links.at(-1)).toMatchObject({ range: "6h" });
    expect(links.at(-1)?.from).toBeUndefined();
  }, 20_000);

  it("takes the range of a drag on the series chart of the metrics view", async () => {
    const promqlCalls: SinkParams[] = [];
    const sample = sampleQuery(NOW);
    const query = (route: SinkRoute, params: SinkParams): Promise<unknown> => {
      if (route === "promql") promqlCalls.push(params);
      return sample(route, params);
    };
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => root?.render(createElement(App, { query, now: () => NOW, range: "6h", promql: "v8js_memory_heap_used" })));
    await until(() => promqlCalls.at(-1), "the first PromQL query");
    expect(promqlCalls.at(-1)).toMatchObject({ since: NOW - 6 * HOUR, until: NOW });

    // A drag from the middle to the end of the last six hours gives the last three hours.
    const over = await until(() => document.querySelector('[data-testid="promql-series"] .u-over'), "the series chart");
    await drag(over, 0.5, 1);
    await until(() => promqlCalls.at(-1)?.["since"] === NOW - 3 * HOUR, "the PromQL query of the dragged range");
    expect(promqlCalls.at(-1)).toMatchObject({ since: NOW - 3 * HOUR, until: NOW });
  }, 20_000);
});
