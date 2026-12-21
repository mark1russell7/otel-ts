import { describe, expect, it } from "vitest";
import { errorWindowOf, nameWindowOf, traceWindowOf, logWindowOf } from "./api.ts";
import { logs as logExport, metrics, spanId, traces, traceId } from "./fixtures.test-util.ts";
import { logRows, pointRows, spanRows } from "./otlp.ts";
import { errors, errorWindowProblems, logs, logWindowProblems, MAX_ENDUSER, MAX_TEXT, names, namesQuery, nameWindowProblems, newestTraceIds, traceSearch, traceWalk, traceWindowProblems } from "./query.ts";
import { openStore, type Store } from "./store.ts";

const T0 = 1_700_000_000_000;
const ALL = { sinceMs: 0, limit: 50 };

/** A store with three traces: a slow checkout over two services, a failed login and a fast health check. */
function seeded(): Store {
  const store = openStore(":memory:");
  store.insert({
    spans: spanRows(
      traces([
        { trace: 1, span: 1, name: "POST /checkout", startMs: T0, durationMs: 900 },
        { trace: 1, span: 2, parent: 1, name: "charge", startMs: T0 + 100, durationMs: 700, service: "payments" },
        { trace: 2, span: 3, name: "POST /login", startMs: T0 + 2000, durationMs: 40, error: true },
        { trace: 3, span: 4, name: "GET /health", startMs: T0 + 3000, durationMs: 1 },
      ]),
    ),
    logs: logRows(
      logExport([
        { timeMs: T0, severity: 9, body: "Card accepted: 100% of 5_000" },
        { timeMs: T0 + 1, severity: 17, body: "card DECLINED for order 7" },
        { timeMs: T0 + 2, severity: 9, body: "a path C:\\tmp\\x", eventName: "deploy.done" },
      ]),
    ),
    points: pointRows(metrics(T0)),
  });
  return store;
}

describe("traceSearch", () => {
  it("gives each trace with a matching span, the newest first, with its root span and the counts of all its spans", () => {
    const store = seeded();
    try {
      const all = traceSearch(store.db, ALL);
      expect(all.map((t) => t.traceId)).toEqual([traceId(3), traceId(2), traceId(1)]);
      expect(all[2]).toEqual({
        traceId: traceId(1),
        service: "api",
        name: "POST /checkout",
        startMs: T0,
        durationMs: 900,
        spans: 2,
        failed: 0,
        services: ["api", "payments"],
        endusers: [],
      });
    } finally {
      store.close();
    }
  });

  it("matches a child span, and still gives the root span and all the spans of its trace", () => {
    const store = seeded();
    try {
      const found = traceSearch(store.db, { ...ALL, service: "payments", name: "char*", minMs: 700 });
      expect(found.map((t) => [t.name, t.spans, t.services])).toEqual([["POST /checkout", 2, ["api", "payments"]]]);
      expect(traceSearch(store.db, { ...ALL, service: "payments", minMs: 700.5 })).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("filters by the status, by the end of the window and by the limit", () => {
    const store = seeded();
    try {
      expect(traceSearch(store.db, { ...ALL, status: 2 }).map((t) => [t.name, t.failed])).toEqual([["POST /login", 1]]);
      expect(traceSearch(store.db, { ...ALL, untilMs: T0 + 2000 }).map((t) => t.name)).toEqual(["POST /checkout"]);
      expect(traceSearch(store.db, { ...ALL, limit: 1 }).map((t) => t.name)).toEqual(["GET /health"]);
      // A name is one name or a prefix: the characters of GLOB are literal.
      expect(traceSearch(store.db, { ...ALL, name: "POST /*" })).toHaveLength(2);
      expect(traceSearch(store.db, { ...ALL, name: "POST /?ogin" })).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("reads its filters from the query string and states the problems of bad ones", () => {
    expect(traceWindowOf("/api/traces?name=GET%20*&minMs=2.5&status=2&since=0", 0)).toMatchObject({ name: "GET *", minMs: 2.5, status: 2, sinceMs: 0 });
    const empty = traceWindowOf("/api/traces?name=&minMs=&status=", 1000);
    expect([empty.name, empty.minMs, empty.status]).toEqual([undefined, undefined, undefined]);
    expect(traceWindowProblems(traceWindowOf("/api/traces?since=0", 0))).toEqual([]);
    expect(traceWindowProblems(traceWindowOf("/api/traces?since=0&name=a*b&minMs=-1&status=3", 0))).toEqual([
      "name must be a span name, or a prefix with a last *",
      "minMs must be a duration in milliseconds from 0",
      "status must be a status code of OTLP: 0, 1 or 2",
    ]);
  });
});

/**
 * A store with the records of two persons. The page spans of ana and bo carry the person in their resource, as the spans
 * of a page that a site sends for its reader. A server span carries the person in its attributes, as the context keys give it.
 */
function people(): Store {
  const store = openStore(":memory:");
  store.insert({
    spans: spanRows(
      traces([
        { trace: 11, span: 11, name: "files.put", startMs: T0, durationMs: 5, error: true, service: "pages", resource: { "enduser.id": "ana", "enduser.source": "tailnet" } },
        { trace: 12, span: 12, name: "files.put", startMs: T0 + 10, durationMs: 5, error: true, service: "pages", resource: { "enduser.id": "bo", "enduser.source": "tailnet" } },
        { trace: 12, span: 13, parent: 12, name: "store.put", startMs: T0 + 11, durationMs: 2, error: true, attributes: { "enduser.id": "bo" } },
        { trace: 13, span: 14, name: "GET /health", startMs: T0 + 20, durationMs: 1, error: true },
      ]),
    ),
    logs: logRows(
      logExport([
        { timeMs: T0 + 1, severity: 17, body: "too many files", attributes: { "enduser.id": "ana" } },
        { timeMs: T0 + 2, severity: 17, body: "disk full" },
      ]),
    ),
  });
  return store;
}

describe("the person filter", () => {
  it("gives only the error spans and the error logs of one person, from the resource or from the attributes", () => {
    const store = people();
    try {
      const all = errors(store.db, ALL);
      expect([all.spans.length, all.logs.length]).toEqual([4, 2]);
      const ana = errors(store.db, { ...ALL, enduser: "ana" });
      expect(ana.spans.map((span) => [span.name, span.resource?.["enduser.id"], span.resource?.["enduser.source"]])).toEqual([["files.put", "ana", "tailnet"]]);
      expect(ana.logs.map((log) => log.body)).toEqual(["too many files"]);
      const bo = errors(store.db, { ...ALL, enduser: "bo" });
      expect(bo.spans.map((span) => span.spanId)).toEqual([spanId(13), spanId(12)]);
      expect(bo.logs).toEqual([]);
      expect(errors(store.db, { ...ALL, enduser: "nobody" })).toEqual({ spans: [], logs: [] });
    } finally {
      store.close();
    }
  });

  it("gives the persons of each trace, and finds the traces of one person", () => {
    const store = people();
    try {
      expect(traceSearch(store.db, ALL).map((t) => [parseInt(t.traceId, 16), t.endusers])).toEqual([
        [13, []],
        [12, ["bo"]],
        [11, ["ana"]],
      ]);
      expect(traceSearch(store.db, { ...ALL, enduser: "bo", status: 2 }).map((t) => [parseInt(t.traceId, 16), t.spans])).toEqual([[12, 2]]);
      expect(traceSearch(store.db, { ...ALL, enduser: "ana", name: "store.*" })).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("reads the person from the query string and refuses an empty or a long person", () => {
    expect(errorWindowOf("/api/errors?enduser=ana%40x&since=0", 0)).toMatchObject({ enduser: "ana@x", sinceMs: 0 });
    expect(errorWindowOf("/api/errors?enduser=", 0).enduser).toBeUndefined();
    expect(traceWindowOf("/api/traces?enduser=bo", 0).enduser).toBe("bo");
    expect(errorWindowProblems({ ...ALL, enduser: "" })).toEqual([`enduser must have from 1 to ${MAX_ENDUSER} characters`]);
    expect(errorWindowProblems({ ...ALL, enduser: "x".repeat(MAX_ENDUSER + 1) })).toHaveLength(1);
    expect(traceWindowProblems({ ...ALL, enduser: "x".repeat(MAX_ENDUSER + 1) })).toHaveLength(1);
    expect(errorWindowProblems({ ...ALL, enduser: "x".repeat(MAX_ENDUSER) })).toEqual([]);
  });
});

describe("the text of a log search", () => {
  it("gives the records whose body contains the text, with no case for A to Z", () => {
    const store = seeded();
    try {
      expect(logs(store.db, { ...ALL, text: "card" }).map((l) => l.body)).toEqual(["card DECLINED for order 7", "Card accepted: 100% of 5_000"]);
      expect(logs(store.db, { ...ALL, text: "declined", severity: 17 })).toHaveLength(1);
      expect(logs(store.db, { ...ALL, text: "declined", severity: 18 })).toHaveLength(0);
    } finally {
      store.close();
    }
  });

  it("takes each character of LIKE as a literal: %, _ and the escape character", () => {
    const store = seeded();
    try {
      expect(logs(store.db, { ...ALL, text: "100%" })).toHaveLength(1);
      expect(logs(store.db, { ...ALL, text: "5_0" })).toHaveLength(1);
      expect(logs(store.db, { ...ALL, text: "5%0" })).toHaveLength(0);
      expect(logs(store.db, { ...ALL, text: "C:\\tmp" })).toHaveLength(1);
      expect(logs(store.db, { ...ALL, text: "_" }).map((l) => l.body)).toEqual(["Card accepted: 100% of 5_000"]);
    } finally {
      store.close();
    }
  });

  it("reads the text from the query string and refuses an empty or a long text", () => {
    expect(logWindowOf("/api/logs?text=a%20b", 0).text).toBe("a b");
    expect(logWindowOf("/api/logs", 0).text).toBeUndefined();
    expect(logWindowProblems({ ...ALL, text: "" })).toEqual([`text must have from 1 to ${MAX_TEXT} characters`]);
    expect(logWindowProblems({ ...ALL, text: "x".repeat(MAX_TEXT + 1) })).toHaveLength(1);
    expect(logWindowProblems({ ...ALL, text: "x".repeat(MAX_TEXT) })).toEqual([]);
  });
});

describe("names", () => {
  it("gives the names of the metrics, the spans and the events, in the order of the names", () => {
    const store = seeded();
    try {
      const metricNames = names(store.db, { ...ALL, signal: "metrics" });
      expect(metricNames.length).toBeGreaterThan(0);
      expect(metricNames.map((n) => n.name)).toEqual([...metricNames.map((n) => n.name)].sort());
      const spans = names(store.db, { ...ALL, signal: "spans" });
      expect(spans.map((n) => n.name)).toEqual(["GET /health", "POST /checkout", "POST /login", "charge"]);
      expect(spans.find((n) => n.name === "charge")).toEqual({ name: "charge", count: 1, lastMs: T0 + 100, services: ["payments"] });
      expect(names(store.db, { ...ALL, signal: "events" }).map((n) => [n.name, n.count])).toEqual([["deploy.done", 1]]);
      expect(names(store.db, { ...ALL, signal: "spans", service: "payments" }).map((n) => n.name)).toEqual(["charge"]);
      expect(names(store.db, { ...ALL, signal: "spans", sinceMs: T0 + 2500 }).map((n) => n.name)).toEqual(["GET /health"]);
    } finally {
      store.close();
    }
  });

  it("gives the unit of each metric, and no unit for a metric with no unit, a span or an event", () => {
    const store = seeded();
    try {
      store.insert({
        points: pointRows({
          resourceMetrics: [
            {
              resource: { attributes: [{ key: "service.name", value: { stringValue: "api" } }] },
              scopeMetrics: [{ metrics: [{ name: "queue", unit: "", gauge: { dataPoints: [{ timeUnixNano: String(BigInt(T0) * 1_000_000n), asInt: "3" }] } }] }],
            },
          ],
        }),
      });
      const units = names(store.db, { ...ALL, signal: "metrics" }).map((n) => [n.name, n.unit]);
      expect(units).toEqual([
        ["duration", "s"],
        ["queue", undefined],
        ["requests", "{request}"],
      ]);
      expect(names(store.db, { ...ALL, signal: "metrics" }).find((n) => n.name === "queue")).not.toHaveProperty("unit");
      expect(names(store.db, { ...ALL, signal: "spans" }).some((n) => "unit" in n)).toBe(false);
      expect(names(store.db, { ...ALL, signal: "events" }).some((n) => "unit" in n)).toBe(false);
    } finally {
      store.close();
    }
  });

  it("reads the signal from the query string and refuses another signal", () => {
    expect(nameWindowOf("/api/names?of=spans", 0).signal).toBe("spans");
    expect(nameWindowProblems(nameWindowOf("/api/names?of=spans&since=0", 0))).toEqual([]);
    expect(nameWindowProblems(nameWindowOf("/api/names?since=0", 0))).toEqual(["of must be one of metrics, spans, events, labels"]);
  });
});

/** This function gives the details of the plan of a statement, one line for each step. */
const planOf = (store: Store, part: { sql: string; params: readonly unknown[] }): string[] =>
  store.db
    .prepare(`EXPLAIN QUERY PLAN ${part.sql}`)
    .all(...(part.params as never[]))
    .map((row) => String(row["detail"]));

/** A store with many traces of three spans, one span each 10 ms, in three services, and the names "op 0" to "op 6". */
function many(count: number): Store {
  const store = openStore(":memory:");
  const services = ["api", "payments", "web"] as const;
  store.insert({
    spans: spanRows(
      traces(
        Array.from({ length: count }, (_, i) => ({
          trace: Math.floor(i / 3) + 1,
          span: i + 1,
          name: `op ${i % 7}`,
          startMs: T0 + i * 10,
          durationMs: i % 50,
          service: services[i % 3] ?? "api",
          error: i % 11 === 0,
        })),
      ),
    ),
    points: pointRows(metrics(T0)),
  });
  return store;
}

describe("the plans of the searches", () => {
  it("walks the spans of the window on a time index (the index of the errors for status 2), with no scan and no sort", () => {
    const store = seeded();
    try {
      for (const window of [ALL, { ...ALL, name: "POST *", minMs: 5, status: 2 }]) {
        const plan = planOf(store, traceWalk(window));
        expect(plan.join("\n")).toMatch(/^SEARCH spans USING INDEX spans_(start|errors) \(start_ns>\?\)$/);
      }
      const plan = planOf(store, traceWalk({ ...ALL, service: "payments" }));
      expect(plan.join("\n")).toMatch(/^SEARCH spans USING INDEX spans_service_start \(service=\? AND start_ns>\?\)$/);
    } finally {
      store.close();
    }
  });

  it("reads the names of the window from the time index, not from the index of the names", () => {
    const store = seeded();
    try {
      const spans = planOf(store, namesQuery({ ...ALL, signal: "spans" })).join("\n");
      expect(spans).toMatch(/SEARCH spans USING INDEX spans_start \(start_ns>\?\)/);
      const metricPlan = planOf(store, namesQuery({ ...ALL, signal: "metrics" })).join("\n");
      expect(metricPlan).toMatch(/SEARCH points USING INDEX points_time \(time_ns>\?\)/);
      expect(metricPlan).not.toMatch(/points_metric_time/);
    } finally {
      store.close();
    }
  });

  it("gives the same traces in the same order as a group of the window by trace, the newest first", () => {
    const store = many(400);
    try {
      const windows = [
        { ...ALL, limit: 25 },
        { ...ALL, limit: 500 },
        { ...ALL, sinceMs: T0 + 2000, untilMs: T0 + 3000, limit: 30 },
        { ...ALL, service: "web", minMs: 20, limit: 10 },
        { ...ALL, name: "op 3", status: 2, limit: 50 },
      ];
      for (const window of windows) {
        const walk = traceWalk(window);
        // The old statement: a group of the window by trace, in the order of the newest span of each trace.
        const reference = store.db
          .prepare(walk.sql.replace(/ ORDER BY start_ns DESC$/, " GROUP BY trace_id ORDER BY MAX(start_ns) DESC LIMIT ?"))
          .all(...(walk.params as never[]), window.limit)
          .map((row) => String(row["trace_id"]));
        expect(reference.length).toBeGreaterThan(0);
        expect(newestTraceIds(store.db, window)).toEqual(reference);
        expect(traceSearch(store.db, window).map((t) => t.traceId)).toEqual(reference);
      }
    } finally {
      store.close();
    }
  });
});
