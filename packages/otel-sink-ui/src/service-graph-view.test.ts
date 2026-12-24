// @vitest-environment happy-dom
/**
 * The UI test of the service graph: the view "Service graph" of the traces tab over a sink store draws a box for each service
 * and an arrow for each edge, and its table gives the rate, the errors and the p95 of each edge.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "./app.tsx";
import type { SinkParams, SinkQuery, SinkRoute } from "./model.ts";
import { sampleQuery } from "./sample.ts";
import { GRAPH_MAX_RANGE_MS } from "./service-graph.ts";
import { windowOf } from "../../otel-sink/src/api.ts";
import { spanRows } from "../../otel-sink/src/otlp.ts";
import { serviceGraph, serviceGraphWindowProblems } from "../../otel-sink/src/service-graph.ts";
import { openStore, type Store } from "../../otel-sink/src/store.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// happy-dom has no canvas. Grafana measures text on a canvas, so the test gives it a context that measures each character as 7 px.
HTMLCanvasElement.prototype.getContext = function getContext() {
  return new Proxy({ measureText: (value: string) => ({ width: value.length * 7 }) }, { get: (target, key) => (key in target ? target[key as "measureText"] : () => undefined) });
} as unknown as HTMLCanvasElement["getContext"];

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
const nanos = (ms: number): string => String(BigInt(ms) * 1_000_000n);
const hex = (n: number, width: number): string => n.toString(16).padStart(width, "0");

let root: Root | undefined;
const stores: Store[] = [];
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  for (const store of stores.splice(0)) store.close();
});

interface Spec {
  readonly service: string;
  readonly trace: number;
  readonly span: number;
  readonly parent?: number;
  readonly ms: number;
  readonly error?: boolean;
}

/**
 * A store with 36 traces in the last hour. In each trace, web calls api, and api calls db. The calls of each
 * twelfth trace from api to db fail.
 */
const storeOf = (): Store => {
  const store = openStore(":memory:");
  stores.push(store);
  const specs: Spec[] = Array.from({ length: 36 }, (_, i): Spec[] => [
    { service: "web", trace: i + 1, span: 3 * i + 1, ms: 50 },
    { service: "api", trace: i + 1, span: 3 * i + 2, parent: 3 * i + 1, ms: 40 },
    { service: "db", trace: i + 1, span: 3 * i + 3, parent: 3 * i + 2, ms: 10 + i, error: i % 12 === 0 },
  ]).flat();
  const services = [...new Set(specs.map((spec) => spec.service))];
  store.insert({
    spans: spanRows({
      resourceSpans: services.map((service) => ({
        resource: { attributes: [{ key: "service.name", value: { stringValue: service } }] },
        scopeSpans: [
          {
            spans: specs
              .filter((spec) => spec.service === service)
              .map((spec) => {
                const startMs = NOW - spec.trace * 60_000 + spec.span;
                return {
                  traceId: hex(spec.trace, 32),
                  spanId: hex(spec.span, 16),
                  ...(spec.parent === undefined ? {} : { parentSpanId: hex(spec.parent, 16) }),
                  name: "GET /",
                  kind: 2,
                  startTimeUnixNano: nanos(startMs),
                  endTimeUnixNano: nanos(startMs + spec.ms),
                  attributes: [],
                  status: { code: spec.error === true ? 2 : 0 },
                };
              }),
          },
        ],
      })),
    }),
  });
  return store;
};

/** The query of the page: the route `service-graph` from the store, through the parse of the sink, and the other routes from the sample */
const queryOf = (store: Store, asked: SinkParams[] = [], limit?: number): SinkQuery => {
  const sample = sampleQuery(NOW);
  return async (route: SinkRoute, params: SinkParams) => {
    const url = `/api/${route}?${new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)])).toString()}`;
    if (route === "service-graph") {
      asked.push(params);
      const window = windowOf(url, NOW);
      // The route refuses a window over 24 hours, as the sink does.
      if (serviceGraphWindowProblems(window, NOW).length > 0) throw new Error("400");
      return JSON.parse(JSON.stringify(serviceGraph(store.db, { ...window, ...(limit === undefined ? {} : { limit }) }, NOW)));
    }
    return sample(route, params);
  };
};

const until = async <T>(find: () => T | null | undefined): Promise<T> => {
  for (let i = 0; i < 300; i++) {
    const found = find();
    if (found !== null && found !== undefined && found !== false) return found;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error(`the service graph did not come. The page text is "${document.body.textContent?.slice(0, 300) ?? ""}".`);
};

const cells = (row: string): string[] => [...document.querySelectorAll(`[data-row="${row}"] td`)].map((td) => td.textContent ?? "");

describe("the service graph view", () => {
  it("draws each service and each call between services, with the rate, the errors and the p95 of each edge", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => root?.render(createElement(App, { query: queryOf(storeOf()), now: () => NOW, tab: "traces", saved: "service-graph", range: "1h" })));
    await until(() => document.querySelector('[data-view="service-graph"] [data-testid="graph-edges"]'));
    expect(document.querySelector('[data-testid="graph-summary"]')?.textContent).toBe("3 services, 2 edges");
    expect([...document.querySelectorAll("[data-node]")].map((node) => node.getAttribute("data-node"))).toEqual(["web", "api", "db"]);
    expect([...document.querySelectorAll("[data-edge]")].map((edge) => edge.getAttribute("data-edge"))).toEqual(["api>db", "web>api"]);
    // 36 calls in 1 hour is 0.6 calls each minute. The durations of api to db are 10 to 45 ms: the linear p95 is 43.25 ms.
    expect(cells("web>api")).toEqual(["web → api", "0.6/min", "0%", "40 ms", "40 ms"]);
    expect(cells("api>db")).toEqual(["api → db", "0.6/min", "8.3%", "27.5 ms", "43.3 ms"]);
    // The arrow with errors is red, and the box of db, with errors, has a thick border.
    const red = document.querySelector('[data-edge="api>db"] path')?.getAttribute("stroke");
    expect(red).not.toBe(document.querySelector('[data-edge="web>api"] path')?.getAttribute("stroke"));
    expect(document.querySelector('[data-node="db"] rect')?.getAttribute("stroke-width")).toBe("2");
  });

  it("asks for the last 24 hours of a range of 7 days, and tells that the answer has only the edges with the most calls", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const asked: SinkParams[] = [];
    act(() => root?.render(createElement(App, { query: queryOf(storeOf(), asked, 1), now: () => NOW, tab: "traces", saved: "service-graph", range: "7d" })));
    await until(() => document.querySelector('[data-view="service-graph"] [data-testid="graph-edges"]'));
    expect(asked.at(-1)).toMatchObject({ since: NOW - GRAPH_MAX_RANGE_MS, until: NOW });
    expect(document.querySelector('[data-testid="graph-summary"]')?.textContent).toBe(
      "3 services, 1 edge (the 1 with the most calls). The range is longer than 24 hours: the graph shows its last 24 hours",
    );
  });
});
