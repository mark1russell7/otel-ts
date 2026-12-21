// @vitest-environment happy-dom
/**
 * The UI test of the error boundary of a panel: a draw that throws shows the record of the failure in its own panel,
 * the page gets the record, and the other panels of the dashboard stay.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DashboardQuery, PanelFailure, VariableFailure } from "./dashboard.ts";
import { DashboardPage } from "./dashboards.tsx";
import { sampleQuery } from "./sample.ts";
import { stubLayout } from "../test/dom-stubs.ts";

vi.mock("./panels.tsx", async (load) => {
  const real = await load<typeof import("./panels.tsx")>();
  return {
    ...real,
    PanelDraw: (props: Parameters<typeof real.PanelDraw>[0]) => {
      if (props.panel.id === "broken") throw new Error("the draw broke");
      return real.PanelDraw(props);
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);

beforeAll(() => stubLayout(1280));
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const until = async <T>(find: () => T | null | undefined | false, what: string): Promise<T> => {
  for (let i = 0; i < 300; i++) {
    const found = find();
    if (found !== null && found !== undefined && found !== false) return found;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error(`${what} did not come. The page is: ${document.body.textContent?.slice(0, 400)}`);
};

describe("a draw that throws", () => {
  it("shows the record of the failure in its own panel, gives it to the page, and keeps the other panels", async () => {
    // React writes each caught error to the console. The test expects the error, so it keeps the console quiet.
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const traceparent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
    const failures: PanelFailure[] = [];
    const query: DashboardQuery = (route, params) => sampleQuery(NOW)(route, params);
    const at = (x: number) => ({ x, y: 0, w: 6, h: 4 });
    const promql = { lang: "promql", text: "max(nodejs_eventloop_utilization)" };
    const dashboard = {
      title: "T",
      panels: [
        { id: "broken", type: "stat", title: "Broken", gridPos: at(0), query: promql },
        { id: "good", type: "stat", title: "Good", gridPos: at(6), query: promql },
        { id: "notes", type: "text", title: "Notes", gridPos: at(12), options: { content: "Some **text**" } },
      ],
    };
    const container = document.createElement("div");
    document.body.append(container);
    const root: Root = createRoot(container);
    act(() => root.render(createElement(DashboardPage, { query, dashboard, traceparent: () => traceparent, onFailure: (f: PanelFailure | VariableFailure) => (f.kind === "panel-failure" ? failures.push(f) : undefined), now: () => NOW })));
    try {
      const shown = await until(() => document.querySelector<HTMLElement>('[data-panel="broken"] [data-testid="panel-failure"]'), "the failure of the draw");
      expect(shown.dataset["stage"]).toBe("draw");
      expect(shown.dataset["trace"]).toBe("0af7651916cd43dd8448eb211c80319c");
      expect(shown.textContent).toContain("The draw of this panel failed");
      expect(shown.textContent).toContain("the draw broke");
      expect(await until(() => document.querySelector('[data-panel="good"] [data-stat]'), "the draw of the good panel")).not.toBeNull();
      expect(document.querySelector('[data-panel="notes"] [data-markdown]')).not.toBeNull();
      expect(document.querySelector('[data-panel="good"] [data-testid="panel-failure"]')).toBeNull();
      expect(failures).toEqual([expect.objectContaining({ kind: "panel-failure", panel: "broken", stage: "draw", route: "promql", message: "the draw broke", traceId: "0af7651916cd43dd8448eb211c80319c", atMs: NOW })]);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});
