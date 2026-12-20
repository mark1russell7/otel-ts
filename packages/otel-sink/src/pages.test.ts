import { random, seedOf, seedsFrom, type Random } from "@mark1russell7/rigor-generators";
import { describe, expect, it } from "vitest";
import { logPageWindowOf, tracePageWindowOf } from "./api.ts";
import { logs as logExport, traces, traceId, type LogSpec, type SpanSpec } from "./fixtures.test-util.ts";
import { logRows, spanRows } from "./otlp.ts";
import { logPage, logPageWindowProblems, tracePage, tracePageWindowProblems, type LogPageWindow, type TracePageWindow } from "./pages.ts";
import { DEFAULT_RETENTION } from "./retention.ts";
import { QUERY_ROUTES } from "./routes.ts";
import { openStore, type Store } from "./store.ts";

const T0 = Date.UTC(2026, 11, 1, 12);
const DAY = 24 * 3600_000;
const SEEDS = seedsFrom(process.env["SEED"], [seedOf("sink-pages"), seedOf("sink-pages-2")]);

/** A store that keeps the events `deploy.*` in the table `events`, so that a page reads the two tables */
const storeOf = (): Store => openStore(":memory:", { rules: { ...DEFAULT_RETENTION, events: [{ pattern: "deploy.*", maxAgeMs: 30 * DAY, maxBytes: 64 * 1024 * 1024 }] } });

/**
 * This function writes `count` log records with a unique body. The times are in 300 ms, so many records have the same
 * time. A quarter are events of the table `events`, and the services and severities are mixed.
 */
const writeLogs = (store: Store, r: Random, count: number, from = 0): LogSpec[] => {
  const specs = Array.from({ length: count }, (_, i): LogSpec => ({
    timeMs: T0 + r.int(0, 300),
    severity: r.pick([9, 13, 17]),
    body: `record ${from + i}`,
    ...(r.next() < 0.25 ? { eventName: "deploy.done" } : {}),
  }));
  // The records go in batches of mixed services, as many exports do.
  for (let i = 0; i < specs.length; i += 100) store.insert({ logs: logRows(logExport(specs.slice(i, i + 100), r.pick(["api", "web"]))) });
  return specs;
};

/** This function reads each page of the logs of a window, and gives the bodies in the order of the pages and the totals of each page. */
const allLogPages = (store: Store, window: LogPageWindow, between: () => void = () => {}): { bodies: string[]; totals: number[]; times: number[] } => {
  const bodies: string[] = [];
  const totals: number[] = [];
  const times: number[] = [];
  let cursor: string | undefined;
  for (let pages = 0; pages < 1000; pages++) {
    const page = logPage(store.db, { ...window, ...(cursor === undefined ? {} : { cursor }) });
    expect(page.logs.length).toBeLessThanOrEqual(window.limit);
    bodies.push(...page.logs.map((log) => String(log.body)));
    times.push(...page.logs.map((log) => log.timeMs));
    totals.push(page.total);
    if (page.next === null) return { bodies, totals, times };
    cursor = page.next;
    between();
  }
  throw new Error("the pages did not end");
};

describe("the pages of the logs", () => {
  for (const seed of SEEDS)
    it(`gives each of 2,000 records on one page only, with no gap, and the total on each page (seed ${seed})`, () => {
      const store = storeOf();
      try {
        const r = random(seed);
        const specs = writeLogs(store, r, 2000);
        const events = Number(store.db.prepare("SELECT count(*) AS n FROM events").get()?.["n"]);
        expect(events).toBeGreaterThan(300);
        const { bodies, totals, times } = allLogPages(store, { sinceMs: 0, limit: r.int(50, 150) });
        expect(bodies.length).toBe(2000);
        expect(new Set(bodies)).toEqual(new Set(specs.map((spec) => spec.body)));
        expect(new Set(totals)).toEqual(new Set([2000]));
        // The order is the newest first, over all the pages.
        expect(times).toEqual([...times].sort((a, b) => b - a));
      } finally {
        store.close();
      }
    });

  it("gives the records of the filters only, with the count of the filters", () => {
    const store = storeOf();
    try {
      const r = random(SEEDS[0]!);
      const specs = writeLogs(store, r, 2000);
      const errors = specs.filter((spec) => spec.severity >= 17).map((spec) => spec.body);
      const { bodies, totals } = allLogPages(store, { sinceMs: 0, limit: 64, severity: 17 });
      expect(bodies.length).toBe(errors.length);
      expect(new Set(bodies)).toEqual(new Set(errors));
      expect(new Set(totals)).toEqual(new Set([errors.length]));
    } finally {
      store.close();
    }
  });

  it("does not move the next page when new records arrive between two pages (keyset, not offset)", () => {
    const store = storeOf();
    try {
      const r = random(SEEDS[1]!);
      const specs = writeLogs(store, r, 2000);
      let written = 2000;
      // After each page, 30 newer records arrive. An offset would give the same records again on the next page.
      const { bodies } = allLogPages(store, { sinceMs: 0, limit: 100 }, () => {
        store.insert({ logs: logRows(logExport(Array.from({ length: 30 }, (_, i) => ({ timeMs: T0 + 1000 + written, severity: 9, body: `late ${written + i}` })))) });
        written += 30;
      });
      expect(bodies.filter((body) => body.startsWith("late"))).toEqual([]);
      expect(bodies.length).toBe(2000);
      expect(new Set(bodies)).toEqual(new Set(specs.map((spec) => spec.body)));
    } finally {
      store.close();
    }
  });

  it("gives an empty page with no cursor for an empty window", () => {
    const store = storeOf();
    try {
      expect(logPage(store.db, { sinceMs: 0, limit: 10 })).toEqual({ logs: [], total: 0, next: null });
    } finally {
      store.close();
    }
  });
});

/**
 * This function writes 2,000 spans of 500 traces. The spans of one trace are far apart in time, so the walk of the
 * spans meets a trace again on a later page. Some spans have the same start.
 */
const writeSpans = (store: Store, r: Random): SpanSpec[] => {
  const specs = Array.from({ length: 2000 }, (_, i): SpanSpec => ({
    trace: r.int(1, 500),
    span: i + 1,
    name: r.pick(["GET /a", "GET /b", "POST /c"]),
    startMs: T0 + r.int(0, 600) * 10,
    durationMs: r.int(1, 50),
    service: r.pick(["api", "web"]),
  }));
  for (let i = 0; i < specs.length; i += 250) store.insert({ spans: spanRows(traces(specs.slice(i, i + 250))) });
  return specs;
};

const allTracePages = (store: Store, window: TracePageWindow): { ids: string[]; totals: number[] } => {
  const ids: string[] = [];
  const totals: number[] = [];
  let cursor: string | undefined;
  for (let pages = 0; pages < 1000; pages++) {
    const page = tracePage(store.db, { ...window, ...(cursor === undefined ? {} : { cursor }) });
    expect(page.traces.length).toBeLessThanOrEqual(window.limit);
    ids.push(...page.traces.map((trace) => trace.traceId));
    totals.push(page.total);
    if (page.next === null) return { ids, totals };
    cursor = page.next;
  }
  throw new Error("the pages did not end");
};

describe("the pages of the trace search", () => {
  for (const seed of SEEDS)
    it(`gives each trace of 2,000 spans on one page only, with no gap, and the total on each page (seed ${seed})`, () => {
      const store = storeOf();
      try {
        const r = random(seed);
        const specs = writeSpans(store, r);
        const expected = new Set(specs.map((spec) => traceId(spec.trace)));
        const { ids, totals } = allTracePages(store, { sinceMs: 0, limit: r.int(20, 60) });
        expect(ids.length).toBe(expected.size);
        expect(new Set(ids)).toEqual(expected);
        expect(new Set(totals)).toEqual(new Set([expected.size]));
      } finally {
        store.close();
      }
    });

  it("gives the traces with a span that matches the filters, once each", () => {
    const store = storeOf();
    try {
      const r = random(SEEDS[1]!);
      const specs = writeSpans(store, r);
      const matching = specs.filter((spec) => spec.name === "POST /c" && spec.service === "web");
      const expected = new Set(matching.map((spec) => traceId(spec.trace)));
      const { ids, totals } = allTracePages(store, { sinceMs: 0, limit: 17, name: "POST*", service: "web" });
      expect(ids.length).toBe(expected.size);
      expect(new Set(ids)).toEqual(expected);
      expect(new Set(totals)).toEqual(new Set([expected.size]));
    } finally {
      store.close();
    }
  });
});

describe("the windows of the pages", () => {
  it("reads the cursor of the query string, and an empty cursor gives the first page", () => {
    expect(logPageWindowOf("/api/logs/page?since=0&limit=5&cursor=17-1-4", 0)).toEqual({ sinceMs: 0, limit: 5, cursor: "17-1-4" });
    expect(logPageWindowOf("/api/logs/page?since=0&limit=5&cursor=", 0)).toEqual({ sinceMs: 0, limit: 5 });
    expect(tracePageWindowOf("/api/traces/page?since=0&limit=5&cursor=17-4&name=GET*", 0)).toEqual({ sinceMs: 0, limit: 5, name: "GET*", cursor: "17-4" });
  });

  it("refuses a cursor that is not the field next of a page of the same kind", () => {
    expect(logPageWindowProblems({ sinceMs: 0, limit: 5, cursor: "17-1-4" })).toEqual([]);
    expect(logPageWindowProblems({ sinceMs: 0, limit: 5, cursor: "17-4" })).toEqual(["cursor must be the field next of a page of logs"]);
    expect(logPageWindowProblems({ sinceMs: 0, limit: 5, cursor: "17-2-4" })).toHaveLength(1);
    expect(tracePageWindowProblems({ sinceMs: 0, limit: 5, cursor: "17-4" })).toEqual([]);
    expect(tracePageWindowProblems({ sinceMs: 0, limit: 5, cursor: "x; DROP" })).toEqual(["cursor must be the field next of a page of traces"]);
  });

  it("has a query route for each kind of page", () => {
    expect(QUERY_ROUTES).toContain("GET /api/logs/page");
    expect(QUERY_ROUTES).toContain("GET /api/traces/page");
  });
});
