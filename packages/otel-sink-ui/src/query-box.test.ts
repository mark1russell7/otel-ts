// @vitest-environment happy-dom
import type { GrafanaTheme2 } from "@grafana/data";
import { act, createElement, Fragment, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HISTORY_KEY, readHistory } from "./history.ts";
import { RecentQueries, useQueryBox, type QueryBoxOptions } from "./query-box.tsx";

/** The parts of a theme that the list reads. Node.js cannot load @grafana/data: it imports names from the CommonJS lodash. */
const theme = {
  colors: { background: { canvas: "#111" }, text: { primary: "#eee", secondary: "#aaa", link: "#6cf" }, border: { weak: "#333" } },
  typography: { fontFamilyMonospace: "monospace", bodySmall: { fontSize: "12px" } },
} as unknown as GrafanaTheme2;

let host: HTMLElement;
let root: Root;
/** Each query that the box started */
let ran: string[];

/** A query box with a plain input, and the history of the browser */
const Box = (options: Pick<QueryBoxOptions, "language" | "first">): ReactNode => {
  const box = useQueryBox({ ...options, onRun: (text) => void ran.push(text) });
  return createElement(
    Fragment,
    null,
    createElement("input", { ref: box.input, value: box.draft, readOnly: true }),
    createElement("button", { "data-run": "", onClick: () => box.start(`q${ran.length + 1}`) }),
    createElement("output", null, box.run.text),
    createElement(RecentQueries, { box, theme }),
  );
};

const show = (node: ReactNode): Promise<void> => act(async () => root.render(node));
const press = (selector: string, at = 0): Promise<void> =>
  act(async () => {
    const button = host.querySelectorAll(selector)[at];
    if (!(button instanceof HTMLButtonElement)) throw new Error(`The box has no button ${selector}.`);
    button.click();
  });
const listed = (): (string | null)[] => [...host.querySelectorAll("[data-recent-query]")].map((row) => row.textContent);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  ran = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("the recent queries of a query box", () => {
  it("run again with one press, and the query moves to the first place", async () => {
    await show(createElement(Box, { language: "LogQL" }));
    for (let i = 0; i < 3; i++) await press("[data-run]");
    expect(listed()).toEqual([]);
    await press('[data-testid="recent-queries"]');
    expect(listed()).toEqual(["q3", "q2", "q1"]);
    await press("[data-recent-query] button", 2);
    expect(ran).toEqual(["q1", "q2", "q3", "q1"]);
    expect(host.querySelector("output")?.textContent).toBe("q1");
    expect(host.querySelector("input")?.value).toBe("q1");
    // The list closes, and the focus goes to the box.
    expect(listed()).toEqual([]);
    expect(document.activeElement).toBe(host.querySelector("input"));
    await press('[data-testid="recent-queries"]');
    expect(listed()).toEqual(["q1", "q3", "q2"]);
  });

  it("stay in the browser for the next page, and each box shows only its language", async () => {
    await show(createElement(Box, { key: "a", language: "LogQL" }));
    await press("[data-run]");
    expect(readHistory(localStorage.getItem(HISTORY_KEY))).toEqual([{ language: "LogQL", query: "q1" }]);
    await show(createElement(Box, { key: "b", language: "PromQL" }));
    expect(host.querySelector('[data-testid="recent-queries"]')).toBeNull();
    await show(createElement(Box, { key: "c", language: "LogQL" }));
    expect(host.querySelector('[data-testid="recent-queries"]')?.textContent).toContain("(1)");
  });

  it("do not get the first query of a link", async () => {
    await show(createElement(Box, { language: "LogQL", first: "from a link" }));
    expect(host.querySelector("output")?.textContent).toBe("from a link");
    expect(host.querySelector('[data-testid="recent-queries"]')).toBeNull();
  });
});
