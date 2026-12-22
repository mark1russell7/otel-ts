// @vitest-environment happy-dom
// A person picks a metric in the metrics view with the keyboard. The view runs on the sample routes of the demo.
// happy-dom has no layout and no canvas. Thus the test gives each element a size and gives the canvas a text width.
// The list of the picker draws no rows with no layout, so the test picks with the arrow key and Enter.
import { createTheme } from "@grafana/data";
import { ThemeContext } from "@grafana/ui";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MetricsView } from "./metrics-view.tsx";
import { rangeOf, type SinkParams, type SinkQuery, type SinkRoute } from "./model.ts";
import { sampleQuery } from "./sample.ts";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);

/** This function lets React and the sample routes end their work. */
const settle = async (ms = 50): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
};

const key = async (element: HTMLElement, name: string): Promise<void> => {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
  });
};

/** This function types a text into an input as React reads it: the value setter of the prototype, then an input event. */
const type = async (input: HTMLInputElement, text: string): Promise<void> => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("the metrics view in a page", () => {
  let host: HTMLDivElement;
  let root: Root;
  const calls: { readonly route: SinkRoute; readonly params: SinkParams }[] = [];

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    // The icons of @grafana/ui come by fetch: the test gives an empty icon and makes no request.
    vi.stubGlobal("fetch", async () => new Response("<svg></svg>", { headers: { "content-type": "image/svg+xml" } }));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({ font: "", measureText: (text: string) => ({ width: text.length * 7 }) })) as never);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(300);
    calls.length = 0;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const render = async (): Promise<void> => {
    const sample = sampleQuery(NOW);
    const query: SinkQuery = async (route, params) => {
      calls.push({ route, params });
      return sample(route, params);
    };
    const theme = createTheme({ colors: { mode: "dark" } });
    const view = createElement(MetricsView, { query, range: rangeOf("1h", NOW), service: "", theme, reload: 0 });
    await act(async () => root.render(createElement(ThemeContext.Provider, { value: theme }, view)));
    await settle();
  };

  it("picks a metric: the box gets its query, and the legend shows the unit and the smallest, largest and last values", async () => {
    await render();
    expect(calls.map((c) => [c.route, c.params["of"]])).toEqual([["names", "metrics"]]);
    expect(host.querySelector('[data-testid="metric-count"]')?.textContent).toBe("4 metrics");
    expect(host.querySelectorAll("[data-series]")).toHaveLength(0);

    const picker = host.querySelector<HTMLInputElement>('[data-testid="metric-picker"] input[role="combobox"]');
    if (picker === null) throw new Error("The metrics view has no picker.");
    await act(async () => picker.focus());
    await type(picker, "heap");
    await key(picker, "ArrowDown");
    await key(picker, "Enter");
    await settle(200);

    expect(picker.value).toBe("v8js.memory.heap.used");
    expect(host.querySelector<HTMLInputElement>('input[aria-label="PromQL query"]')?.value).toBe("max by (service) (v8js_memory_heap_used)");
    // The query of the metric runs, and then the list of its newest points reads the route `points`.
    expect(calls.slice(-2)).toMatchObject([
      { route: "promql", params: { query: "max by (service) (v8js_memory_heap_used)" } },
      { route: "points", params: { name: "v8js.memory.heap.used" } },
    ]);
    expect(host.querySelector('[data-testid="series-unit"]')?.textContent).toBe("Unit: By");
    const legend = [...host.querySelectorAll<HTMLElement>("[data-series]")].map((row) => [row.dataset["series"], row.querySelector("[data-series-stats]")?.textContent]);
    expect(legend).toEqual([
      ['{service="checkout"}', "min 48 MiB · max 59 MiB · last 55.5 MiB"],
      ['{service="gateway"}', "min 80 MiB · max 91 MiB · last 81.8 MiB"],
      ['{service="inventory"}', "min 64 MiB · max 75 MiB · last 74.3 MiB"],
    ]);
  });

  it("shows no unit for a typed query that changes the unit of the metric", async () => {
    await render();
    const box = host.querySelector<HTMLInputElement>('input[aria-label="PromQL query"]');
    if (box === null) throw new Error("The metrics view has no PromQL box.");
    await type(box, 'sum by (service) (rate(nodejs_eventloop_time{nodejs_eventloop_state="active"}[5m]))');
    await act(async () => box.form?.requestSubmit());
    await settle(200);
    expect(host.querySelectorAll("[data-series]")).toHaveLength(3);
    expect(host.querySelector('[data-testid="series-unit"]')).toBeNull();
    expect(host.querySelector("[data-series-stats]")?.textContent).toMatch(/^min [\d.]+ · max [\d.]+ · last [\d.]+$/);
  });
});
