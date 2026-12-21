// @vitest-environment happy-dom
/**
 * The UI test of the details of a log record: over the sample, a reader opens a line, reads its attributes and its
 * resource, and adds a label filter to the query with "filter for", then with "filter out".
 */
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { mount } from "./mount.tsx";
import { sampleQuery } from "./sample.ts";

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);

/** This function lets React and the sample answer finish their work */
const settle = async (ms = 20): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
};

const click = async (element: Element | null | undefined): Promise<void> => {
  expect(element, "the element to click").toBeInstanceOf(HTMLElement);
  await act(async () => {
    (element as HTMLElement).click();
  });
  await settle();
};

beforeAll(() => {
  // happy-dom has no canvas and loads no icons: the views measure text and fetch the SVG of each icon.
  globalThis.fetch = (async () => new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', { headers: { "content-type": "image/svg+xml" } })) as typeof fetch;
  (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => ({ font: "", measureText: (text: string) => ({ width: text.length * 7 }) });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let unmount = (): void => {};
afterEach(() => {
  unmount();
  document.body.replaceChildren();
});

/** The views of the sample data, mounted on a new element */
const mounted = async (): Promise<HTMLElement> => {
  const element = document.createElement("div");
  document.body.append(element);
  await act(async () => {
    unmount = mount(element, { query: sampleQuery(NOW), now: () => NOW });
  });
  await settle(200);
  return element;
};

const lines = (root: HTMLElement): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('ol[aria-label="Log records"] > li')];
const queryBox = (root: HTMLElement): HTMLInputElement | null => root.querySelector<HTMLInputElement>('input[aria-label="LogQL query"]');
const detailsText = (line: HTMLElement | undefined): string => line?.querySelector('[data-testid="log-details"]')?.textContent ?? "";

describe("the details of a log line", { timeout: 15_000 }, () => {
  it("shows the attributes and the resource of a line, each value with 'filter for' and 'filter out'", async () => {
    const root = await mounted();
    const first = lines(root)[0];
    await click(first?.querySelector("button[aria-expanded]"));
    expect(detailsText(first)).toContain("code.function");
    // The resource folds its last keys: service.name is one of them.
    await click(first?.querySelector('[data-testid="resource"] button[aria-expanded="false"]'));
    expect(detailsText(first)).toContain("service.name");
    for (const name of ["code.function", "service", "service.name"]) {
      expect(first?.querySelector(`button[aria-label^="Filter for ${name} = "]`), name).not.toBeNull();
      expect(first?.querySelector(`button[aria-label^="Filter out ${name} = "]`), name).not.toBeNull();
    }
  });

  it("adds a label filter to the LogQL query with 'filter for', then replaces it with 'filter out'", async () => {
    const root = await mounted();
    const first = lines(root)[0];
    await click(first?.querySelector("button[aria-expanded]"));
    const forButton = first?.querySelector<HTMLElement>('button[aria-label^="Filter for code.function = "]');
    const value = forButton?.getAttribute("aria-label")?.split(" = ")[1] ?? "";
    expect(value).toMatch(/^handler\d$/);
    await click(forButton);
    expect(queryBox(root)?.value).toBe(`{service=~".+"} | code_function="${value}"`);
    const kept = lines(root);
    expect(kept.length).toBeGreaterThan(0);
    for (const line of kept.slice(0, 10)) {
      await click(line.querySelector("button[aria-expanded]"));
      expect(detailsText(line)).toContain(value);
    }

    await click(kept[0]?.querySelector('button[aria-label^="Filter out code.function = "]'));
    expect(queryBox(root)?.value).toBe(`{service=~".+"} | code_function!="${value}"`);
    const others = lines(root);
    expect(others.length).toBeGreaterThan(0);
    for (const line of others.slice(0, 10)) {
      await click(line.querySelector("button[aria-expanded]"));
      expect(detailsText(line)).not.toContain(value);
    }
  });
});
