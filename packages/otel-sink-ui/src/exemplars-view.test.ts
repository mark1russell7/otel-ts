// @vitest-environment happy-dom
// A person sees the exemplars of a metric on its chart, and opens the trace of one with a click on its mark. The view
// runs on the sample routes of the demo. happy-dom has no layout and no canvas, thus the test gives each element a size.
import { createTheme } from "@grafana/data";
import { ThemeContext } from "@grafana/ui";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MetricsView } from "./metrics-view.tsx";
import { rangeOf, type SinkParams, type SinkQuery, type SinkRoute } from "./model.ts";
import { sampleQuery } from "./sample.ts";
import { readTrace } from "./traces.ts";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const QUERY = "max by (service) (nodejs_eventloop_delay_max)";

const settle = async (ms = 50): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
};

describe("the exemplars of the metrics view", () => {
  let host: HTMLDivElement;
  let root: Root;
  const calls: { readonly route: SinkRoute; readonly params: SinkParams }[] = [];
  const opened: (readonly [string, string | undefined])[] = [];

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("fetch", async () => new Response("<svg></svg>", { headers: { "content-type": "image/svg+xml" } }));
    // uPlot draws its lines into Path2D objects: the test gives a path that keeps nothing.
    vi.stubGlobal("Path2D", function Path2D() {
      return new Proxy({}, { get: () => () => undefined });
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => new Proxy({ measureText: (text: string) => ({ width: text.length * 7 }) }, { get: (t, k) => (k in t ? t[k as keyof typeof t] : () => undefined) })) as never);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    calls.length = 0;
    opened.length = 0;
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

  const sample = sampleQuery(NOW);
  const render = async (withTrace: boolean, answer: SinkQuery = sample): Promise<void> => {
    const query: SinkQuery = async (route, params) => {
      calls.push({ route, params });
      return answer(route, params);
    };
    const theme = createTheme({ colors: { mode: "dark" } });
    const view = createElement(MetricsView, {
      query,
      range: rangeOf("1h", NOW),
      service: "",
      theme,
      reload: 0,
      first: QUERY,
      ...(withTrace ? { onTrace: (traceId: string, spanId?: string) => void opened.push([traceId, spanId]) } : {}),
    });
    await act(async () => root.render(createElement(ThemeContext.Provider, { value: theme }, view)));
    await settle(300);
  };

  const count = (): string | null | undefined => host.querySelector('[data-testid="exemplar-count"]')?.textContent;
  const marks = (): HTMLButtonElement[] => [...host.querySelectorAll<HTMLButtonElement>("button[data-exemplar]")];

  it("asks for the exemplars of the query, marks them on the chart, and a click on a mark opens its trace", async () => {
    await render(true);
    expect(calls.filter((c) => c.route === "exemplars").map((c) => c.params)).toEqual([{ query: QUERY, since: NOW - 3_600_000, until: NOW, limit: 100 }]);
    // Three services, an exemplar each 4 minutes of the hour
    expect(count()).toBe("45 exemplars");
    expect(marks().length).toBeGreaterThan(0);
    const mark = marks()[0]!;
    expect(mark.getAttribute("aria-label")).toMatch(/^Exemplar at \d\d:\d\d:\d\d\.\d{3}: [\d.]+ ms\. series \{service="\w+"\}\. trace [0-9a-f]{32}, span [0-9a-f]{16}\. Click to open the trace\.$/);
    await act(async () => mark.click());
    expect(opened).toEqual([[mark.dataset["exemplar"], expect.stringMatching(/^[0-9a-f]{16}$/)]]);
    // The trace of the mark is a sample trace with spans.
    expect(readTrace(await sample("trace", { id: opened[0]![0] })).spans.length).toBeGreaterThan(0);
  });

  it("hides the marks and asks for no exemplars when the switch is off", async () => {
    await render(true);
    const toggle = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (toggle === null) throw new Error("The metrics view has no switch of the exemplars.");
    expect(toggle.checked).toBe(true);
    await act(async () => toggle.click());
    await settle(100);
    expect(toggle.checked).toBe(false);
    expect(marks()).toHaveLength(0);
    expect(count()).toBe("");
    const asked = calls.filter((c) => c.route === "exemplars").length;
    await act(async () => host.querySelector<HTMLInputElement>('input[aria-label="PromQL query"]')?.form?.requestSubmit());
    await settle(100);
    expect(calls.filter((c) => c.route === "exemplars")).toHaveLength(asked);
  });

  it("keeps the chart when the sink has no route of exemplars, and tells it", async () => {
    await render(true, async (route, params) => {
      if (route === "exemplars") throw new Error("404 Not Found");
      return sample(route, params);
    });
    expect(host.querySelectorAll("[data-series]")).toHaveLength(3);
    expect(count()).toBe("No exemplars: 404 Not Found");
    expect(marks()).toHaveLength(0);
  });

  it("shows no switch and asks for no exemplars with no function that opens a trace", async () => {
    await render(false);
    expect(host.querySelector('[data-testid="exemplar-count"]')).toBeNull();
    expect(calls.some((c) => c.route === "exemplars")).toBe(false);
    expect(host.querySelectorAll("[data-series]")).toHaveLength(3);
  });
});
