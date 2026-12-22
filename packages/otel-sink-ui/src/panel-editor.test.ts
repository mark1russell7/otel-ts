// @vitest-environment happy-dom
/**
 * The UI test of the panel editor: the button "Edit" of the edit mode opens the editor of a panel, the preview draws the
 * draft, a new unit and a transformation change the preview, the check of the query shows its problems, "Apply" gives
 * the panel to the dashboard, and "Discard" closes the editor with no change.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Dashboard } from "./dashboard.ts";
import { DashboardPage } from "./dashboards.tsx";
import { sampleQuery } from "./sample.ts";
import { stubLayout } from "../test/dom-stubs.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);

beforeAll(() => stubLayout(1280));
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** This function waits until `find` gives a value, and lets React apply each answer. */
const until = async <T>(find: () => T | null | undefined | false, what: string): Promise<T> => {
  for (let i = 0; i < 300; i++) {
    const found = find();
    if (found !== null && found !== undefined && found !== false) return found;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error(`${what} did not come. The page is: ${document.body.textContent?.slice(0, 600)}`);
};

/** This function renders a dashboard page and gives the function that removes it. */
const render = (props: Parameters<typeof DashboardPage>[0]): (() => void) => {
  const container = document.createElement("div");
  document.body.append(container);
  let root: Root | undefined = createRoot(container);
  act(() => root?.render(createElement(DashboardPage, props)));
  return () => {
    act(() => root?.unmount());
    root = undefined;
    container.remove();
  };
};

/** This function finds a button or a tab by its text. */
const byText = (text: string, scope: ParentNode = document): HTMLElement | undefined =>
  [...scope.querySelectorAll<HTMLElement>("button, a, [role=tab]")].find((one) => one.textContent?.trim() === text);

/** This function clicks an element and lets React apply the change. */
const click = async (element: HTMLElement): Promise<void> => {
  await act(async () => element.click());
};

/** This function picks a value of a native select, as a person does. */
const pick = async (select: HTMLSelectElement, value: string): Promise<void> => {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

/** This function types a text into a text area, with the native setter, so React sees the change. */
const type = async (area: HTMLTextAreaElement, text: string): Promise<void> => {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(area, text);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const DASHBOARD = {
  title: "T",
  panels: [{ id: "p", type: "stat", title: "Busy", gridPos: { x: 0, y: 0, w: 12, h: 6 }, query: { lang: "promql", text: "max(nodejs_eventloop_utilization)" }, options: { unit: "percentunit", reduce: "last" } }],
};

describe("the panel editor", () => {
  it("changes the unit and the transformations of a panel in a live preview, checks the query, and applies the draft", async () => {
    const changes: Dashboard[] = [];
    const remove = render({ query: sampleQuery(NOW), dashboard: DASHBOARD, editing: true, onChange: (d) => changes.push(d), now: () => NOW });
    try {
      const edit = await until(() => document.querySelector<HTMLElement>('button[aria-label="Edit panel Busy"]'), "the button Edit");
      await click(edit);
      const editor = await until(() => document.querySelector<HTMLElement>('[data-view="panel-editor"]'), "the editor");
      const before = await until(() => editor.querySelector('[data-testid="panel-preview"] [data-stat]')?.textContent, "the preview");
      expect(before).toContain("%");

      // The check of the query shows a problem with its words, before a run.
      const area = await until(() => editor.querySelector<HTMLTextAreaElement>('textarea[aria-label="Query"]'), "the query box");
      await type(area, "max(nodejs_eventloop_utilization");
      expect(await until(() => editor.querySelector('[data-testid="query-problems"]')?.textContent, "the problems")).toContain("does not close");
      await type(area, "max(nodejs_eventloop_utilization)");
      expect(editor.querySelector('[data-testid="query-problems"]')).toBeNull();

      // A new unit changes the text of the preview.
      await click(await until(() => byText("Field", editor), "the tab Field"));
      await pick(await until(() => editor.querySelector<HTMLSelectElement>('select[aria-label="Unit"]'), "the unit picker"), "ms");
      const after = await until(() => {
        const text = editor.querySelector('[data-testid="panel-preview"] [data-stat]')?.textContent ?? "";
        return text.includes("ms") ? text : undefined;
      }, "the preview in ms");
      expect(after).not.toContain("%");

      // A transformation goes into the list of the panel.
      await click(await until(() => byText("Transformations", editor), "the tab Transformations"));
      await click(await until(() => byText("Add a transformation", editor), "the button Add"));
      await click(await until(() => editor.querySelector<HTMLElement>('[data-add="limit"]'), "the item Limit"));
      expect(await until(() => editor.querySelector('[data-step="limit"]'), "the step Limit")).not.toBeNull();

      // A threshold step.
      await click(await until(() => byText("Thresholds", editor), "the tab Thresholds"));
      await click(await until(() => byText("Add thresholds", editor), "the button Add thresholds"));
      expect(editor.querySelectorAll("[data-threshold]").length).toBe(2);

      await click(await until(() => byText("Apply", editor), "the button Apply"));
      await until(() => document.querySelector('[data-panel="p"][data-state="done"]'), "the dashboard again");
      expect(document.querySelector('[data-view="panel-editor"]')).toBeNull();
      const panel = changes.at(-1)?.panels[0];
      expect(panel).toMatchObject({
        id: "p",
        options: { reduce: "last" },
        fieldConfig: { defaults: { unit: "ms", thresholds: { mode: "absolute", steps: [{ value: null, color: "green" }, { value: 80, color: "red" }] } }, overrides: [] },
        transformations: [{ id: "limit", options: { count: 10 } }],
      });
      expect(panel?.type === "row" ? undefined : panel?.options).not.toHaveProperty("unit");
    } finally {
      remove();
    }
  });

  it("applies a query text that the person typed and did not run, also after a change of the part", async () => {
    const changes: Dashboard[] = [];
    const remove = render({ query: sampleQuery(NOW), dashboard: DASHBOARD, editing: true, onChange: (d) => changes.push(d), now: () => NOW });
    try {
      await click(await until(() => document.querySelector<HTMLElement>('button[aria-label="Edit panel Busy"]'), "the button Edit"));
      const editor = await until(() => document.querySelector<HTMLElement>('[data-view="panel-editor"]'), "the editor");
      expect(byText("Apply", editor)?.hasAttribute("disabled")).toBe(true);
      await type(await until(() => editor.querySelector<HTMLTextAreaElement>('textarea[aria-label="Query"]'), "the query box"), "avg(nodejs_eventloop_utilization)");
      expect(byText("Apply", editor)?.hasAttribute("disabled")).toBe(false);

      // The text stays when the person goes to another part and comes back.
      await click(await until(() => byText("Field", editor), "the tab Field"));
      await click(await until(() => byText("Query", editor), "the tab Query"));
      expect((await until(() => editor.querySelector<HTMLTextAreaElement>('textarea[aria-label="Query"]'), "the query box")).value).toBe("avg(nodejs_eventloop_utilization)");

      await click(await until(() => byText("Apply", editor), "the button Apply"));
      await until(() => document.querySelector('[data-panel="p"][data-state="done"]'), "the dashboard again");
      expect(changes.at(-1)?.panels[0]).toMatchObject({ id: "p", query: { lang: "promql", text: "avg(nodejs_eventloop_utilization)" } });
    } finally {
      remove();
    }
  });

  it("closes with Discard and gives no change", async () => {
    const changes: Dashboard[] = [];
    const remove = render({ query: sampleQuery(NOW), dashboard: DASHBOARD, editing: true, onChange: (d) => changes.push(d), now: () => NOW });
    try {
      await click(await until(() => document.querySelector<HTMLElement>('button[aria-label="Edit panel Busy"]'), "the button Edit"));
      const editor = await until(() => document.querySelector<HTMLElement>('[data-view="panel-editor"]'), "the editor");
      expect(byText("Apply", editor)?.hasAttribute("disabled")).toBe(true);
      await click(await until(() => byText("Field", editor), "the tab Field"));
      await pick(await until(() => editor.querySelector<HTMLSelectElement>('select[aria-label="Unit"]'), "the unit picker"), "bytes");
      await click(await until(() => byText("Discard", editor), "the button Discard"));
      await until(() => document.querySelector('[data-panel="p"]'), "the dashboard again");
      expect(changes).toEqual([]);
    } finally {
      remove();
    }
  });
});
