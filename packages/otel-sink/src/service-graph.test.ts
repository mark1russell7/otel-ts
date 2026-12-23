import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startNodeContext } from "@mark1russell7/otel-ts/node/context";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { embeddedProcess, localDev } from "@mark1russell7/service";
import { migrate, openDatabase } from "@mark1russell7/sqlite";
import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { freePort, traces, type SpanSpec } from "./fixtures.test-util.ts";
import { declare } from "./index.ts";
import type { SqlPart } from "./logql.ts";
import { spanRows } from "./otlp.ts";
import { QUERY_ROUTES } from "./routes.ts";
import {
  MAX_SERVICE_GRAPH_MS,
  SERVICE_GRAPH_SAMPLE,
  serviceGraph,
  serviceGraphQuery,
  serviceGraphWindowProblems,
} from "./service-graph.ts";
import { MIGRATIONS, openStore, type Store } from "./store.ts";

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
      { client: "web", server: "api", calls: 3, ratePerS: 3 / 60, errors: 1, errorShare: 1 / 3, p50Ms: 200, p95Ms: 290, sampled: 3 },
      // Durations 20 and 40 ms: the linear p95 is 20 + 0.95 × 20.
      { client: "api", server: "payments", calls: 2, ratePerS: 2 / 60, errors: 1, errorShare: 0.5, p50Ms: 30, p95Ms: 39, sampled: 2 },
      { client: "cron", server: "api", calls: 1, ratePerS: 1 / 60, errors: 0, errorShare: 0, p50Ms: 50, p95Ms: 50, sampled: 1 },
    ]);
    expect(graph.truncated).toBe(false);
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
    expect(limited.truncated).toBe(true);
    expect(serviceGraph(seeded().db, { ...WINDOW, limit: 3 }, NOW).truncated).toBe(false);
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
    expect(serviceGraph(store.db, WINDOW, NOW)).toEqual({ sinceMs: T0, untilMs: NOW, nodes: [], edges: [], truncated: false });
  });

  it("takes the quantiles from the newest calls of an edge, and counts each call", () => {
    // 1200 calls of web to api. The call `i` starts at `T0 + i` ms and takes `i + 1` ms, so the newest calls are the slowest.
    const count = SERVICE_GRAPH_SAMPLE + 200;
    const spans: SpanSpec[] = [];
    for (let i = 0; i < count; i++) {
      spans.push({ trace: i + 1, span: 2 * i + 1, startMs: T0 + i, durationMs: 5000, service: "web", error: i % 100 === 0 });
      spans.push({ trace: i + 1, span: 2 * i + 2, parent: 2 * i + 1, startMs: T0 + i, durationMs: i + 1 });
    }
    const store = openStore(":memory:");
    stores.push(store);
    store.insert({ spans: spanRows(traces(spans)) });
    const [edge] = serviceGraph(store.db, WINDOW, NOW).edges;
    expect(edge).toMatchObject({ client: "web", server: "api", calls: count, errors: count / 100, sampled: SERVICE_GRAPH_SAMPLE });
    // The sample holds the durations 201 to 1200 ms: the median is 700.5 ms, and the linear p95 is 201 + 0.95 × 999.
    expect(edge?.p50Ms).toBeCloseTo(700.5, 6);
    expect(edge?.p95Ms).toBeCloseTo(201 + 0.95 * 999, 6);
  });

  it("is a query route of the API", () => {
    expect(QUERY_ROUTES).toContain("GET /api/service-graph");
  });
});

/** The steps of the plan of a statement, from `EXPLAIN QUERY PLAN` */
const planOf = (db: DatabaseSync, part: SqlPart): string[] =>
  db
    .prepare(`EXPLAIN QUERY PLAN ${part.sql}`)
    .all(...part.params)
    .map((row) => String(row["detail"]));

describe("the statement of the service graph", () => {
  it("reads the spans of the window one time from the window index, and only a parent outside the window with one step of the index on the trace", () => {
    const db = seeded().db;
    for (const window of [WINDOW, { ...WINDOW, untilMs: NOW }, { ...WINDOW, service: "api" }]) {
      const plan = planOf(db, serviceGraphQuery(window));
      // Each other step reads a table that the statement makes: the spans of the window, the calls and the edges.
      expect(plan.filter((step) => /^SCAN (spans|p)\b/.test(step))).toEqual([]);
      expect(plan.filter((step) => /^SEARCH spans USING INDEX spans_start\b/.test(step))).toHaveLength(1);
      // The parents in the window come from `win`, by an index of the statement: the cost does not grow with the store.
      expect(plan.filter((step) => /^SEARCH parent USING AUTOMATIC .*\(trace_id=\? AND span_id=\?\)/.test(step))).toHaveLength(1);
      expect(plan.filter((step) => step.startsWith("SEARCH "))).toHaveLength(3);
      expect(plan).toContain("SEARCH p USING INDEX spans_trace (trace_id=? AND span_id=?)");
      expect(plan).toContain("MATERIALIZE win");
      expect(plan).toContain("MATERIALIZE calls");
    }
  });

  it("gives at most the sample of each of the first `limit` edges, and `limit + 1` edges", () => {
    const db = seeded().db;
    const part = serviceGraphQuery({ ...WINDOW, limit: 1 });
    const rows = db.prepare(part.sql).all(...part.params);
    const of = (kind: string): string[] => rows.filter((row) => row["kind"] === kind).map((row) => `${String(row["client"])}>${String(row["server"])}`);
    expect(new Set(of("edge"))).toEqual(new Set(["web>api", "api>payments"]));
    // Only the first edge has a sample: web calls api 3 times in the window.
    expect(of("sample")).toEqual(["web>api", "web>api", "web>api"]);
    expect(new Set(of("node"))).toEqual(new Set(["web>null", "api>null", "payments>null"]));
  });
});

describe("the telemetry of the service graph", () => {
  it("gives each read of the store a CLIENT span in the trace of the request", async () => {
    const capture = captureTelemetry({ sdk: "external" });
    const telemetry = startNodeContext({ serviceName: "otel-sink", spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })], env: {} });
    const store = seeded();
    const request = <T>(name: string, work: () => T): T =>
      trace.getTracer("test").startActiveSpan(name, (span) => {
        try {
          return work();
        } finally {
          span.end();
        }
      });
    try {
      request("good", () => serviceGraph(store.db, WINDOW, NOW));
      const spans = await capture.spans();
      const childrenOf = (name: string) => {
        const parent = spans.find((span) => span.name === name)!.spanContext();
        return spans.filter((span) => span.spanContext().traceId === parent.traceId && span.spanContext().spanId !== parent.spanId);
      };
      const good = childrenOf("good");
      for (const span of good) {
        expect(span.kind).toBe(SpanKind.CLIENT);
        expect(span.attributes).toMatchObject({ "db.system.name": "sqlite", "db.namespace": "otel-sink" });
        expect(span.status.code).toBe(SpanStatusCode.UNSET);
      }
      expect(good.map((span) => span.attributes["db.operation.name"])).toEqual(["SELECT"]);
    } finally {
      await telemetry.shutdown();
    }
  });
});

describe("the migration of the index on the trace", () => {
  const folder = mkdtempSync(join(tmpdir(), "otel-sink-graph-"));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it("gives an old store the index on the trace and the span id, and keeps its rows", () => {
    const path = join(folder, "old.db");
    const old = openDatabase(path, { makeFolder: true });
    // The steps before the step of the index: the test stays on that step when the schema gets a new one.
    const step = MIGRATIONS.findIndex((sql) => typeof sql === "string" && sql.includes("spans (trace_id, span_id)"));
    migrate(old, MIGRATIONS.slice(0, step), { name: "otel-sink" });
    expect(old.prepare("SELECT name FROM pragma_index_info('spans_trace')").all()).toHaveLength(1);
    const insert = old.prepare(
      "INSERT INTO spans (trace_id, span_id, parent_id, service, name, kind, start_ns, end_ns, status, attributes, bytes) VALUES ('t1', ?, ?, ?, 'call', 2, ?, ?, 0, '{}', 100)",
    );
    insert.run("s1", null, "web", BigInt(T0 + 1000) * 1_000_000n, BigInt(T0 + 1500) * 1_000_000n);
    insert.run("s2", "s1", "api", BigInt(T0 + 1010) * 1_000_000n, BigInt(T0 + 1110) * 1_000_000n);
    old.close();

    const store = openStore(path);
    stores.push(store);
    const columns = store.db.prepare("SELECT name FROM pragma_index_info('spans_trace') ORDER BY seqno").all();
    expect(columns.map((row) => row["name"])).toEqual(["trace_id", "span_id"]);
    expect(serviceGraph(store.db, WINDOW, NOW).edges.map(({ client, server, calls, p50Ms }) => ({ client, server, calls, p50Ms }))).toEqual([
      { client: "web", server: "api", calls: 1, p50Ms: 100 },
    ]);
  });
});

describe("the window of the service graph", () => {
  it("refuses a window longer than the maximum, also a window with no end", () => {
    expect(serviceGraphWindowProblems({ sinceMs: NOW - MAX_SERVICE_GRAPH_MS, limit: 50 }, NOW)).toEqual([]);
    expect(serviceGraphWindowProblems({ sinceMs: NOW - MAX_SERVICE_GRAPH_MS - 1, limit: 50 }, NOW)).toHaveLength(1);
    expect(serviceGraphWindowProblems({ sinceMs: 0, limit: 50 }, NOW)).toHaveLength(1);
    expect(serviceGraphWindowProblems({ sinceMs: 0, limit: 50, untilMs: MAX_SERVICE_GRAPH_MS }, NOW)).toEqual([]);
    expect(serviceGraphWindowProblems({ sinceMs: 0, limit: 50, untilMs: MAX_SERVICE_GRAPH_MS + 1 }, NOW)).toHaveLength(1);
    // The problems of each window come first, and alone.
    expect(serviceGraphWindowProblems({ sinceMs: -1, limit: 50 }, NOW)).toEqual(["since must be a time in milliseconds from 0"]);
  });

  it("answers a long window with 400 on the route, and a window inside the maximum with the graph", async () => {
    const port = await freePort();
    const life = await declare({ port, probePort: await freePort(), profile: localDev, path: ":memory:", now: () => NOW }).run({ process: embeddedProcess() });
    const url = (path: string) => `http://127.0.0.1:${port}${path}`;
    try {
      const long = await fetch(url("/api/service-graph?since=0"));
      expect(long.status).toBe(400);
      expect(JSON.stringify(await long.json())).toContain("at most 24 hours");
      const short = await fetch(url(`/api/service-graph?since=${T0}`));
      expect(short.status).toBe(200);
      expect(await short.json()).toEqual({ sinceMs: T0, untilMs: NOW, nodes: [], edges: [], truncated: false });
    } finally {
      await life.shutdown("the test ended");
    }
  });
});
