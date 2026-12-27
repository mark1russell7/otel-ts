// @vitest-environment happy-dom
/**
 * The UI test of the auto refresh, the time zone and the quick ranges. The page gets a fake clock of
 * `@mark1russell7/algebra/clock` for the refresh and a fixed time for the ranges, so each step is exact. The charts
 * get no width, so they draw nothing and the test needs no canvas.
 */
import { fakeClock } from "@mark1russell7/algebra/clock";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { App } from "./app.tsx";
import type { ViewLink } from "./link.ts";
import type { SinkParams, SinkRoute } from "./model.ts";
import { sampleQuery } from "./sample.ts";
import { TAIL_POLL_MS } from "./tail.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const START = Date.UTC(2026, 11, 5, 15, 0, 0);
const HOUR = 3_600_000;

let root: Root | undefined;
const restore: (() => void)[] = [];

beforeAll(() => {
  // The Combobox measures text on a canvas. The icons load their SVG files with fetch.
  const context = new Proxy({} as Record<string | symbol, unknown>, {
    get: (target, key) => (key === "measureText" ? (text: string) => ({ width: text.length * 6, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }) : key in target ? target[key] : () => undefined),
    set: (target, key, value) => {
      target[key] = value;
      return true;
    },
  });
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = (() => context) as unknown as typeof getContext;
  restore.push(() => (HTMLCanvasElement.prototype.getContext = getContext));
  const fetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', { headers: { "content-type": "image/svg+xml" } })) as typeof fetch;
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

const until = async <T>(find: () => T | null | undefined, what = "the element"): Promise<T> => {
  for (let i = 0; i < 100; i++) {
    const found = find();
    if (found !== null && found !== undefined && found !== false) return found;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error(`${what} did not come`);
};

/** This function picks an option of a Combobox with the keyboard, as a reader does: type, arrow down, enter. */
const pick = async (label: string, text: string): Promise<void> => {
  const input = await until(() => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`), `the ${label} box`);
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => void input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
  await act(async () => void input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
};

/** This function renders the page on the logs tab with a fake time, a fake clock and a record of the log queries. */
const render = (extra: Record<string, unknown>) => {
  const state = { nowMs: START };
  const clock = fakeClock(0);
  const logCalls: SinkParams[] = [];
  const links: ViewLink[] = [];
  const sample = sampleQuery(START);
  const query = (route: SinkRoute, params: SinkParams): Promise<unknown> => {
    if (route === "logs/page") logCalls.push(params);
    return sample(route, params);
  };
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(createElement(App, { query, now: () => state.nowMs, clock, tab: "logs", onLink: (link: ViewLink) => void links.push(link), ...extra })));
  return { state, clock, logCalls, links, last: () => logCalls.at(-1) };
};

const frame = (): Element | null => document.querySelector("[data-otel-sink-ui]");

describe("the auto refresh of the page", () => {
  it("loads the views again at each interval and moves a preset range to the new time", async () => {
    const page = render({ refresh: "5s" });
    await until(() => page.last(), "the first query");
    expect(page.last()).toMatchObject({ since: START - HOUR, until: START });
    expect(frame()?.getAttribute("data-refresh")).toBe("5s");
    expect(document.querySelector('[data-testid="refresh-status"]')?.textContent).toContain("Every 5s");
    const first = page.logCalls.length;

    // Nothing happens before the interval ends.
    await act(() => page.clock.advance(4999));
    expect(page.logCalls.length).toBe(first);

    page.state.nowMs = START + 5000;
    await act(() => page.clock.advance(1));
    await until(() => page.last()?.["until"] === START + 5000, "the query after the first refresh");
    expect(page.last()).toMatchObject({ since: START + 5000 - HOUR, until: START + 5000 });

    page.state.nowMs = START + 10_000;
    await act(() => page.clock.advance(5000));
    await until(() => page.last()?.["until"] === START + 10_000, "the query after the second refresh");
    expect(page.links.at(-1)).toMatchObject({ range: "1h", refresh: "5s" });
  }, 20_000);

  it("reads an absolute range again at each refresh and keeps its times", async () => {
    const from = START - 2 * HOUR;
    const to = START - HOUR;
    const page = render({ refresh: "10s", from, to });
    await until(() => page.last(), "the first query");
    const first = page.logCalls.length;
    await act(() => page.clock.advance(10_000));
    await until(() => page.logCalls.length > first, "the query after the refresh");
    expect(page.last()).toMatchObject({ since: from, until: to });
    expect(frame()?.getAttribute("data-range")).toBe("absolute");
  }, 20_000);

  it("does not refresh when it is off, and stops its timer when the page goes", async () => {
    const page = render({});
    await until(() => page.last(), "the first query");
    expect(frame()?.getAttribute("data-refresh")).toBe("off");
    expect(document.querySelector('[data-testid="refresh-status"]')).toBeNull();
    expect(page.clock.pending).toBe(0);
    const calls = page.logCalls.length;
    await act(() => page.clock.advance(86_400_000));
    expect(page.logCalls.length).toBe(calls);
    expect(page.links.at(-1)?.refresh).toBeUndefined();
  }, 20_000);

  it("clears the timer when the page unmounts", async () => {
    const page = render({ refresh: "1m" });
    await until(() => page.last(), "the first query");
    expect(page.clock.pending).toBe(1);
    act(() => root?.unmount());
    root = undefined;
    expect(page.clock.pending).toBe(0);
  }, 20_000);

  it("ignores an interval that it does not know", async () => {
    const page = render({ refresh: "3s" });
    await until(() => page.last(), "the first query");
    expect(frame()?.getAttribute("data-refresh")).toBe("off");
    expect(page.clock.pending).toBe(0);
  }, 20_000);
});

describe("the time zone of the page", () => {
  it("writes an absolute range in the zone, and reads the typed times in it", async () => {
    const from = START - HOUR;
    const page = render({ zone: "Europe/Berlin", from, to: START });
    await until(() => page.last(), "the first query");
    expect(frame()?.getAttribute("data-zone")).toBe("Europe/Berlin");
    const range = await until(() => [...document.querySelectorAll("button")].find((b) => /\d{4}-\d{2}-\d{2} .* to /.test(b.textContent ?? "")), "the button of the range");
    expect(range.textContent).toBe("2026-12-05 15:00:00 to 2026-12-05 16:00:00");
    expect(page.links.at(-1)).toMatchObject({ zone: "Europe/Berlin", from, to: START });

    // The form opens with the times of the zone. A time typed in the zone is that instant.
    await act(async () => range.click());
    const fromInput = await until(() => document.querySelector<HTMLInputElement>('input[aria-label="From"]'), "the form");
    expect(fromInput.value).toBe("2026-12-05 15:00:00");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(fromInput, "2026-12-05 10:00:00");
      fromInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => fromInput.form?.requestSubmit());
    await until(() => page.last()?.["since"] === Date.UTC(2026, 11, 5, 9, 0), "the query of the typed range");
    expect(page.last()).toMatchObject({ since: Date.UTC(2026, 11, 5, 9, 0), until: START });
  }, 20_000);

  it("uses UTC when the link says so, and the zone of the browser by default", async () => {
    const utc = render({ zone: "utc", from: START - HOUR, to: START });
    await until(() => utc.last(), "the first query");
    const range = await until(() => [...document.querySelectorAll("button")].find((b) => / to /.test(b.textContent ?? "")));
    expect(range.textContent).toBe("2026-12-05 14:00:00 to 2026-12-05 15:00:00");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    const browser = render({});
    await until(() => browser.last(), "the first query of the default");
    expect(frame()?.getAttribute("data-zone")).toBe("browser");
    expect(browser.links.at(-1)?.zone).toBeUndefined();
  }, 20_000);
});

describe("the quick ranges", () => {
  it("takes a relative preset that has no button, and a calendar range in the zone of the page", async () => {
    const page = render({ zone: "utc" });
    await until(() => page.last(), "the first query");
    await pick("Quick ranges", "Last 3h");
    await until(() => page.last()?.["since"] === START - 3 * HOUR, "the query of the 3 h preset");
    expect(frame()?.getAttribute("data-range")).toBe("3h");
    expect(page.links.at(-1)).toMatchObject({ range: "3h" });

    await pick("Quick ranges", "Yesterday");
    await until(() => page.last()?.["since"] === Date.UTC(2026, 11, 4), "the query of yesterday");
    expect(page.last()).toMatchObject({ since: Date.UTC(2026, 11, 4), until: Date.UTC(2026, 11, 5) - 1 });
    expect(frame()?.getAttribute("data-range")).toBe("yesterday");
    expect(page.links.at(-1)).toMatchObject({ range: "yesterday" });
  }, 30_000);

  it("keeps a range of the calendar relative to now, so the auto refresh moves it", async () => {
    const page = render({ zone: "utc", refresh: "5s" });
    await until(() => page.last(), "the first query");
    await pick("Quick ranges", "Today so far");
    await until(() => page.last()?.["since"] === Date.UTC(2026, 11, 5), "the query of today");
    expect(page.last()).toMatchObject({ since: Date.UTC(2026, 11, 5), until: START });
    expect(frame()?.getAttribute("data-range")).toBe("today");
    expect(page.links.at(-1)).toMatchObject({ range: "today", refresh: "5s" });
    expect(page.links.at(-1)?.from).toBeUndefined();

    page.state.nowMs = START + 5000;
    await act(() => page.clock.advance(5000));
    await until(() => page.last()?.["until"] === START + 5000, "the query after the refresh");
    expect(page.last()).toMatchObject({ since: Date.UTC(2026, 11, 5), until: START + 5000 });

    // The day changes: the range starts at the new day.
    page.state.nowMs = Date.UTC(2026, 11, 6, 0, 0, 10);
    await act(() => page.clock.advance(5000));
    await until(() => page.last()?.["since"] === Date.UTC(2026, 11, 6), "the query on the next day");
    expect(page.last()).toMatchObject({ since: Date.UTC(2026, 11, 6), until: Date.UTC(2026, 11, 6, 0, 0, 10) });
  }, 30_000);

  it("opens a calendar range from the first range option", async () => {
    const page = render({ zone: "utc", range: "week" });
    // START is a Saturday: the week starts on Monday 2026-11-30.
    await until(() => page.last(), "the first query");
    expect(page.last()).toMatchObject({ since: Date.UTC(2026, 10, 30), until: START });
    expect(frame()?.getAttribute("data-range")).toBe("week");
  }, 20_000);
});

describe("the auto refresh with slow loads and a hidden tab", () => {
  const setVisibility = (state: "visible" | "hidden"): void => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    document.dispatchEvent(new Event("visibilitychange"));
  };
  afterEach(() => {
    delete (document as { visibilityState?: unknown }).visibilityState;
  });

  it("skips a tick while a load runs, so slow loads do not pile up", async () => {
    // The logs query answers only when the test lets it. Each other route answers at once.
    const sample = sampleQuery(START);
    const waiting: (() => void)[] = [];
    let started = 0;
    const query = (route: SinkRoute, params: SinkParams): Promise<unknown> => {
      if (route !== "logs/page") return sample(route, params);
      started++;
      return new Promise((ok) => waiting.push(() => ok(sample(route, params))));
    };
    const clock = fakeClock(0);
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => root?.render(createElement(App, { query, now: () => START, clock, tab: "logs", refresh: "5s" })));
    await until(() => started === 1, "the first logs query");

    // Three ticks pass while the first load runs: no new query starts.
    await act(() => clock.advance(15_000));
    expect(started).toBe(1);

    // The load ends. The next tick reads again.
    await act(async () => waiting.splice(0).forEach((end) => end()));
    await act(() => clock.advance(5000));
    await until(() => started === 2, "the query after the load ended");
    await act(() => clock.advance(5000));
    expect(started).toBe(2);
  }, 30_000);

  it("reads at once when the tab shows again after a skipped refresh", async () => {
    const page = render({ refresh: "5s" });
    await until(() => page.last(), "the first query");
    const first = page.logCalls.length;
    act(() => setVisibility("hidden"));
    await act(() => page.clock.advance(10_000));
    expect(page.logCalls.length).toBe(first);
    page.state.nowMs = START + 12_000;
    act(() => setVisibility("visible"));
    await until(() => page.last()?.["until"] === START + 12_000, "the query when the tab shows");
    expect(page.logCalls.length).toBeGreaterThan(first);
  }, 30_000);

  it("holds the live tail while the tab is hidden, and polls at once when the tab shows again", async () => {
    // The tail reads the route `logs` with no end time. It runs on the timers of the browser.
    const sample = sampleQuery(START);
    let polls = 0;
    let answers = 0;
    const query = async (route: SinkRoute, params: SinkParams): Promise<unknown> => {
      const poll = route === "logs" && params["until"] === undefined;
      if (poll) polls++;
      const answer = await sample(route, params);
      if (poll) answers++;
      return answer;
    };
    render({ query });
    const live = await until(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "Live"), "the button Live");
    await act(async () => live.click());
    // The timer of the next poll starts with this answer, so it always comes due before the longer wait below ends.
    await until(() => answers === 1, "the first answer of the tail");
    act(() => setVisibility("hidden"));
    await act(() => new Promise((ok) => setTimeout(ok, TAIL_POLL_MS + 300)));
    expect(polls).toBe(1);
    act(() => setVisibility("visible"));
    expect(polls).toBe(2);
  }, 30_000);
});
