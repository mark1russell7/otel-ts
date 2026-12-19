// @vitest-environment happy-dom
/**
 * The UI test of the label browser: in the LogQL mode over the sample, a reader opens the browser, picks two values of
 * the label `service` and one value of an attribute key, and runs the selector.
 */
import { createTheme } from "@grafana/data";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { LogqlView } from "./logql-view.tsx";
import { rangeOf, type LogRow } from "./model.ts";
import { sampleQuery } from "./sample.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);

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

const click = async (element: Element): Promise<void> => {
  await act(async () => (element as HTMLElement).click());
};

const byText = (selector: string, text: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>(selector)].find((element) => element.textContent?.trim() === text);

describe("the label browser of the LogQL mode", () => {
  it("writes the selector of two picked values and of an attribute value, and runs it", async () => {
    const runs: string[] = [];
    let shown: readonly LogRow[] = [];
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() =>
      root?.render(
        createElement(LogqlView, {
          query: sampleQuery(NOW),
          range: rangeOf("1h", NOW),
          service: "",
          theme: createTheme(),
          reload: 0,
          width: 1000,
          narrow: false,
          onRun: (text: string) => void runs.push(text),
          modeSwitch: null,
          logList: (rows: readonly LogRow[]) => {
            shown = rows;
            return createElement("ul", { "data-testid": "rows" }, rows.length);
          },
        }),
      ),
    );

    expect(document.querySelector('[data-testid="label-browser"]')).toBeNull();
    await click(await until(() => byText("button", "Label browser")));
    expect(byText("button", "Label browser")?.getAttribute("aria-expanded")).toBe("true");

    // The label service is open first. Its values come from the route names with of=labels.
    await click(await until(() => document.querySelector('[data-label-value="checkout"]')));
    await click(await until(() => document.querySelector('[data-label-value="inventory"]')));
    expect(document.querySelector('[data-label-value="checkout"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector('[data-testid="label-selector"]')?.textContent).toBe('{service=~"checkout|inventory"}');

    // An attribute key shows its count, and its values replace the values of service.
    const key = await until(() => document.querySelector('[data-label-key="code.function"]'));
    expect(key.textContent).toMatch(/^code\.function \d+$/);
    await click(key);
    await click(await until(() => document.querySelector('[data-label-value="handler1"]')));
    expect(document.querySelector('[data-label-value="checkout"]')).toBeNull();
    const selector = '{service=~"checkout|inventory", code_function="handler1"}';
    expect(document.querySelector('[data-testid="label-selector"]')?.textContent).toBe(selector);

    // A second press on a value drops it.
    await click(document.querySelector('[data-label-value="handler1"]')!);
    expect(document.querySelector('[data-testid="label-selector"]')?.textContent).toBe('{service=~"checkout|inventory"}');
    await click(document.querySelector('[data-label-value="handler1"]')!);

    await click(byText("button", "Use the selector")!);
    expect(runs).toEqual([selector]);
    await until(() => document.querySelector('[data-testid="rows"]'));
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.every((r) => ["checkout", "inventory"].includes(r.service) && r.attributes["code.function"] === "handler1")).toBe(true);
  });
});
