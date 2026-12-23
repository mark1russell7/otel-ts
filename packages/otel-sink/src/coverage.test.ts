import { embeddedProcess, localDev } from "@mark1russell7/service";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { coverageWindowOf } from "./api.ts";
import {
  coverage,
  coverageWindowProblems,
  DEFAULT_COVERAGE_KEYS,
  MAX_COVERAGE_KEY_LENGTH,
  MAX_COVERAGE_KEYS,
  type CoverageView,
  type KeyCoverage,
} from "./coverage.ts";
import { freePort, logs as logExport, metrics, traces } from "./fixtures.test-util.ts";
import { declare } from "./index.ts";
import { logRows, pointRows, spanRows, type LogRow } from "./otlp.ts";
import { DEFAULT_RETENTION, type RetentionRules } from "./retention.ts";
import { openStore, type Store } from "./store.ts";

const T0 = 1_700_000_000_000;
const ALL = { sinceMs: 0, limit: 50 };
const KEEP_DEPLOYS: RetentionRules = { ...DEFAULT_RETENTION, events: [{ pattern: "deploy.*", maxAgeMs: 30 * 24 * 3_600_000, maxBytes: 1_000_000 }] };
const KEY_PROBLEM = `each key of keys must have from 1 to ${MAX_COVERAGE_KEY_LENGTH} characters, with no double quote, backslash or control character`;

/** The coverage of a key that `count` of `records` records carry */
const carried = (count: number, records: number): KeyCoverage => ({ count, share: count / records });

/**
 * A store with the records of three services. The service api has four spans, three logs, one event of an event rule
 * and two metric points. The service payments has one span, and the service web has one log.
 */
function seeded(): Store {
  const store = openStore(":memory:", { rules: KEEP_DEPLOYS });
  store.insert({
    spans: spanRows(
      traces([
        { trace: 1, span: 1, startMs: T0, durationMs: 900, attributes: { "enduser.id": "u1", "session.id": "s1", "request.id": "r1" } },
        { trace: 1, span: 2, parent: 1, startMs: T0 + 100, durationMs: 50, attributes: { "request.id": "r1" } },
        { trace: 1, span: 3, parent: 1, startMs: T0 + 200, durationMs: 700, service: "payments", attributes: { "request.id": "r1", "record.id": "order-7", "otel_ts.workspace.id": "w1", "client.address": "192.0.2.7" } },
        { trace: 2, span: 4, startMs: T0 + 2000, durationMs: 40 },
        { trace: 3, span: 5, startMs: T0 + 3000, durationMs: 1, attributes: { "enduser.id": "u2" } },
      ]),
    ),
    logs: [
      ...logRows(
        logExport([
          { timeMs: T0, severity: 9, body: "the order is paid", trace: 1, attributes: { "enduser.id": "u1", "request.id": "r1" } },
          { timeMs: T0 + 1, severity: 9, body: "a retry", trace: 1 },
          { timeMs: T0 + 2, severity: 9, body: "a job starts", attributes: { "session.id": "s1" } },
          { timeMs: T0 + 3, severity: 9, body: "the deploy is done", eventName: "deploy.done", attributes: { "enduser.id": "u9" } },
        ]),
      ),
      ...logRows(logExport([{ timeMs: T0 + 4, severity: 9, body: "a page opens", trace: 9 }], "web")),
    ],
    points: pointRows(metrics(T0)),
  });
  return store;
}

describe("coverage", () => {
  it("gives the count and the share of each default key, for each service and each signal", () => {
    const store = seeded();
    try {
      // The event of the rule is in its own table, and the logs of the answer count it.
      expect(Number(store.db.prepare("SELECT COUNT(*) AS events FROM events").get()?.["events"])).toBe(1);
      const rows = coverage(store.db, ALL);
      expect(rows).toEqual([
        {
          service: "api",
          signal: "spans",
          records: 4,
          keys: { "enduser.id": carried(2, 4), "session.id": carried(1, 4), "request.id": carried(2, 4), "record.id": carried(0, 4), "otel_ts.workspace.id": carried(0, 4), "client.address": carried(0, 4), trace_id: carried(4, 4) },
        },
        {
          service: "api",
          signal: "logs",
          records: 4,
          keys: { "enduser.id": carried(2, 4), "session.id": carried(1, 4), "request.id": carried(1, 4), "record.id": carried(0, 4), "otel_ts.workspace.id": carried(0, 4), "client.address": carried(0, 4), trace_id: carried(2, 4) },
        },
        // A metric point has no trace id in the store, thus the row has no entry for trace_id.
        {
          service: "api",
          signal: "metrics",
          records: 2,
          keys: { "enduser.id": carried(0, 2), "session.id": carried(0, 2), "request.id": carried(0, 2), "record.id": carried(0, 2), "otel_ts.workspace.id": carried(0, 2), "client.address": carried(0, 2) },
        },
        {
          service: "payments",
          signal: "spans",
          records: 1,
          keys: { "enduser.id": carried(0, 1), "session.id": carried(0, 1), "request.id": carried(1, 1), "record.id": carried(1, 1), "otel_ts.workspace.id": carried(1, 1), "client.address": carried(1, 1), trace_id: carried(1, 1) },
        },
        {
          service: "web",
          signal: "logs",
          records: 1,
          keys: { "enduser.id": carried(0, 1), "session.id": carried(0, 1), "request.id": carried(0, 1), "record.id": carried(0, 1), "otel_ts.workspace.id": carried(0, 1), "client.address": carried(0, 1), trace_id: carried(1, 1) },
        },
      ]);
      // The default keys are the common context keys of otel-ts and the trace id, in this order.
      expect(DEFAULT_COVERAGE_KEYS).toEqual(["enduser.id", "session.id", "request.id", "record.id", "otel_ts.workspace.id", "client.address", "trace_id"]);
      expect(Object.keys(rows[0]?.keys ?? {})).toEqual(DEFAULT_COVERAGE_KEYS);
    } finally {
      store.close();
    }
  });

  it("filters by the service", () => {
    const store = seeded();
    try {
      expect(coverage(store.db, { ...ALL, service: "payments" }).map((row) => [row.service, row.signal, row.records])).toEqual([["payments", "spans", 1]]);
      expect(coverage(store.db, { ...ALL, service: "web" }).map((row) => [row.service, row.signal, row.records])).toEqual([["web", "logs", 1]]);
      expect(coverage(store.db, { ...ALL, service: "api" }).map((row) => row.signal)).toEqual(["spans", "logs", "metrics"]);
      expect(coverage(store.db, { ...ALL, service: "none" })).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("measures the keys of the query, each key one time", () => {
    const store = seeded();
    try {
      const rows = coverage(store.db, { ...ALL, service: "api", keys: ["route", "http.response.status_code", "trace_id", "route"] });
      expect(rows.map((row) => row.keys)).toEqual([
        { route: carried(0, 4), "http.response.status_code": carried(4, 4), trace_id: carried(4, 4) },
        { route: carried(0, 4), "http.response.status_code": carried(0, 4), trace_id: carried(2, 4) },
        { route: carried(1, 2), "http.response.status_code": carried(0, 2) },
      ]);
      // With only the trace id, a row of the metrics has its records and no keys.
      expect(coverage(store.db, { ...ALL, service: "api", keys: ["trace_id"] })[2]).toEqual({ service: "api", signal: "metrics", records: 2, keys: {} });
    } finally {
      store.close();
    }
  });

  it("counts only the records of the window, and gives no rows for an empty window", () => {
    const store = seeded();
    try {
      expect(coverage(store.db, { ...ALL, sinceMs: T0 + 10_000 })).toEqual([]);
      expect(coverage(store.db, { ...ALL, sinceMs: T0 + 3000, untilMs: T0 + 3001, keys: ["enduser.id"] })).toEqual([
        { service: "api", signal: "spans", records: 1, keys: { "enduser.id": carried(1, 1) } },
      ]);
      // The end of the window is not in it: the log of the service web at T0 + 4 is out.
      expect(coverage(store.db, { ...ALL, sinceMs: T0 + 1, untilMs: T0 + 4, keys: ["trace_id"] })).toEqual([
        { service: "api", signal: "logs", records: 3, keys: { trace_id: carried(1, 3) } },
      ]);
    } finally {
      store.close();
    }
  });

  it("gives at most `limit` services of each signal, in the order of their names", () => {
    const store = seeded();
    try {
      expect(coverage(store.db, { ...ALL, limit: 1 }).map((row) => [row.service, row.signal])).toEqual([
        ["api", "spans"],
        ["api", "logs"],
        ["api", "metrics"],
      ]);
    } finally {
      store.close();
    }
  });

  it("does not count a key with the value null, and counts each other value", () => {
    const store = openStore(":memory:");
    try {
      const row = logRows(logExport([{ timeMs: T0, severity: 9, body: "a record" }]))[0] as LogRow;
      const withValue = (value: unknown): LogRow => ({ ...row, attributes: JSON.stringify({ "enduser.id": value }) });
      store.insert({ logs: [withValue(null), withValue(""), withValue(false), withValue(0), withValue("u1")] });
      expect(coverage(store.db, { ...ALL, keys: ["enduser.id"] })).toEqual([{ service: "api", signal: "logs", records: 5, keys: { "enduser.id": carried(4, 5) } }]);
    } finally {
      store.close();
    }
  });

  it("reads the rows of the window through an index on the time, and scans no table of a signal", () => {
    const store = seeded();
    try {
      // The spy records the SQL of each statement of the query. The plan of SQLite then tells how it reads the rows.
      const statements: string[] = [];
      const spy = new Proxy(store.db, {
        get(target, property) {
          const value: unknown = Reflect.get(target, property, target);
          if (typeof value !== "function") return value;
          return (...args: unknown[]): unknown => {
            if (property === "prepare") statements.push(String(args[0]));
            return Reflect.apply(value, target, args);
          };
        },
      });
      const planOf = (sql: string): string =>
        store.db
          .prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .all(...Array.from({ length: sql.split("?").length - 1 }, () => 0))
          .map((step) => String(step["detail"]))
          .join("\n");
      const plansOf = (service: string | undefined): string[] => {
        statements.length = 0;
        coverage(spy, { ...ALL, service });
        return statements.filter((sql) => sql.includes("carried")).map(planOf);
      };

      const [spans, logs, points] = plansOf(undefined);
      expect(spans).toMatch(/SEARCH spans USING INDEX spans_start /);
      expect(logs).toMatch(/SEARCH logs USING INDEX logs_time /);
      expect(points).toMatch(/SEARCH points USING INDEX points_time /);
      const [spansOfService, logsOfService, pointsOfService] = plansOf("api");
      expect(spansOfService).toMatch(/SEARCH spans USING INDEX spans_service_start /);
      expect(logsOfService).toMatch(/SEARCH logs USING INDEX logs_service_time /);
      expect(pointsOfService).toMatch(/SEARCH points USING INDEX points_time /);
      for (const plan of [spans, logs, points, spansOfService, logsOfService, pointsOfService]) expect(plan).not.toMatch(/SCAN (spans|logs|points)\b/);
    } finally {
      store.close();
    }
  });

  it("reads the keys from the query string and states the problems of bad ones", () => {
    expect(coverageWindowOf("/api/coverage", 0).keys).toBeUndefined();
    expect(coverageWindowOf("/api/coverage?keys=enduser.id,trace_id&keys=http.route", 0).keys).toEqual(["enduser.id", "trace_id", "http.route"]);
    expect(coverageWindowProblems(coverageWindowOf("/api/coverage?since=0", 0))).toEqual([]);
    expect(coverageWindowProblems(coverageWindowOf("/api/coverage?since=0&keys=enduser.id,trace_id", 0))).toEqual([]);
    expect(coverageWindowProblems(coverageWindowOf("/api/coverage?since=0&keys=", 0))).toEqual([KEY_PROBLEM]);
    expect(coverageWindowProblems(coverageWindowOf("/api/coverage?since=-1&limit=0&keys=a%22b", 0))).toEqual([
      "since must be a time in milliseconds from 0",
      "limit must be a whole number from 1 to 1000",
      KEY_PROBLEM,
    ]);
    for (const key of ["a\\b", "a\nb", "x".repeat(MAX_COVERAGE_KEY_LENGTH + 1)]) expect(coverageWindowProblems({ ...ALL, keys: [key] }), key).toEqual([KEY_PROBLEM]);
    expect(coverageWindowProblems({ ...ALL, keys: ["x".repeat(MAX_COVERAGE_KEY_LENGTH)] })).toEqual([]);
    const many = Array.from({ length: MAX_COVERAGE_KEYS + 1 }, (_, index) => `key.${String(index)}`);
    expect(coverageWindowProblems({ ...ALL, keys: many })).toEqual([`keys must have from 1 to ${MAX_COVERAGE_KEYS} keys`]);
    expect(coverageWindowProblems({ ...ALL, keys: many.slice(1) })).toEqual([]);
    expect(coverageWindowProblems({ ...ALL, keys: [] })).toEqual([`keys must have from 1 to ${MAX_COVERAGE_KEYS} keys`]);
  });
});

describe("GET /api/coverage", () => {
  const NOW = Date.UTC(2026, 11, 6, 12);
  let port = 0;
  let life: Awaited<ReturnType<ReturnType<typeof declare>["run"]>> | undefined;
  const url = (path: string): string => `http://127.0.0.1:${String(port)}${path}`;

  beforeAll(async () => {
    port = await freePort();
    life = await declare({ port, probePort: await freePort(), profile: localDev, path: ":memory:", now: () => NOW }).run({ process: embeddedProcess() });
    const post = (path: string, body: unknown) => fetch(url(path), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    // Two spans, two logs and two metric points of the last hour, and one span from before it
    await post(
      "/v1/traces",
      traces([
        { trace: 1, span: 1, startMs: NOW - 10_000, durationMs: 300, attributes: { "enduser.id": "u1" } },
        { trace: 1, span: 2, parent: 1, startMs: NOW - 9_900, durationMs: 100 },
        { trace: 2, span: 3, startMs: NOW - 2 * 3_600_000, durationMs: 100 },
      ]),
    );
    await post(
      "/v1/logs",
      logExport([
        { timeMs: NOW - 9_800, severity: 9, body: "the order is paid", trace: 1 },
        { timeMs: NOW - 9_700, severity: 9, body: "a job starts" },
      ]),
    );
    await post("/v1/metrics", metrics(NOW - 5_000));
  });

  afterAll(async () => {
    await life?.shutdown("the test ended");
  });

  it("gives the coverage of the default keys in the last hour", async () => {
    const response = await fetch(url("/api/coverage"));
    expect(response.status).toBe(200);
    const rows = (await response.json()) as CoverageView[];
    expect(rows.map((row) => [row.service, row.signal, row.records])).toEqual([
      ["api", "spans", 2],
      ["api", "logs", 2],
      ["api", "metrics", 2],
    ]);
    expect(rows[0]?.keys).toEqual({ "enduser.id": carried(1, 2), "session.id": carried(0, 2), "request.id": carried(0, 2), "record.id": carried(0, 2), "otel_ts.workspace.id": carried(0, 2), "client.address": carried(0, 2), trace_id: carried(2, 2) });
    expect(rows[1]?.keys["trace_id"]).toEqual(carried(1, 2));
    expect(Object.keys(rows[2]?.keys ?? {})).toEqual(["enduser.id", "session.id", "request.id", "record.id", "otel_ts.workspace.id", "client.address"]);
  });

  it("takes the window, the service and the keys of the query string", async () => {
    expect(await (await fetch(url("/api/coverage?since=0&service=api&keys=route,trace_id"))).json()).toEqual([
      { service: "api", signal: "spans", records: 3, keys: { route: carried(0, 3), trace_id: carried(3, 3) } },
      { service: "api", signal: "logs", records: 2, keys: { route: carried(0, 2), trace_id: carried(1, 2) } },
      { service: "api", signal: "metrics", records: 2, keys: { route: carried(1, 2) } },
    ]);
    expect(await (await fetch(url("/api/coverage?service=other"))).json()).toEqual([]);
  });

  it("refuses bad parameters with a list of the problems", async () => {
    const response = await fetch(url("/api/coverage?keys=a%22b"));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ problems: [KEY_PROBLEM] });
    for (const path of ["/api/coverage?since=10&until=5", "/api/coverage?limit=0", "/api/coverage?keys=", `/api/coverage?keys=${"k,".repeat(MAX_COVERAGE_KEYS)}k`]) {
      expect((await fetch(url(path))).status, path).toBe(400);
    }
  });
});
