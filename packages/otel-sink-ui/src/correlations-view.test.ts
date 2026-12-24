// @vitest-environment happy-dom
/**
 * The UI test of the links between the signals. A span opens its logs, its metrics and its profiles. A trace opens its
 * logs. A log record opens its trace from a derived field, and the metrics and the profiles of its service. A series
 * opens the traces of its service. Each click changes the tab, the service and the time range of the page, and the
 * view asks the sink for the records of the link.
 */
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { CORRELATION_WINDOW_MS } from "./correlations.ts";
import type { SinkParams, SinkQuery, SinkRoute } from "./model.ts";
import { mount, type MountOptions } from "./mount.tsx";

const NOW = Date.UTC(2026, 11, 21, 15, 0, 0);
const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const ROOT = "00f067aa0ba902b7";
const CHILD = "00f067aa0ba902b8";
const START = NOW - 120_000;

const span = (spanId: string, parentId: string | null, service: string, startMs: number, durationMs: number) => ({
  traceId: TRACE,
  spanId,
  parentId,
  service,
  name: `${service} work`,
  kind: 2,
  startMs,
  durationMs,
  status: 0,
  attributes: {},
});

/** The records of the logs view: one with a trace id only in its body, and one with no trace */
const LOGS = [
  { timeMs: NOW - 5000, service: "billing", severity: 17, body: `payment failed trace_id=${TRACE}`, traceId: null, spanId: null },
  { timeMs: NOW - 6000, service: "billing", severity: 9, body: "ready", traceId: null, spanId: null },
];

/** The calls of the views to the fixture, in their order */
let calls: { readonly route: SinkRoute; readonly params: SinkParams }[] = [];

const query: SinkQuery = async (route, params) => {
  calls.push({ route, params });
  if (route === "services") return [{ service: "api", spans: 2, failed: 0 }, { service: "db", spans: 1, failed: 0 }, { service: "billing", spans: 1, failed: 0 }];
  if (route === "trace") return { spans: [span(ROOT, null, "api", START, 400), span(CHILD, ROOT, "db", START + 100, 50)], logs: [], linkedBy: [] };
  if (route === "logs/page") return { logs: LOGS, total: LOGS.length, next: null };
  if (route === "logql") return { kind: "logs", records: [] };
  if (route === "promql") {
    return {
      kind: "series",
      stepMs: 15_000,
      series: [{ labels: { __name__: "http_server_duration", service: "billing" }, points: [{ timeMs: NOW - 600_000, value: 1 }, { timeMs: NOW - 300_000, value: 8 }, { timeMs: NOW - 60_000, value: 2 }] }],
      truncated: false,
    };
  }
  return [];
};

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
  calls = [];
});

const mounted = async (options: Omit<MountOptions, "query" | "now">): Promise<HTMLElement> => {
  const element = document.createElement("div");
  document.body.append(element);
  await act(async () => {
    unmount = mount(element, { query, now: () => NOW, ...options });
  });
  await settle(200);
  return element;
};

/** This function presses the first button in `within` whose text is `text`. */
const press = async (within: Element, text: string): Promise<void> => {
  const found = [...within.querySelectorAll<HTMLElement>("button")].find((element) => element.textContent?.trim() === text);
  expect(found, `the button "${text}"`).toBeDefined();
  await act(async () => found?.click());
  await settle(200);
};

const pageOf = (root: HTMLElement): HTMLElement => root.querySelector<HTMLElement>("[data-otel-sink-ui]")!;
const lastCall = (route: SinkRoute): SinkParams | undefined => calls.filter((c) => c.route === route).at(-1)?.params;

/** This function opens the details of a span of the open trace. */
const openSpan = async (root: HTMLElement, spanId: string): Promise<Element> => {
  const line = root.querySelector(`[data-span="${spanId}"]`)!;
  await act(async () => line.querySelector<HTMLElement>("button")?.click());
  await settle();
  return root.querySelector('[data-testid="span-details"]')!;
};

describe("the links between the signals", { timeout: 20_000 }, () => {
  it("opens the logs of a span: its service, its trace id and its time, in the LogQL mode", async () => {
    const root = await mounted({ tab: "traces", trace: TRACE });
    const details = await openSpan(root, CHILD);
    await press(details.querySelector('[data-testid="related"]')!, "Logs");
    const page = pageOf(root);
    expect([page.dataset["tab"], page.dataset["service"], page.dataset["range"]]).toEqual(["logs", "db", "absolute"]);
    expect(lastCall("logql")).toMatchObject({ query: `{service="db"} | trace_id="${TRACE}"`, since: START + 100 - CORRELATION_WINDOW_MS, until: START + 150 + CORRELATION_WINDOW_MS });
  });

  it("opens the logs of the whole trace in each service", async () => {
    const root = await mounted({ tab: "traces", trace: TRACE });
    await press(root.querySelector('[data-view="trace"]')!, "Logs");
    expect(pageOf(root).dataset["service"]).toBe("");
    expect(lastCall("logql")).toMatchObject({ query: `{service=~".+"} | trace_id="${TRACE}"`, since: START - CORRELATION_WINDOW_MS, until: START + 400 + CORRELATION_WINDOW_MS });
  });

  it("opens the metrics and the profiles of the service of a span at its time", async () => {
    const root = await mounted({ tab: "traces", trace: TRACE });
    await press((await openSpan(root, ROOT)).querySelector('[data-testid="related"]')!, "Metrics");
    expect([pageOf(root).dataset["tab"], pageOf(root).dataset["service"]]).toEqual(["metrics", "api"]);
    expect(lastCall("names")).toMatchObject({ service: "api", since: START - CORRELATION_WINDOW_MS, until: START + 400 + CORRELATION_WINDOW_MS });
    await press(root.querySelector('[role="tablist"], nav') ?? root, "Traces");
    await press((await openSpan(root, ROOT)).querySelector('[data-testid="related"]')!, "Profiles");
    expect([pageOf(root).dataset["tab"], pageOf(root).dataset["service"]]).toEqual(["profiles", "api"]);
    expect(lastCall("flame")).toMatchObject({ service: "api", since: START - CORRELATION_WINDOW_MS, until: START + 400 + CORRELATION_WINDOW_MS });
  });

  it("opens the flame graph of the samples of a span, and the Profiles button then has the samples of each span", async () => {
    const root = await mounted({ tab: "traces", trace: TRACE });
    await press((await openSpan(root, ROOT)).querySelector('[data-testid="related"]')!, "Flame graph");
    expect([pageOf(root).dataset["tab"], pageOf(root).dataset["service"]]).toEqual(["profiles", "api"]);
    expect(lastCall("flame")).toMatchObject({ span: ROOT, service: "api", since: START - CORRELATION_WINDOW_MS, until: START + 400 + CORRELATION_WINDOW_MS });
    await press(root.querySelector('[role="tablist"], nav') ?? root, "Traces");
    await press((await openSpan(root, ROOT)).querySelector('[data-testid="related"]')!, "Profiles");
    expect(lastCall("flame")).not.toHaveProperty("span");
  });

  it("opens the trace that a derived field finds in the body of a log record with no trace id", async () => {
    const root = await mounted({ tab: "logs" });
    const line = root.querySelector('ol[aria-label="Log records"] > li')!;
    await press(line, "Trace");
    expect(pageOf(root).dataset["tab"]).toBe("traces");
    expect(lastCall("trace")).toEqual({ id: TRACE });
  });

  it("shows the links of the derived fields and the signals of a record in its details", async () => {
    const root = await mounted({ tab: "logs" });
    const line = root.querySelector('ol[aria-label="Log records"] > li')!;
    await act(async () => line.querySelector<HTMLElement>("button[aria-expanded]")?.click());
    await settle();
    expect(root.querySelector('[data-testid="derived-links"]')?.textContent).toContain(TRACE);
    await press(root.querySelector('[data-testid="log-details"] [data-testid="related"]')!, "Metrics");
    expect([pageOf(root).dataset["tab"], pageOf(root).dataset["service"]]).toEqual(["metrics", "billing"]);
    expect(lastCall("names")).toMatchObject({ service: "billing", since: NOW - 5000 - CORRELATION_WINDOW_MS, until: NOW - 5000 + CORRELATION_WINDOW_MS });
  });

  it("gives no trace button and no links to a record when the page turns the derived fields off", async () => {
    const root = await mounted({ tab: "logs", derivedFields: [] });
    const line = root.querySelector('ol[aria-label="Log records"] > li')!;
    expect([...line.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Trace")).toBe(false);
  });

  it("opens the traces of the service of a series near its largest value", async () => {
    const root = await mounted({ tab: "metrics", promql: "http_server_duration" });
    const series = root.querySelector('[data-testid="promql-series"] li')!;
    await press(series, "Traces");
    const page = pageOf(root);
    expect([page.dataset["tab"], page.dataset["service"], page.dataset["range"]]).toEqual(["traces", "billing", "absolute"]);
    expect(lastCall("traces/page")).toMatchObject({ service: "billing", since: NOW - 300_000 - CORRELATION_WINDOW_MS, until: NOW - 300_000 + CORRELATION_WINDOW_MS });
  });
});
