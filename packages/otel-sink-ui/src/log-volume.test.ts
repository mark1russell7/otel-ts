// @vitest-environment happy-dom
/**
 * The UI test of the log volume: over the sample, a reader clicks a bar, and the time range of the page becomes the
 * bucket of that bar. A drag over the same plot and a double click do not become a second bucket. happy-dom has no
 * layout and no canvas, so the test gives the sizes and a canvas that draws nothing.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { App } from "./app.tsx";
import type { ViewLink } from "./link.ts";
import type { SinkParams, SinkRoute } from "./model.ts";
import { sampleQuery } from "./sample.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
/** The page shows 60 bars over the hour, on a plot of 600 px: each bar has a minute and 10 px. */
const PLOT = { left: 100, top: 0, width: 600, height: 150 };

beforeAll(() => {
  // Each member of this object is a function that gives the object again.
  const context: unknown = new Proxy(() => context, { get: (_, key) => (key === Symbol.toPrimitive ? () => 0 : context), set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  // The legend of the chart takes no width of its own, so the plot has the full width.
  vi.stubGlobal("ResizeObserver", class {
    readonly changed: (entries: unknown[]) => void;
    constructor(changed: (entries: unknown[]) => void) {
      this.changed = changed;
    }
    readonly observe = (): void => queueMicrotask(() => this.changed([{ contentRect: { width: 1000, height: 150 } }]));
    readonly unobserve = (): void => {};
    readonly disconnect = (): void => {};
  });
  // The icons of @grafana/ui load by fetch, and the test has no server.
  vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
  vi.stubGlobal("Path2D", class {
    readonly moveTo = (): void => {};
    readonly lineTo = (): void => {};
    readonly arc = (): void => {};
    readonly rect = (): void => {};
    readonly closePath = (): void => {};
  });
});
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

/** This function waits until `find` gives an element, and lets React apply each answer of the sample. */
const until = async <T>(find: () => T | null | undefined): Promise<T> => {
  for (let i = 0; i < 100; i++) {
    const found = find();
    if (found !== null && found !== undefined) return found;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error("the element did not come");
};

const plot = async (): Promise<HTMLElement> => {
  const over = await until(() => document.querySelector<HTMLElement>('[data-testid="log-volume"] .u-over'));
  vi.spyOn(over, "getBoundingClientRect").mockReturnValue(PLOT as DOMRect);
  return over;
};

/**
 * This function moves the pointer to `downX`, presses it, moves it to `upX` and releases it, as a browser does. It
 * ends with the click that a browser then gives. uPlot reads the moves and stops the click that ends a drag. A browser
 * gives the second click of a double click the `detail` 2.
 */
const press = async (element: Element, downX: number, upX = downX, detail = 1): Promise<void> => {
  // uPlot skips a move with no movement while the button is down, so each move says how far it went.
  const send = (type: string, clientX: number): boolean => element.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, clientY: 50, movementX: clientX - downX, detail }));
  await act(async () => {
    send("mousemove", downX);
    send("mousedown", downX);
    if (upX !== downX) send("mousemove", upX);
    send("mouseup", upX);
    send("click", upX);
  });
};

const button = (text: string): HTMLButtonElement | undefined => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
const radio = (label: string): HTMLInputElement | undefined =>
  [...document.querySelectorAll("label")].find((l) => l.textContent?.trim() === label)?.control as HTMLInputElement | undefined;
const pageRange = (): string | null | undefined => document.querySelector("[data-otel-sink-ui]")?.getAttribute("data-range");

describe("a click on a bar of the log volume", () => {
  it("sets the time range to the bucket of the bar, and a preset leaves it", async () => {
    const sample = sampleQuery(NOW);
    const logs: SinkParams[] = [];
    const links: ViewLink[] = [];
    const query = (route: SinkRoute, params: SinkParams): Promise<unknown> => {
      if (route === "logs/page") logs.push(params);
      return sample(route, params);
    };
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => root?.render(createElement(App, { query, now: () => NOW, onLink: (link: ViewLink) => void links.push(link) })));

    const over = await plot();
    expect(pageRange()).toBe("1h");

    // A click out of the plot (on the legend) is not a click on a bar, and neither is the second click of a double click.
    await press(document.querySelector('[data-testid="log-volume"]')!, PLOT.left + 595);
    await press(over, PLOT.left + 595, PLOT.left + 595, 2);
    expect(pageRange()).toBe("1h");

    // A drag zooms to the dragged times. The click at its end does not take the bar under the pointer.
    await press(over, PLOT.left + 300, PLOT.left + 595);
    expect(pageRange()).toBe("absolute");
    await act(() => new Promise((ok) => setTimeout(ok, 50)));
    expect(logs.at(-1)?.["since"]).not.toBe(NOW - 60_000);
    await act(async () => radio("1h")?.click());
    expect(pageRange()).toBe("1h");

    // The last bar holds the newest minute of the sample.
    await press(await plot(), PLOT.left + 595);
    expect(pageRange()).toBe("absolute");
    await until(() => (logs.at(-1)?.["since"] === NOW - 60_000 ? logs.at(-1) : undefined));
    expect(logs.at(-1)).toMatchObject({ since: NOW - 60_000, until: NOW });
    expect(links.at(-1)).toMatchObject({ from: NOW - 60_000, to: NOW });
    expect(links.at(-1)?.range).toBeUndefined();
    // The live tail reads the newest records, so it has no place in a fixed range.
    expect(button("Live")?.disabled).toBe(true);

    await act(async () => radio("6h")?.click());
    expect(pageRange()).toBe("6h");
    expect(button("Live")?.disabled).toBe(false);
  });
});
