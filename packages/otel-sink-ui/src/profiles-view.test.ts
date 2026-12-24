// @vitest-environment happy-dom
/**
 * The UI test of the profiles view: a click on a function of the flame graph lists the spans of its time window, shows
 * the precision of the list, and a click on a span opens its trace.
 */
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { SinkParams, SinkQuery, SinkRoute } from "./model.ts";
import type { ViewLink } from "./link.ts";
import { mount, type MountOptions } from "./mount.tsx";
import { sampleQuery } from "./sample.ts";

const NOW = Date.UTC(2026, 11, 7, 12);

let calls: { readonly route: SinkRoute; readonly params: SinkParams }[] = [];
let unmount = (): void => {};

beforeAll(() => {
  // happy-dom has no canvas and loads no icons: the views measure text and fetch the SVG of each icon.
  globalThis.fetch = (async () => new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', { headers: { "content-type": "image/svg+xml" } })) as typeof fetch;
  (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => ({ font: "", measureText: (text: string) => ({ width: text.length * 7 }) });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  act(() => unmount());
  document.body.replaceChildren();
  calls = [];
});

const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
};

/**
 * This function opens the profiles view of the service `gateway` over the demo. `spans` replaces the answer of the list,
 * and `options` adds options to the page.
 */
const mounted = async (spans?: () => Promise<unknown>, options: Partial<MountOptions> = {}): Promise<HTMLElement> => {
  const sample = sampleQuery(NOW);
  const query: SinkQuery = (route, params) => {
    calls.push({ route, params });
    return route === "flame/spans" && spans !== undefined ? spans() : sample(route, params);
  };
  const element = document.createElement("div");
  document.body.append(element);
  await act(async () => {
    unmount = mount(element, { query, now: () => NOW, tab: "profiles", service: "gateway", range: "1h", ...options });
  });
  await settle();
  return element;
};

const pick = async (root: HTMLElement, name: string): Promise<void> => {
  const box = [...root.querySelectorAll<HTMLElement>('[role="treeitem"]')].find((item) => item.textContent === name);
  expect(box, `the function ${name}`).toBeDefined();
  await act(async () => box?.click());
  await settle();
};

describe("the spans of a hot function", { timeout: 20_000 }, () => {
  it("shows after a click on the function, with the precision, and a span opens its trace", async () => {
    const root = await mounted();
    expect(root.querySelector('[data-testid="function-spans"]')).toBeNull();
    await pick(root, "rankOffers");
    // The strict mode of React runs each load two times in a development build.
    const asked = new Set(calls.filter((call) => call.route === "flame/spans").map((call) => JSON.stringify(call.params)));
    expect([...asked].map((params) => JSON.parse(params))).toEqual([
      { since: NOW - 3_600_000, until: NOW, limit: 50, type: "cpu", unit: "nanoseconds", service: "gateway", name: "rankOffers", file: "src/rank.ts" },
    ]);
    const list = root.querySelector<HTMLElement>('[data-testid="function-spans"]')!;
    expect(list.querySelector('[data-testid="function-spans-precision"]')?.textContent).toContain("a window of 10 s, not the exact spans");
    const rows = [...list.querySelectorAll("tbody tr")];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.children[1]?.textContent === "gateway")).toBe(true);
    await act(async () => rows[0]?.querySelector("button")?.click());
    await settle();
    expect(root.querySelector<HTMLElement>("[data-otel-sink-ui]")?.dataset["tab"]).toBe("traces");
    expect(calls.some((call) => call.route === "trace")).toBe(true);
  });

  it("shows the exact spans with the time of the function in each one, when the samples have span ids", async () => {
    const span = { traceId: "a".repeat(32), spanId: "b".repeat(16), service: "gateway", name: "GET /offers", startMs: NOW - 5000, durationMs: 70, overlapMs: 70, total: 30_000_000 };
    const root = await mounted(() => Promise.resolve({ name: "rankOffers", file: null, profiles: 1, read: 1, precision: "exact", linked: 1, windowMs: 10_000, spans: [span] }));
    await pick(root, "rankOffers");
    const list = root.querySelector<HTMLElement>('[data-testid="function-spans"]')!;
    expect(list.querySelector("h3")?.textContent).toBe("Spans of rankOffers");
    expect(list.querySelector('[data-testid="function-spans-precision"]')?.textContent).toContain("the exact spans, from the span ids of the samples");
    expect([...list.querySelectorAll("th")].at(-1)?.textContent).toBe("In the function");
    expect([...list.querySelectorAll("tbody td")].at(-1)?.textContent).toBe("30 ms");
  });

  it("leaves with the focus, and the root has no list", async () => {
    const root = await mounted();
    await pick(root, "render");
    expect(root.querySelector('[data-testid="function-spans"]')).not.toBeNull();
    await pick(root, "(all)");
    expect(root.querySelector('[data-testid="function-spans"]')).toBeNull();
  });

  it("keeps the flame graph and tells the problem when the sink does not have the route", async () => {
    const root = await mounted(() => Promise.reject(new Error("404 Not Found")));
    await pick(root, "render");
    expect(root.querySelector('[role="tree"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="function-spans"]')?.textContent).toContain("404 Not Found");
  });
});

describe("the samples of one span", { timeout: 20_000 }, () => {
  const SPAN = "00f067aa0ba902b7";
  const flames = (): SinkParams[] => calls.filter((call) => call.route === "flame").map((call) => call.params);

  it("fill the flame graph and its list of spans, and a button goes back to the samples of the time range", async () => {
    let link: ViewLink = {};
    const root = await mounted(undefined, { flameSpan: SPAN, onLink: (next) => (link = next) });
    expect(flames().every((params) => params["span"] === SPAN)).toBe(true);
    expect(link.flameSpan).toBe(SPAN);
    const chip = root.querySelector<HTMLElement>('[data-testid="flame-span"]')!;
    expect(chip.textContent).toContain(`Only the samples of the span ${SPAN}`);
    const names = (): (string | null)[] => [...root.querySelectorAll('[role="treeitem"]')].map((item) => item.textContent);
    expect(names()).toContain("render");
    expect(names()).not.toContain("rankOffers");
    await pick(root, "render");
    expect(calls.filter((call) => call.route === "flame/spans").every((call) => call.params["span"] === SPAN)).toBe(true);
    await act(async () => chip.querySelector("button")?.click());
    await settle();
    expect(flames().at(-1)).not.toHaveProperty("span");
    expect(root.querySelector('[data-testid="flame-span"]')).toBeNull();
    expect(link.flameSpan).toBeUndefined();
    expect(names()).toContain("rankOffers");
  });

  it("tell how to get the span ids when no sample has the id of the span", async () => {
    const root = await mounted(undefined, { flameSpan: SPAN, profile: "alloc" });
    expect(root.textContent).toContain("No samples of the span");
    expect(root.textContent).toContain("spans: true");
  });
});
