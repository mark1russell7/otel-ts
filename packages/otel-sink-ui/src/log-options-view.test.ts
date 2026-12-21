// @vitest-environment happy-dom
/**
 * The UI test of the display options of the logs view. The fixture has repeated bodies. A reader changes the order,
 * merges the equal bodies, hides the time and stops the line wrap. The options stay over a change of the tab.
 */
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { SinkQuery } from "./model.ts";
import { mount } from "./mount.tsx";

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);

/** The records of the logs route of the fixture, the newest first: the body and the age in seconds */
const FIXTURE = [
  ["retry", 1],
  ["ready", 2],
  ["retry", 3],
  ["retry", 4],
  ["start", 5],
] as const;

const query: SinkQuery = async (route) =>
  route === "logs" ? FIXTURE.map(([body, age]) => ({ timeMs: NOW - age * 1000, service: "api", severity: 9, body })) : [];

/** This function lets React and the fixture answer finish their work */
const settle = async (ms = 20): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
};

beforeAll(() => {
  // happy-dom has no canvas and loads no icons: the views measure text and fetch the SVG of each icon.
  globalThis.fetch = (async () => new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', { headers: { "content-type": "image/svg+xml" } })) as typeof fetch;
  (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => ({ font: "", measureText: (text: string) => ({ width: text.length * 7 }) });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let unmount = (): void => {};
afterEach(() => {
  act(() => unmount());
  document.body.replaceChildren();
});

/** The views of the fixture, mounted on a new element */
const mounted = async (): Promise<HTMLElement> => {
  const element = document.createElement("div");
  document.body.append(element);
  await act(async () => {
    unmount = mount(element, { query, now: () => NOW });
  });
  await settle(200);
  return element;
};

const lines = (root: HTMLElement): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('ol[aria-label="Log records"] > li')];
const bodyOf = (line: HTMLElement): HTMLElement => line.querySelector<HTMLElement>("button[aria-expanded] [data-body]")!;
const bodies = (root: HTMLElement): (string | null)[] => lines(root).map((line) => bodyOf(line).textContent);
const counts = (root: HTMLElement): (string | null)[] => lines(root).map((line) => line.querySelector("[data-count]")?.textContent ?? null);
const times = (root: HTMLElement): number => root.querySelectorAll('ol[aria-label="Log records"] [data-time]').length;

const press = async (root: HTMLElement, text: string): Promise<void> => {
  const found = [...root.querySelectorAll<HTMLElement>("button, label")].find((element) => element.textContent?.trim() === text);
  expect(found, `the control "${text}"`).toBeDefined();
  await act(async () => found?.click());
  await settle();
};

const toggle = (root: HTMLElement, text: string): string | null | undefined =>
  [...root.querySelectorAll("button[aria-pressed]")].find((element) => element.textContent?.trim() === text)?.getAttribute("aria-pressed");

describe("the display options of the logs view", { timeout: 15_000 }, () => {
  it("shows the records as before at first: the newest first, each one, with its time and wrapped", async () => {
    const root = await mounted();
    expect(bodies(root)).toEqual(["retry", "ready", "retry", "retry", "start"]);
    expect(counts(root)).toEqual([null, null, null, null, null]);
    expect(times(root)).toBe(5);
    expect(bodyOf(lines(root)[0]!).parentElement?.style.whiteSpace).not.toBe("nowrap");
    expect([toggle(root, "Wrap lines"), toggle(root, "Show time"), toggle(root, "Dedup")]).toEqual(["true", "true", "false"]);
  });

  it("puts the oldest record first, and back", async () => {
    const root = await mounted();
    await press(root, "Oldest first");
    expect(bodies(root)).toEqual(["start", "retry", "retry", "ready", "retry"]);
    await press(root, "Newest first");
    expect(bodies(root)).toEqual(["retry", "ready", "retry", "retry", "start"]);
  });

  it("merges the equal bodies into one line with a count, in the order of the list", async () => {
    const root = await mounted();
    await press(root, "Dedup");
    expect(bodies(root)).toEqual(["retry", "ready", "start"]);
    expect(counts(root)).toEqual(["3×", null, null]);
    await press(root, "Oldest first");
    expect(bodies(root)).toEqual(["start", "retry", "ready"]);
    expect(counts(root)).toEqual([null, "3×", null]);
    // The count of the records of the answer stays: a merge hides no record from it.
    expect(root.querySelector('[data-testid="log-count"]')?.textContent).toBe("5 records");
    await press(root, "Dedup");
    expect(lines(root)).toHaveLength(5);
  });

  it("hides the time of each line", async () => {
    const root = await mounted();
    await press(root, "Show time");
    expect(toggle(root, "Show time")).toBe("false");
    expect(times(root)).toBe(0);
    expect(lines(root)).toHaveLength(5);
  });

  it("keeps each line on one row with a scroll, when the lines do not wrap", async () => {
    const root = await mounted();
    await press(root, "Wrap lines");
    const body = bodyOf(lines(root)[0]!).parentElement!;
    expect(body.style.whiteSpace).toBe("nowrap");
    expect(body.style.overflowX).toBe("auto");
  });

  it("keeps the options over a change of the tab", async () => {
    const root = await mounted();
    await press(root, "Dedup");
    await press(root, "Oldest first");
    await press(root, "Traces");
    await press(root, "Logs");
    await settle(200);
    expect(bodies(root)).toEqual(["start", "retry", "ready"]);
    expect(toggle(root, "Dedup")).toBe("true");
  });
});
