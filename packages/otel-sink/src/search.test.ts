import { describe, expect, it } from "vitest";
import { nameWindowOf, traceWindowOf, logWindowOf } from "./api.ts";
import { logs as logExport, metrics, traces, traceId } from "./fixtures.test-util.ts";
import { logRows, pointRows, spanRows } from "./otlp.ts";
import { logs, logWindowProblems, MAX_TEXT, names, nameWindowProblems, traceSearch, traceWindowProblems } from "./query.ts";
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

  it("reads the signal from the query string and refuses another signal", () => {
    expect(nameWindowOf("/api/names?of=spans", 0).signal).toBe("spans");
    expect(nameWindowProblems(nameWindowOf("/api/names?of=spans&since=0", 0))).toEqual([]);
    expect(nameWindowProblems(nameWindowOf("/api/names?since=0", 0))).toEqual(["of must be one of metrics, spans, events"]);
  });
});
