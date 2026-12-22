// @vitest-environment happy-dom
/**
 * The UI test of the split view at 1280 and 390 wide: two panes, each with its own tab and query, one time range, and
 * one pane on a phone. A page with one view shows one pane at each width.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App, type AppProps, type ViewPick } from "./app.tsx";
import type { ViewLink } from "./link.ts";
import { metricQuery } from "./metrics.ts";
import type { SinkParams, SinkQuery, SinkRoute } from "./model.ts";
import { sampleQuery } from "./sample.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// happy-dom has no canvas. Grafana measures text on a canvas, so the test gives it a context that measures each character as 7 px.
HTMLCanvasElement.prototype.getContext = function getContext() {
  return new Proxy({ measureText: (value: string) => ({ width: value.length * 7 }) }, { get: (target, key) => (key in target ? target[key as "measureText"] : () => undefined) });
} as unknown as HTMLCanvasElement["getContext"];

// @grafana/ui loads each icon from a server. No server runs here, so each request gets an empty icon.
vi.stubGlobal("fetch", async () => new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', { headers: { "content-type": "image/svg+xml" } }));

// happy-dom has no layout. The test gives a width to the box of the panes only, so the views draw no chart.
let screen = 1280;
Object.defineProperty(HTMLElement.prototype, "clientWidth", {
  configurable: true,
  get(this: HTMLElement) {
    return this.querySelector(":scope > section[data-pane]") === null ? 0 : screen;
  },
});

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
const HOUR = 3_600_000;
const LOGQL = '{service="checkout"}';
const PROMQL = metricQuery("nodejs.eventloop.delay.max");

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

interface Call {
  readonly route: SinkRoute;
  readonly params: SinkParams;
}

/** This function mounts the page on a screen of `width` px, and gives the queries that it makes and the links that it gives. */
const mount = (width: number, props: Omit<AppProps, "query">): { readonly calls: Call[]; readonly link: () => ViewLink | undefined } => {
  screen = width;
  const calls: Call[] = [];
  const links: ViewLink[] = [];
  const sample = sampleQuery(NOW);
  const query: SinkQuery = (route, params) => {
    calls.push({ route, params });
    return sample(route, params);
  };
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(createElement(App, { query, now: () => NOW, range: "1h", onLink: (link) => links.push(link), ...props })));
  return { calls, link: () => links.at(-1) };
};

const until = async <T>(find: () => T | null | undefined | false): Promise<T> => {
  for (let i = 0; i < 300; i++) {
    const found = find();
    if (found !== null && found !== undefined && found !== false) return found;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error("the element did not come");
};

const all = (selector: string, within: ParentNode = document): HTMLElement[] => [...within.querySelectorAll<HTMLElement>(selector)];
const panes = (): string[] => all("section[data-pane]").map((pane) => pane.dataset["pane"] ?? "");
const paneView = (name: "left" | "right", view: string): HTMLElement | null => document.querySelector(`section[data-pane="${name}"] [data-view="${view}"]`);
const button = (text: string): HTMLElement | undefined => all("button").find((b) => b.getAttribute("aria-label") === text || b.textContent === text);
const press = async (element: HTMLElement | undefined): Promise<void> => {
  if (element === undefined) throw new Error("no element to press");
  await act(async () => element.click());
};
const tabOf = (name: "left" | "right", label: string): HTMLElement | undefined => all(`section[data-pane="${name}"] [role="tab"]`).find((t) => t.textContent === label);
/** The queries of one route, as the pairs of their ends of the range */
const ranges = (calls: readonly Call[], route: SinkRoute): unknown[] => calls.filter((c) => c.route === route).map((c) => [c.params["since"], c.params["until"]]);

const SPLIT_LINK: Omit<AppProps, "query"> = { tab: "logs", logql: LOGQL, split: { tab: "metrics", promql: PROMQL, service: "payments" } };

describe("the split view at 1280 wide", () => {
  it("shows two panes, each with its own tab and query, and one time range for both", async () => {
    const { calls, link } = mount(1280, SPLIT_LINK);
    await until(() => paneView("left", "logs") !== null && paneView("right", "metrics") !== null);
    expect(panes()).toEqual(["left", "right"]);
    await until(() => calls.some((c) => c.route === "logql") && calls.some((c) => c.route === "promql"));
    expect(calls.find((c) => c.route === "logql")?.params["query"]).toBe(LOGQL);
    expect(calls.find((c) => c.route === "promql")?.params["query"]).toBe(PROMQL);
    expect(all('[aria-label="Time range"]')).toHaveLength(1);
    expect(link()).toMatchObject({ tab: "logs", logql: LOGQL, range: "1h", split: { tab: "metrics", promql: PROMQL, service: "payments" } });

    // One choice of the range changes the queries of the two panes.
    const before = calls.length;
    const sixHours = all('[aria-label="Time range"] label').find((l) => l.textContent === "6h");
    await press(document.getElementById(sixHours?.getAttribute("for") ?? "") ?? undefined);
    const after = (): Call[] => calls.slice(before);
    await until(() => after().some((c) => c.route === "logql") && after().some((c) => c.route === "promql"));
    expect(ranges(after(), "logql")).toEqual([[NOW - 6 * HOUR, NOW]]);
    expect(ranges(after(), "promql")).toEqual([[NOW - 6 * HOUR, NOW]]);
  });

  it("splits into a copy of the pane, changes each pane alone, and closes one pane", async () => {
    const { link } = mount(1280, { tab: "logs", logql: LOGQL, service: "checkout" });
    await until(() => button("Split"));
    const logs = await until(() => paneView("left", "logs"));
    await press(button("Split"));
    await until(() => paneView("right", "logs"));
    expect(button("Split")).toBeUndefined();
    expect(link()?.split).toMatchObject({ tab: "logs", logql: LOGQL, service: "checkout" });
    // The left pane stays: a split does not load it again.
    expect(paneView("left", "logs")).toBe(logs);

    await press(tabOf("right", "Metrics"));
    const metrics = await until(() => paneView("right", "metrics"));
    expect(paneView("left", "logs")).toBe(logs);
    expect(link()).toMatchObject({ tab: "logs", split: { tab: "metrics" } });

    await press(button("Close the left pane"));
    await until(() => panes().length === 1);
    // The right pane becomes the only pane, with its view as it was.
    expect(paneView("left", "metrics")).toBe(metrics);
    expect(link()?.tab).toBe("metrics");
    expect(link()?.split).toBeUndefined();
    expect(button("Split")).toBeDefined();
  });
});

describe("the single view with a split link at 1280 wide", () => {
  it("shows one pane with no tab bar and no button to split, and gives a picked range", async () => {
    const picks: ViewPick[] = [];
    const { calls, link } = mount(1280, { ...SPLIT_LINK, only: true, title: "The logs", onPick: (pick) => picks.push(pick) });
    await until(() => calls.some((c) => c.route === "logql"));
    await act(() => new Promise((ok) => setTimeout(ok, 50)));
    expect(panes()).toEqual(["left"]);
    expect(paneView("left", "logs")).not.toBeNull();
    expect(all('[role="tab"]')).toEqual([]);
    for (const name of ["Split", "Light theme", "Close the left pane"]) expect(button(name), name).toBeUndefined();
    expect(document.querySelector("h1")?.textContent).toBe("The logs");
    expect(calls.filter((c) => c.route === "promql")).toEqual([]);
    // The link keeps the right pane, as on a phone.
    expect(link()?.split).toMatchObject({ tab: "metrics", promql: PROMQL });
    expect(picks).toEqual([]);
    const sixHours = all('[aria-label="Time range"] label').find((l) => l.textContent === "6h");
    await press(document.getElementById(sixHours?.getAttribute("for") ?? "") ?? undefined);
    expect(picks).toEqual([{ traceId: null, spanId: null, from: NOW - 6 * HOUR, to: NOW }]);
  });
});

/** The buttons of a log record that has a trace: its details, its trace, its span and the metrics of its service */
const openRecord = async (props: Omit<AppProps, "query">): Promise<{ readonly picks: ViewPick[]; readonly link: () => ViewLink | undefined }> => {
  const picks: ViewPick[] = [];
  const { link } = mount(1280, { ...props, onPick: (pick) => picks.push(pick) });
  const line = await until(() => all('button[title^="Trace "]').map((b) => b.closest("li"))[0]);
  await press(all('button[title="Show the details of the record"]', line)[0]);
  return { picks, link };
};
const titled = (start: string): HTMLElement | undefined => all(`button[title^="${start}"]`)[0];

describe("a pick from a link between the signals", () => {
  it("gives the trace, the span and the range of a record in the single view, and the view stays", async () => {
    const { picks, link } = await openRecord({ tab: "logs", only: true });
    const title = titled("Open span ")?.title ?? "";
    const [, spanId, traceId] = /^Open span (\w+) of trace (\w+)$/.exec(title) ?? [];
    await press(titled("Open span "));
    expect(picks).toEqual([{ traceId, spanId, from: null, to: null }]);
    expect(paneView("left", "logs")).not.toBeNull();
    await press(titled("The metrics of "));
    expect(picks).toHaveLength(2);
    expect(picks[1]).toMatchObject({ traceId: null, spanId: null, from: expect.any(Number), to: expect.any(Number) });
    expect(paneView("left", "logs")).not.toBeNull();
    // A link to another view gives only its pick: the range of this view stays.
    expect(link()).toMatchObject({ tab: "logs", range: "1h" });
  });

  it("gives the same range on the full page, and opens the view of the link", async () => {
    const { picks, link } = await openRecord({ tab: "logs" });
    await press(titled("The metrics of "));
    await until(() => paneView("left", "metrics"));
    expect(picks).toHaveLength(1);
    expect(link()).toMatchObject({ tab: "metrics", from: picks[0]?.from, to: picks[0]?.to });
  });
});

describe("the split view at 390 wide", () => {
  it("shows one pane with no button to split, and keeps the right pane in the link", async () => {
    const { calls, link } = mount(390, SPLIT_LINK);
    await until(() => calls.some((c) => c.route === "logql"));
    await act(() => new Promise((ok) => setTimeout(ok, 50)));
    expect(panes()).toEqual(["left"]);
    expect(button("Split")).toBeUndefined();
    expect(button("Close the left pane")).toBeUndefined();
    expect(calls.filter((c) => c.route === "promql")).toEqual([]);
    expect(link()?.split).toMatchObject({ tab: "metrics", promql: PROMQL });
  });
});
