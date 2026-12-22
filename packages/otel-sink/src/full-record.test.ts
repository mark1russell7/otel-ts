import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate, openDatabase } from "@mark1russell7/sqlite";
import { embeddedProcess, localDev } from "@mark1russell7/service";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { freePort, nanos, spanId, traceId, traces } from "./fixtures.test-util.ts";
import { declare } from "./index.ts";
import type { LogqlLogs } from "./logql.ts";
import { logRows, pointRows, spanRows, type KeyValue, type LogsExport, type MetricsExport, type TracesExport } from "./otlp.ts";
import { logs as readLogs, points, slowest, trace, type LogView, type PointView, type SpanView, type TraceDetail } from "./query.ts";
import { DEFAULT_RETENTION } from "./retention.ts";
import { MIGRATIONS, openStore, type Store } from "./store.ts";

const NOW = Date.UTC(2026, 11, 6, 12);
const DAY = 24 * 60 * 60 * 1000;

const kv = (attributes: Record<string, string | number>): KeyValue[] =>
  Object.entries(attributes).map(([key, value]) => ({ key, value: typeof value === "number" ? { intValue: String(value) } : { stringValue: value } }));

/** The resource of the service api, as an SDK of Node gives it */
const API = {
  "service.name": "api",
  "service.version": "1.4.2",
  "service.instance.id": "0b6c3d0e-4f7a-4c55-9d1e-6f1e2a3b4c5d",
  "host.name": "build-7",
  "process.pid": 4242,
  "process.runtime.name": "nodejs",
  "process.runtime.version": "24.11.0",
  "deployment.environment.name": "dev",
  "telemetry.sdk.name": "opentelemetry",
  "telemetry.sdk.language": "nodejs",
  "telemetry.sdk.version": "3.1.1",
};
const WORKER = { "service.name": "worker", "service.version": "0.9.0", "host.name": "build-7" };
const HIDDEN = { "service.name": "hidden-voice", "host.name": "voice-1" };
const HTTP_SCOPE = { name: "@opentelemetry/instrumentation-http", version: "0.301.2" };

/**
 * The traces of the fixture: the trace 0xa of api (a root span and a failed child with an exception event), the trace
 * 0xb of worker (one span with two links into the trace 0xa), and the trace 0xc of the hidden service hidden-voice.
 */
const fullTraces: TracesExport = {
  resourceSpans: [
    {
      resource: { attributes: kv(API) },
      scopeSpans: [
        {
          scope: HTTP_SCOPE,
          spans: [
            { traceId: traceId(0xa), spanId: spanId(1), name: "GET /checkout", kind: 2, startTimeUnixNano: nanos(NOW - 1000), endTimeUnixNano: nanos(NOW - 600) },
            {
              traceId: traceId(0xa),
              spanId: spanId(2),
              parentSpanId: spanId(1),
              name: "charge",
              kind: 3,
              startTimeUnixNano: nanos(NOW - 900),
              endTimeUnixNano: nanos(NOW - 700),
              status: { code: 2, message: "card declined" },
              events: [
                {
                  timeUnixNano: `${nanos(NOW - 800).slice(0, -3)}500`,
                  name: "exception",
                  attributes: kv({ "exception.type": "CardError", "exception.message": "card declined" }),
                },
              ],
            },
          ],
        },
      ],
    },
    {
      resource: { attributes: kv(WORKER) },
      scopeSpans: [
        {
          scope: { name: "worker-jobs" },
          spans: [
            {
              traceId: traceId(0xb),
              spanId: spanId(3),
              name: "process batch",
              startTimeUnixNano: nanos(NOW - 500),
              endTimeUnixNano: nanos(NOW - 50),
              links: [
                { traceId: traceId(0xa), spanId: spanId(1), attributes: kv({ "link.kind": "follows" }) },
                { traceId: traceId(0xa), spanId: spanId(2) },
                // a link without a span id links to nothing: it has no row
                { traceId: traceId(0xa) },
              ],
            },
          ],
        },
      ],
    },
    {
      resource: { attributes: kv(HIDDEN) },
      scopeSpans: [{ spans: [{ traceId: traceId(0xc), spanId: spanId(4), name: "call", startTimeUnixNano: nanos(NOW - 400), endTimeUnixNano: nanos(NOW - 300) }] }],
    },
  ],
};

const fullLogs: LogsExport = {
  resourceLogs: [
    {
      // the same attributes in another order: the same resource
      resource: { attributes: kv(API).reverse() },
      scopeLogs: [
        {
          scope: { name: "checkout", version: "1.4.2" },
          logRecords: [{ timeUnixNano: nanos(NOW - 800), severityNumber: 17, body: { stringValue: "the charge failed" }, traceId: traceId(0xa), spanId: spanId(2) }],
        },
      ],
    },
    {
      resource: { attributes: kv(HIDDEN) },
      scopeLogs: [{ logRecords: [{ timeUnixNano: nanos(NOW - 350), severityNumber: 9, body: { stringValue: "a call" } }] }],
    },
  ],
};

const fullMetrics: MetricsExport = {
  resourceMetrics: [
    {
      resource: { attributes: kv(API) },
      scopeMetrics: [{ scope: HTTP_SCOPE, metrics: [{ name: "http.server.requests", sum: { dataPoints: [{ timeUnixNano: nanos(NOW - 200), asInt: "3" }] } }] }],
    },
    {
      resource: { attributes: kv(HIDDEN) },
      scopeMetrics: [{ metrics: [{ name: "http.server.requests", sum: { dataPoints: [{ timeUnixNano: nanos(NOW - 250), asInt: "1" }] } }] }],
    },
  ],
};

const count = (store: Store, sql: string): number => Number(store.db.prepare(sql).get()?.["n"]);

describe("the full record through the receiver and the read routes", () => {
  let port = 0;
  let life: Awaited<ReturnType<ReturnType<typeof declare>["run"]>> | undefined;
  const get = async <T,>(path: string): Promise<T> => {
    const response = await fetch(`http://127.0.0.1:${String(port)}${path}`);
    expect(response.status, path).toBe(200);
    return (await response.json()) as T;
  };

  beforeAll(async () => {
    port = await freePort();
    life = await declare({ port, probePort: await freePort(), profile: localDev, path: ":memory:", now: () => NOW }).run({ process: embeddedProcess() });
    for (const [path, body] of [
      ["/v1/traces", fullTraces],
      ["/v1/logs", fullLogs],
      ["/v1/metrics", fullMetrics],
    ] as const) {
      const sent = await fetch(`http://127.0.0.1:${String(port)}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect(sent.status, path).toBe(200);
    }
  });

  afterAll(async () => {
    await life?.shutdown("the test ended");
  });

  it("gives each span of a trace its resource, its scope, its status message and its events, and the links into the trace", async () => {
    const one = await get<TraceDetail>(`/api/trace?id=${traceId(0xa)}`);
    const [root, charge] = one.spans;
    expect(root?.resource).toEqual(API);
    expect(root?.scope).toEqual(HTTP_SCOPE);
    expect([root?.statusMessage, root?.events, root?.links]).toEqual([null, [], []]);
    expect(charge?.statusMessage).toBe("card declined");
    expect(charge?.events).toEqual([{ timeMs: NOW - 800 + 0.0005, name: "exception", attributes: { "exception.type": "CardError", "exception.message": "card declined" } }]);
    // the log of the trace has the same resource, and its own scope
    expect(one.logs.map((log) => [log.body, log.resource, log.scope])).toEqual([["the charge failed", API, { name: "checkout", version: "1.4.2" }]]);
    // who links to this trace: the span of worker, to each of the two spans
    expect(one.linkedBy).toEqual([
      { traceId: traceId(0xb), spanId: spanId(3), linkedSpanId: spanId(1), attributes: { "link.kind": "follows" } },
      { traceId: traceId(0xb), spanId: spanId(3), linkedSpanId: spanId(2), attributes: {} },
    ]);
  });

  it("gives the links of a span, and the trace of a link opens with GET /api/trace", async () => {
    const batch = await get<TraceDetail>(`/api/trace?id=${traceId(0xb)}`);
    const [span] = batch.spans;
    expect(span?.resource).toEqual(WORKER);
    expect(span?.scope).toEqual({ name: "worker-jobs", version: null });
    expect(span?.links).toEqual([
      { traceId: traceId(0xa), spanId: spanId(1), attributes: { "link.kind": "follows" } },
      { traceId: traceId(0xa), spanId: spanId(2), attributes: {} },
    ]);
    expect(batch.linkedBy).toEqual([]);
    const target = await get<TraceDetail>(`/api/trace?id=${span?.links[0]?.traceId ?? ""}`);
    expect(target.spans.map((one) => one.spanId)).toContain(span?.links[0]?.spanId);
  });

  it("gives the slowest spans and the errors with their resources and links", async () => {
    const slow = await get<SpanView[]>("/api/slowest?since=0");
    expect(slow.map((span) => [span.name, span.resource?.["service.name"], span.links.length])).toEqual([
      ["process batch", "worker", 2],
      ["GET /checkout", "api", 0],
      ["charge", "api", 0],
      ["call", "hidden-voice", 0],
    ]);
    const failed = await get<{ spans: SpanView[]; logs: LogView[] }>("/api/errors?since=0");
    expect(failed.spans.map((span) => [span.name, span.statusMessage, span.events.length, span.resource?.["service.version"]])).toEqual([["charge", "card declined", 1, "1.4.2"]]);
    expect(failed.logs.map((log) => log.resource?.["host.name"])).toEqual(["build-7"]);
  });

  it("gives the log records, the LogQL records and the metric points with their resources", async () => {
    const records = await get<LogView[]>("/api/logs?since=0");
    expect(records.map((log) => [log.body, log.resource?.["service.name"]])).toEqual([
      ["a call", "hidden-voice"],
      ["the charge failed", "api"],
    ]);
    const logql = await get<LogqlLogs>(`/api/logql?since=0&query=${encodeURIComponent('{service="api"}')}`);
    expect(logql.records.map((log) => [log.body, log.resource?.["process.pid"], log.scope?.name])).toEqual([["the charge failed", 4242, "checkout"]]);
    const found = await get<PointView[]>("/api/points?since=0&name=http.*");
    expect(found.map((point) => [point.service, point.value, point.resource?.["telemetry.sdk.version"] ?? null, point.scope])).toEqual([
      ["api", 3, "3.1.1", HTTP_SCOPE],
      ["hidden-voice", 1, null, null],
    ]);
  });

  it("gives a read with a service filter only the resources of that service, not the resource of a hidden service", async () => {
    // The routes have no guest cut: a consumer cuts the hidden services with the filter. The resource must not leak past it.
    for (const path of ["/api/slowest?since=0&service=api", "/api/logs?since=0&service=api", "/api/points?since=0&name=*&service=api", "/api/errors?since=0&service=api"]) {
      const answer = await get<unknown>(path);
      const text = JSON.stringify(answer);
      expect(text, path).not.toContain("hidden-voice");
      expect(text, path).not.toContain("voice-1");
      expect(text, path).toContain('"service.version":"1.4.2"');
    }
  });
});

describe("the resources and the scopes in the store", () => {
  it("keep each resource once, by the hash of its canonical attributes, across the signals and the exports", () => {
    const store = openStore(":memory:");
    try {
      store.insert({ spans: spanRows(fullTraces), logs: logRows(fullLogs), points: pointRows(fullMetrics) });
      store.insert({ spans: spanRows(fullTraces) });
      // api, worker and hidden-voice: the order of the attributes of the logs does not make a new resource
      expect(count(store, "SELECT COUNT(*) AS n FROM resources")).toBe(3);
      expect(count(store, "SELECT COUNT(*) AS n FROM scopes")).toBe(3);
      // the count of the rows of each resource is the count of its rows in the four tables
      const refs = store.db.prepare("SELECT json_extract(attributes, '$.\"service.name\"') AS service, refs FROM resources ORDER BY service").all();
      expect(refs.map((row) => [row["service"], row["refs"]])).toEqual([
        ["api", 2 * 2 + 1 + 1],
        ["hidden-voice", 2 + 1 + 1],
        ["worker", 2],
      ]);
      // a retry adds the span again, but not its links again
      expect(count(store, "SELECT COUNT(*) AS n FROM span_links")).toBe(2);
    } finally {
      store.close();
    }
  });

  it("count 16 bytes for the ids of a row, not the bytes of its resource", () => {
    const store = openStore(":memory:");
    try {
      const rows = spanRows(fullTraces);
      const root = rows[0]!;
      store.insert({ spans: [root, { ...root, resource: null, scope: null }] });
      const bytes = store.db.prepare("SELECT bytes FROM spans ORDER BY rowid").all().map((row) => Number(row["bytes"]));
      expect(bytes[0]! - bytes[1]!).toBe(16);
      expect(root.resource?.attributes.length).toBeGreaterThan(200);
    } finally {
      store.close();
    }
  });

  it("read the links of a page with one lookup in the index of each key", () => {
    const store = openStore(":memory:");
    try {
      store.insert({ spans: spanRows(fullTraces) });
      const plan = store.db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT l.trace_id FROM json_each(?) k CROSS JOIN span_links l
           ON l.trace_id = json_extract(k.value, '$[0]') AND l.span_id = json_extract(k.value, '$[1]')`,
        )
        .all("[]")
        .map((row) => String(row["detail"]));
      expect(plan.join("\n")).toMatch(/SEARCH l USING (COVERING )?INDEX span_links_span \(trace_id=\? AND span_id=\?\)/);
      const reverse = store.db.prepare("EXPLAIN QUERY PLAN SELECT trace_id FROM span_links WHERE linked_trace_id = ?").all("x").map((row) => String(row["detail"]));
      expect(reverse.join("\n")).toMatch(/INDEX span_links_linked/);
    } finally {
      store.close();
    }
  });
});

describe("the retention of the full record", () => {
  it("deletes the links of a pruned span, and the resources and the scopes that no row uses", () => {
    const store = openStore(":memory:");
    try {
      const old = NOW - DEFAULT_RETENTION.spans.maxAgeMs - DAY;
      const shift = (body: TracesExport, ms: number): TracesExport => JSON.parse(JSON.stringify(body).replace(/"(\d{19})"/g, (_, ns: string) => `"${String(BigInt(ns) + BigInt(ms) * 1_000_000n)}"`)) as TracesExport;
      store.insert({ spans: spanRows(shift(fullTraces, old - NOW)) });
      store.insert({ spans: spanRows(traces([{ trace: 0xd, span: 9, startMs: NOW, durationMs: 1 }])), points: pointRows(fullMetrics) });
      expect(count(store, "SELECT COUNT(*) AS n FROM span_links")).toBe(2);
      store.prune(NOW);
      expect(count(store, "SELECT COUNT(*) AS n FROM spans")).toBe(1);
      expect(count(store, "SELECT COUNT(*) AS n FROM span_links")).toBe(0);
      // worker had only old spans. api and hidden-voice keep their metric points, and the span of the fixture traces() has a resource of its own.
      const services = store.db.prepare("SELECT json_extract(attributes, '$.\"service.name\"') AS service, refs FROM resources ORDER BY service").all();
      expect(services.map((row) => [row["service"], row["refs"]])).toEqual([
        ["api", 1],
        ["api", 1],
        ["hidden-voice", 1],
      ]);
      expect(store.db.prepare("SELECT name FROM scopes ORDER BY name").all().map((row) => row["name"])).toEqual([HTTP_SCOPE.name]);
    } finally {
      store.close();
    }
  });

  it("keeps the links of a span while a copy of it from a retried export stays", () => {
    const store = openStore(":memory:");
    try {
      const batch = spanRows(fullTraces).filter((row) => row.name === "process batch");
      store.insert({ spans: batch });
      store.insert({ spans: batch });
      store.db.exec(`DELETE FROM spans WHERE rowid = (SELECT MIN(rowid) FROM spans)`);
      expect(count(store, "SELECT COUNT(*) AS n FROM span_links")).toBe(2);
      store.db.exec("DELETE FROM spans");
      expect(count(store, "SELECT COUNT(*) AS n FROM span_links")).toBe(0);
    } finally {
      store.close();
    }
  });

  it("flags only the rows that came with links, and runs the trigger of the links only for them", () => {
    const store = openStore(":memory:");
    try {
      const rows = spanRows(fullTraces);
      store.insert({ spans: [...rows, { ...rows[0]!, spanId: "00000000000000ff", links: [] }] });
      const flagged = store.db.prepare("SELECT name FROM spans WHERE linked ORDER BY rowid").all().map((row) => row["name"]);
      expect(flagged).toEqual(rows.filter((row) => (row.links?.length ?? 0) > 0).map((row) => row.name));
      expect(flagged.length).toBeGreaterThan(0);
      // The flag alone decides: a row with no flag does not look for links, so this link stays.
      store.db.exec("INSERT INTO span_links SELECT trace_id, span_id, 'aa', 'bb', '{}' FROM spans WHERE span_id = '00000000000000ff'");
      store.db.exec("DELETE FROM spans");
      expect(count(store, "SELECT COUNT(*) AS n FROM span_links")).toBe(1);
    } finally {
      store.close();
    }
  });

  it.each([
    ["first", [0, 1]],
    ["last", [1, 0]],
  ] as const)("leaves no link behind when the copy with links goes %s", (_, order) => {
    const store = openStore(":memory:");
    try {
      const linked = spanRows(fullTraces).find((row) => row.name === "process batch")!;
      store.insert({ spans: [linked, { ...linked, links: undefined }] });
      const ids = store.db.prepare("SELECT rowid AS id FROM spans ORDER BY rowid").all().map((row) => Number(row["id"]));
      for (const index of order) {
        // The links stay as long as the copy that came with them stays.
        expect(count(store, "SELECT COUNT(*) AS n FROM span_links")).toBe(count(store, "SELECT 2 * COUNT(*) AS n FROM spans WHERE linked"));
        store.db.prepare("DELETE FROM spans WHERE rowid = ?").run(ids[index]!);
      }
      expect(count(store, "SELECT COUNT(*) AS n FROM span_links")).toBe(0);
    } finally {
      store.close();
    }
  });

  it("flags the spans with links of a file from before the flag, each copy of them", () => {
    const folder = mkdtempSync(join(tmpdir(), "otel-sink-links-"));
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    const path = join(folder, "old.db");
    const old = openDatabase(path, { makeFolder: true });
    // The first 11 steps: the flag is the step 12.
    migrate(old, MIGRATIONS.slice(0, 11), { name: "otel-sink" });
    expect(old.prepare("SELECT name FROM pragma_table_info('spans') WHERE name = 'linked'").all()).toEqual([]);
    const insert = old.prepare("INSERT INTO spans (trace_id, span_id, service, name, start_ns, end_ns, status, attributes, bytes) VALUES (?, ?, 'api', ?, 1, 2, 0, '{}', 100)");
    insert.run("t1", "s1", "linked");
    insert.run("t1", "s1", "linked copy");
    insert.run("t1", "s2", "other span");
    insert.run("t2", "s1", "other trace");
    old.exec("INSERT INTO span_links VALUES ('t1', 's1', 't9', 's9', '{}'), ('t1', 's1', 't9', 's8', '{}')");
    old.close();

    const store = openStore(path);
    try {
      expect(store.db.prepare("SELECT name FROM spans WHERE linked ORDER BY rowid").all().map((row) => row["name"])).toEqual(["linked", "linked copy"]);
      expect(count(store, "SELECT rows AS n FROM sizes WHERE signal = 'spans'")).toBe(4);
      store.db.exec("DELETE FROM spans WHERE name = 'linked'");
      expect(count(store, "SELECT COUNT(*) AS n FROM span_links")).toBe(2);
      store.db.exec("DELETE FROM spans WHERE name = 'linked copy'");
      expect(count(store, "SELECT COUNT(*) AS n FROM span_links")).toBe(0);
    } finally {
      store.close();
    }
  });
});

describe("the migration from a store before the full record", () => {
  const folder = mkdtempSync(join(tmpdir(), "otel-sink-full-"));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it("keeps the old rows with no resource, no scope, no events and no links, and takes the full record after it", () => {
    const path = join(folder, "old.db");
    const old = openDatabase(path, { makeFolder: true });
    old.exec("PRAGMA auto_vacuum = INCREMENTAL");
    migrate(old, MIGRATIONS.slice(0, 2), { name: "otel-sink" });
    old.prepare("INSERT INTO spans (trace_id, span_id, parent_id, service, name, kind, start_ns, end_ns, status, attributes, bytes) VALUES (?, ?, NULL, 'api', 'GET /old', 2, ?, ?, 2, '{}', 100)").run(
      traceId(0xe),
      spanId(1),
      BigInt(NOW - 100) * 1_000_000n,
      BigInt(NOW - 50) * 1_000_000n,
    );
    old.prepare("INSERT INTO logs (time_ns, service, severity, body, trace_id, span_id, attributes, bytes, event_name) VALUES (?, 'api', 17, 'old', ?, NULL, '{}', 50, NULL)").run(
      BigInt(NOW - 90) * 1_000_000n,
      traceId(0xe),
    );
    old.prepare("INSERT INTO points (time_ns, service, metric, attributes, value, histogram, bytes) VALUES (?, 'api', 'old.count', '{}', 1, NULL, 40)").run(BigInt(NOW - 80) * 1_000_000n);
    old.close();

    const store = openStore(path);
    try {
      const window = { sinceMs: NOW - DAY, limit: 10 };
      const [span] = trace(store.db, traceId(0xe)).spans;
      expect([span?.name, span?.resource, span?.scope, span?.statusMessage, span?.events, span?.links]).toEqual(["GET /old", null, null, null, [], []]);
      expect(readLogs(store.db, window).map((log) => [log.body, log.resource, log.scope])).toEqual([["old", null, null]]);
      expect(points(store.db, { ...window, name: "old.*" }).map((point) => [point.metric, point.resource])).toEqual([["old.count", null]]);
      store.insert({ spans: spanRows(fullTraces), logs: logRows(fullLogs) });
      expect(slowest(store.db, { ...window, service: "api" }).map((one) => [one.name, one.resource?.["service.name"] ?? null])).toEqual([
        ["GET /checkout", "api"],
        ["charge", "api"],
        ["GET /old", null],
      ]);
      // a prune of the old rows changes no count of a resource
      store.prune(NOW + 30 * DAY);
      expect(count(store, "SELECT COUNT(*) AS n FROM resources")).toBe(0);
      expect(count(store, "SELECT COUNT(*) AS n FROM spans")).toBe(0);
    } finally {
      store.close();
    }
  });
});
