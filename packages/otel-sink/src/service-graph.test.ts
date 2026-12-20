import { afterEach, describe, expect, it } from "vitest";
import { traces, type SpanSpec } from "./fixtures.test-util.ts";
import { spanRows } from "./otlp.ts";
import { QUERY_ROUTES } from "./routes.ts";
import { serviceGraph } from "./service-graph.ts";
import { openStore, type Store } from "./store.ts";

const T0 = 1_700_000_000_000;
const NOW = T0 + 60_000;
const WINDOW = { sinceMs: T0, limit: 50 };

/**
 * The spans of a fixed store. The window starts at `T0` and the time of the query is 60 s later.
 *
 * - Trace 1: web calls api (100 ms). api has a child of its own service, and calls payments (40 ms).
 * - Trace 2: web calls api (300 ms). api calls payments (20 ms), and that span has the status error.
 * - Trace 3: web calls api (200 ms). The parent span of web has the status error, so the call fails.
 * - Trace 4: a span of api names a parent that is not in the store. It makes no edge.
 * - Trace 5: cron starts before the window and calls api in the window. The call counts.
 * - Trace 6: api calls payments before the window. The call does not count.
 */
const SPANS: readonly SpanSpec[] = [
  { trace: 1, span: 1, startMs: T0 + 1000, durationMs: 500, service: "web", kind: 3 },
  { trace: 1, span: 2, parent: 1, startMs: T0 + 1010, durationMs: 100 },
  { trace: 1, span: 3, parent: 2, startMs: T0 + 1020, durationMs: 10 },
  { trace: 1, span: 4, parent: 2, startMs: T0 + 1030, durationMs: 40, service: "payments" },
  { trace: 2, span: 5, startMs: T0 + 10_000, durationMs: 500, service: "web", kind: 3 },
  { trace: 2, span: 6, parent: 5, startMs: T0 + 10_010, durationMs: 300 },
  { trace: 2, span: 7, parent: 6, startMs: T0 + 10_020, durationMs: 20, service: "payments", error: true },
  { trace: 3, span: 8, startMs: T0 + 40_000, durationMs: 500, service: "web", kind: 3, error: true },
  { trace: 3, span: 9, parent: 8, startMs: T0 + 40_010, durationMs: 200 },
  { trace: 4, span: 10, parent: 99, startMs: T0 + 2000, durationMs: 5 },
  { trace: 5, span: 11, startMs: T0 - 10_000, durationMs: 20_000, service: "cron", kind: 1 },
  { trace: 5, span: 12, parent: 11, startMs: T0 + 1000, durationMs: 50 },
  { trace: 6, span: 13, startMs: T0 - 5000, durationMs: 100 },
  { trace: 6, span: 14, parent: 13, startMs: T0 - 4990, durationMs: 10, service: "payments" },
];

const stores: Store[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const seeded = (): Store => {
  const store = openStore(":memory:");
  stores.push(store);
  store.insert({ spans: spanRows(traces(SPANS)) });
  return store;
};

describe("serviceGraph", () => {
  it("gives an edge for each pair of services of a parent and a child span, with the rate, the errors and the p95", () => {
    const graph = serviceGraph(seeded().db, WINDOW, NOW);
    expect(graph.sinceMs).toBe(T0);
    expect(graph.untilMs).toBe(NOW);
    expect(graph.edges).toEqual([
      // Durations 100, 200 and 300 ms: the linear p95 is 200 + 0.9 × 100.
      { client: "web", server: "api", calls: 3, ratePerS: 3 / 60, errors: 1, errorShare: 1 / 3, p50Ms: 200, p95Ms: 290 },
      // Durations 20 and 40 ms: the linear p95 is 20 + 0.95 × 20.
      { client: "api", server: "payments", calls: 2, ratePerS: 2 / 60, errors: 1, errorShare: 0.5, p50Ms: 30, p95Ms: 39 },
      { client: "cron", server: "api", calls: 1, ratePerS: 1 / 60, errors: 0, errorShare: 0, p50Ms: 50, p95Ms: 50 },
    ]);
    expect(graph.nodes).toEqual([
      { service: "api", spans: 6, errors: 0 },
      // cron has no span in the window: it is a node because it calls api in the window.
      { service: "cron", spans: 0, errors: 0 },
      { service: "payments", spans: 2, errors: 1 },
      { service: "web", spans: 3, errors: 1 },
    ]);
  });

  it("keeps only the edges of one service and its neighbours with `service`", () => {
    const graph = serviceGraph(seeded().db, { ...WINDOW, service: "payments" }, NOW);
    expect(graph.edges.map((edge) => `${edge.client}>${edge.server}`)).toEqual(["api>payments"]);
    expect(graph.nodes.map((node) => node.service)).toEqual(["api", "payments"]);
  });

  it("keeps the edges with the most calls with `limit`, and divides the rate by the window to `until`", () => {
    const limited = serviceGraph(seeded().db, { ...WINDOW, limit: 1 }, NOW);
    expect(limited.edges.map((edge) => `${edge.client}>${edge.server}`)).toEqual(["web>api"]);
    expect(limited.nodes.map((node) => node.service)).toEqual(["api", "payments", "web"]);
    const early = serviceGraph(seeded().db, { ...WINDOW, untilMs: T0 + 30_000 }, NOW);
    expect(early.untilMs).toBe(T0 + 30_000);
    // Two edges have 2 calls each: the order of the clients breaks the tie.
    expect(early.edges.map(({ client, server, calls, ratePerS, errors }) => ({ client, server, calls, ratePerS, errors }))).toEqual([
      { client: "api", server: "payments", calls: 2, ratePerS: 2 / 30, errors: 1 },
      { client: "web", server: "api", calls: 2, ratePerS: 2 / 30, errors: 0 },
      { client: "cron", server: "api", calls: 1, ratePerS: 1 / 30, errors: 0 },
    ]);
  });

  it("gives an empty graph for a store with no spans", () => {
    const store = openStore(":memory:");
    stores.push(store);
    expect(serviceGraph(store.db, WINDOW, NOW)).toEqual({ sinceMs: T0, untilMs: NOW, nodes: [], edges: [] });
  });

  it("is a query route of the API", () => {
    expect(QUERY_ROUTES).toContain("GET /api/service-graph");
  });
});
