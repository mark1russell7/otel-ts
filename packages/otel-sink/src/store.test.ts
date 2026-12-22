import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { logs, metrics, traces, traceId } from "./fixtures.test-util.ts";
import { logRows, OtlpShapeError, pointRows, spanRows, UNKNOWN_SERVICE, valueOf } from "./otlp.ts";
import { errors, points, pointWindowProblems, services, slowest, trace, windowProblems } from "./query.ts";
import { DEFAULT_RETENTION, HARD_LIMIT_BYTES, retentionProblems, type RetentionRules } from "./retention.ts";
import { FIRST_DELETE_ROWS, HOLD_PAGES, MIGRATIONS, openStore } from "./store.ts";
import { isOwnEndpoint } from "./index.ts";
import { random, seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import { hasNoopCheckpoint, migrate, openDatabase } from "@mark1russell7/sqlite";
import fc from "fast-check";

const T0 = Date.UTC(2026, 10, 26, 12);
const MINUTE = 60_000;

describe("the rows of OTLP JSON", () => {
  it("keeps each time in nanoseconds past 2^53 as a bigint, and the ids in lower-case hex", () => {
    const [row] = spanRows({
      resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: "AB".repeat(16), spanId: "CD".repeat(8), name: "x", startTimeUnixNano: "1764158400123456789", endTimeUnixNano: "1764158400123456790" }] }] }],
    });
    expect(row?.startNs).toBe(1764158400123456789n);
    expect((row?.endNs ?? 0n) - (row?.startNs ?? 0n)).toBe(1n);
    expect(row?.traceId).toBe("ab".repeat(16));
    expect(row?.service).toBe(UNKNOWN_SERVICE);
  });

  it("gives the values of each kind of attribute", () => {
    expect(valueOf({ intValue: "42" })).toBe(42);
    expect(valueOf({ boolValue: false })).toBe(false);
    expect(valueOf({ arrayValue: { values: [{ stringValue: "a" }, { doubleValue: 1.5 }] } })).toEqual(["a", 1.5]);
    expect(valueOf({ kvlistValue: { values: [{ key: "k", value: { stringValue: "v" } }] } })).toEqual({ k: "v" });
    expect(valueOf(undefined)).toBeNull();
  });

  it("gives a log record without a time its observed time, and a body that is not a string as JSON", () => {
    const [row] = logRows({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ observedTimeUnixNano: "5", body: { kvlistValue: { values: [{ key: "a", value: { intValue: 1 } }] } } }] }] }] });
    expect(row?.timeNs).toBe(5n);
    expect(row?.body).toBe('{"a":1}');
  });

  it("gives a row for each point of a sum and a histogram", () => {
    const rows = pointRows(metrics(T0));
    expect(rows.map((row) => [row.metric, row.value])).toEqual([
      ["requests", 7],
      ["duration", 0.6],
    ]);
    expect(JSON.parse(rows[1]?.histogram ?? "null")).toEqual({ count: 3, explicitBounds: [0.1, 1], bucketCounts: [1, 2, 0] });
  });

  it("refuses a body that is not OTLP: a list that is not a list, an id that is not hex, a time that is not a number", () => {
    expect(() => spanRows({ resourceSpans: {} as never })).toThrow(OtlpShapeError);
    expect(() => spanRows({ resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: "zz", spanId: "01", name: "x" }] }] }] })).toThrow(/not hex/);
    expect(() => logRows({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ timeUnixNano: "soon" }] }] }] })).toThrow(OtlpShapeError);
    expect(() => spanRows({ resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: "", spanId: "01", name: "x" }] }] }] })).toThrow(/no traceId/);
  });
});

describe("the retention rules", () => {
  it("accept the defaults, and refuse a sum of sizes past the hard limit or a value that is not positive", () => {
    expect(retentionProblems(DEFAULT_RETENTION)).toEqual([]);
    const big: RetentionRules = { ...DEFAULT_RETENTION, spans: { maxAgeMs: 1, maxBytes: HARD_LIMIT_BYTES } };
    expect(retentionProblems(big)).toEqual([expect.stringMatching(/more than the hard limit/)]);
    const bad: RetentionRules = { ...DEFAULT_RETENTION, logs: { maxAgeMs: 0, maxBytes: 1.5 } };
    expect(retentionProblems(bad)).toHaveLength(2);
    expect(() => openStore(":memory:", { rules: big })).toThrow(/retention rules have problems/);
  });
});

describe("the store", () => {
  it("counts the rows and the bytes of each signal through its triggers", () => {
    const store = openStore(":memory:");
    try {
      store.insert({ spans: spanRows(traces([{ trace: 1, span: 1, startMs: T0, durationMs: 5 }])), logs: logRows(logs([{ timeMs: T0, severity: 9, body: "hello" }])) });
      const sizes = store.sizes();
      expect(sizes.spans.rows).toBe(1);
      expect(sizes.logs.rows).toBe(1);
      expect(sizes.points).toEqual({ rows: 0, bytes: 0 });
      expect(sizes.spans.bytes).toBeGreaterThan(32);
      const sum = Number(store.db.prepare("SELECT SUM(bytes) AS b FROM spans").get()?.["b"]);
      expect(sizes.spans.bytes).toBe(sum);
    } finally {
      store.close();
    }
  });

  it("deletes the rows past the age of their signal at the prune", () => {
    const store = openStore(":memory:");
    try {
      const old = T0 - DEFAULT_RETENTION.spans.maxAgeMs - MINUTE;
      store.insert({ spans: spanRows(traces([{ trace: 1, span: 1, startMs: old, durationMs: 1 }, { trace: 2, span: 2, startMs: T0, durationMs: 1 }])) });
      expect(store.prune(T0).spans).toEqual({ aged: 1, capped: 0 });
      expect(store.sizes().spans.rows).toBe(1);
      expect(store.prune(T0).spans).toEqual({ aged: 0, capped: 0 });
    } finally {
      store.close();
    }
  });

  it("stops a prune after its budget of deletes, and ends it in the next prune", () => {
    const store = openStore(":memory:", { batch: 2 });
    try {
      const old = T0 - DEFAULT_RETENTION.spans.maxAgeMs - MINUTE;
      store.insert({ spans: spanRows(traces(Array.from({ length: 5 }, (_, i) => ({ trace: i + 1, span: 1, startMs: old + i, durationMs: 1 })))) });
      expect(store.prune(T0, 2)).toMatchObject({ spans: { aged: 4, capped: 0 }, done: false });
      // a check of each part is one delete, also when it deletes nothing: thus 2 deletes do not reach the 3 signals and the profiles
      expect(store.prune(T0, 2)).toMatchObject({ spans: { aged: 1, capped: 0 }, done: false });
      expect(store.prune(T0, 4)).toMatchObject({ spans: { aged: 0, capped: 0 }, done: true });
      expect(store.sizes().spans.rows).toBe(0);
      expect(() => store.prune(T0, 0)).toThrow(RangeError);
    } finally {
      store.close();
    }
  });

  describe("a prune with a time budget", () => {
    const old = T0 - DEFAULT_RETENTION.spans.maxAgeMs - MINUTE;
    /**
     * This function opens a store on a test clock. A temporary trigger moves the clock `costMs` forward at the delete of
     * each span, so each delete takes a known time. A test that changes `costMs.ms` changes the cost of the next deletes.
     */
    const timedStore = (costMs: number | { ms: number }, spans: number, batch?: number) => {
      let time = 0;
      const cost = typeof costMs === "number" ? { ms: costMs } : costMs;
      const store = openStore(":memory:", { clock: () => time, ...(batch === undefined ? {} : { batch }) });
      store.db.function("tick", () => {
        time += cost.ms;
        return null;
      });
      store.db.exec("CREATE TEMP TRIGGER spans_tick AFTER DELETE ON main.spans BEGIN SELECT tick(); END");
      store.insert({ spans: spanRows(traces(Array.from({ length: spans }, (_, i) => ({ trace: i + 1, span: 1, startMs: old + i, durationMs: 1 })))) });
      return store;
    };

    it("stops at its budget with work left, and the next prunes end the work", () => {
      const store = timedStore(1, 1000);
      try {
        // The first delete has no measure: it deletes FIRST_DELETE_ROWS rows, and it is past the budget.
        const first = store.prune(T0, { budgetMs: 50 });
        expect(first).toMatchObject({ spans: { aged: FIRST_DELETE_ROWS, capped: 0 }, done: false, deletes: 1, ms: FIRST_DELETE_ROWS });
        expect(store.pruneStats().rowCostMs.spans).toBe(1);
        // With the measure, each delete ends in the budget: 80% of 50 ms is 40 rows.
        const second = store.prune(T0, { budgetMs: 50 });
        expect(second).toMatchObject({ spans: { aged: 40, capped: 0 }, done: false, deletes: 1, ms: 40 });
        let aged = FIRST_DELETE_ROWS + 40;
        let prunes = 2;
        for (;;) {
          const next = store.prune(T0, { budgetMs: 50 });
          expect(next.ms).toBeLessThanOrEqual(50);
          aged += next.spans.aged;
          prunes++;
          if (next.done) break;
        }
        expect(aged).toBe(1000);
        expect(store.sizes().spans.rows).toBe(0);
        expect(store.pruneStats()).toMatchObject({ prunes, longestMs: FIRST_DELETE_ROWS, behind: false });
      } finally {
        store.close();
      }
    });

    it("gives the longest step of each kind: the statement apart from its commit", () => {
      const store = timedStore(1, 100);
      try {
        // The trigger moves the clock in the statement only. Thus the statement of 64 rows takes 64 ms, and its commit 0 ms.
        expect(store.prune(T0, { budgetMs: 50 }).steps).toEqual({ statement: FIRST_DELETE_ROWS, commit: 0, sweep: 0, vacuum: 0 });
        // A prune with no limit frees the pages in one step.
        expect(store.prune(T0).steps).toEqual({ statement: 100 - FIRST_DELETE_ROWS, commit: 0, sweep: 0, vacuum: 0 });
      } finally {
        store.close();
      }
    });

    it("always does its first delete, so each prune deletes rows while rows are past their age", () => {
      const store = timedStore(1, 100);
      try {
        store.prune(T0, { budgetMs: 1 });
        // A budget that holds no row still deletes 16 rows in each prune, so the delete measures the cost of a row.
        expect(store.prune(T0, { budgetMs: 0.5 })).toMatchObject({ spans: { aged: 16, capped: 0 }, done: false, deletes: 1 });
      } finally {
        store.close();
      }
    });

    it("corrects a row cost that a slow first delete set, so the part gets its full batch again", () => {
      // A delete of fewer rows than this count does not change a known cost (MEASURE_MIN_ROWS of the store).
      const measureRows = 16;
      // A small first delete is mostly the fixed cost of its commit, or it falls in a stall of the kernel. Before the
      // fix, its cost of a row held each later delete under 16 rows. Thus no later delete changed the cost, and the part
      // deleted at most 13 rows in each prune, with no end.
      const corrects = (firstRows: number, slowMs: number, fastMs: number, batch: number): void => {
        const cost = { ms: slowMs };
        const store = timedStore(cost, firstRows + 160, batch);
        try {
          // The first prune finds only `firstRows` spans past their age, and each delete is slow. It has no budget, so it
          // ends at its last part, and the next prune starts at the spans.
          const first = store.prune(old + firstRows + DEFAULT_RETENTION.spans.maxAgeMs);
          expect(first.spans.aged).toBe(firstRows);
          expect(store.pruneStats().rowCostMs.spans).toBeCloseTo(slowMs, 9);
          // Then all spans are past their age, and each delete is fast. Each prune does one delete.
          cost.ms = fastMs;
          const rows = [1, 2, 3].map(() => store.prune(T0, { budgetMs: 50, batches: 1 }).spans.aged);
          expect(rows[0]).toBeGreaterThanOrEqual(measureRows);
          expect(rows.slice(1)).toEqual([batch, batch]);
          expect(store.pruneStats().rowCostMs.spans).toBeCloseTo(fastMs, 9);
        } finally {
          store.close();
        }
      };
      // The case of the review: 2 rows in 6 ms give 3 ms a row, and then a row takes 0.1 ms.
      corrects(2, 3, 0.1, 64);
      const parts = fc.tuple(
        fc.integer({ min: 1, max: measureRows - 1 }),
        // 80% of 50 ms holds fewer than 16 rows at a cost above 2.5 ms.
        fc.double({ min: 2.6, max: 200, noNaN: true }),
        fc.double({ min: 0.01, max: 0.5, noNaN: true }),
        fc.integer({ min: measureRows, max: 64 }),
      );
      for (const seed of seedsFrom(process.env["SEED"], [seedOf("otel-sink: the row cost after a slow first delete")]))
        fc.assert(
          fc.property(parts, ([firstRows, slowMs, fastMs, batch]) => corrects(firstRows, slowMs, fastMs, batch)),
          { seed, numRuns: 60 },
        );
    });

    it("refuses a budget that is not above 0", () => {
      const store = openStore(":memory:");
      try {
        for (const budgetMs of [0, -1, Number.NaN]) expect(() => store.prune(T0, { budgetMs })).toThrow(RangeError);
        expect(() => store.prune(T0, { batches: 0 })).toThrow(RangeError);
      } finally {
        store.close();
      }
    });

    it("gives the same rows as one prune with no limit, and each prune ends in its budget plus the first delete of a part", () => {
      for (let seed = 1; seed <= 25; seed++) {
        const draw = random(seed);
        const costMs = 0.05 + draw.next() * 2;
        const spans = 1 + Math.floor(draw.next() * 400);
        const batch = 1 + Math.floor(draw.next() * 200);
        const budgetMs = 1 + draw.next() * 60;
        const timed = timedStore(costMs, spans, batch);
        const plain = timedStore(costMs, spans, batch);
        try {
          const nowMs = old + Math.floor(draw.next() * spans) + 1 + DEFAULT_RETENTION.spans.maxAgeMs;
          plain.prune(nowMs);
          for (let prunes = 0; ; prunes++) {
            expect(prunes, `seed ${seed}`).toBeLessThan(2 * spans + 4);
            const next = timed.prune(nowMs, { budgetMs });
            expect(next.ms, `seed ${seed}`).toBeLessThanOrEqual(budgetMs + FIRST_DELETE_ROWS * costMs + 1e-6);
            if (next.done) break;
          }
          expect(timed.deleted(), `seed ${seed}`).toEqual(plain.deleted());
          expect(timed.sizes(), `seed ${seed}`).toEqual(plain.sizes());
        } finally {
          timed.close();
          plain.close();
        }
      }
    });
  });

  it("holds the size of each signal at its cap at each insert, and deletes the oldest rows first", () => {
    const rules: RetentionRules = { ...DEFAULT_RETENTION, spans: { maxAgeMs: DEFAULT_RETENTION.spans.maxAgeMs, maxBytes: 4000 } };
    const store = openStore(":memory:", { rules, batch: 7 });
    try {
      for (let i = 0; i < 20; i++) {
        const batch = Array.from({ length: 10 }, (_, j) => ({ trace: i * 10 + j + 1, span: 1, startMs: T0 + (i * 10 + j) * 1000, durationMs: 1 }));
        store.insert({ spans: spanRows(traces(batch)) });
        expect(store.sizes().spans.bytes).toBeLessThanOrEqual(4000);
      }
      const oldest = Number(store.db.prepare("SELECT MIN(start_ns) / 1000000 AS t FROM spans").get()?.["t"]);
      const kept = store.sizes().spans.rows;
      expect(kept).toBeGreaterThan(0);
      // the kept rows are the newest: the last row is at T0 + 199 s
      expect(oldest).toBe(T0 + (200 - kept) * 1000);
    } finally {
      store.close();
    }
  });

  it("keeps its rows in a file across a close and an open", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const folder = mkdtempSync(join(tmpdir(), "otel-sink-"));
    try {
      const path = join(folder, "deep", "sink.db");
      const first = openStore(path);
      first.insert({ spans: spanRows(traces([{ trace: 1, span: 1, startMs: T0, durationMs: 1 }])) });
      first.close();
      first.close();
      const second = openStore(path);
      expect(second.sizes().spans.rows).toBe(1);
      expect(second.fileBytes()).toBeGreaterThan(0);
      second.close();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  describe("the checkpoints of the write-ahead log", () => {
    const autocheckpoint = (store: ReturnType<typeof openStore>): number => Number(store.db.prepare("PRAGMA wal_autocheckpoint").get()?.["wal_autocheckpoint"]);

    it("refuses an unknown place of the checkpoints", () => {
      expect(() => openStore(":memory:", { checkpoints: "thread" as "worker" })).toThrow(RangeError);
    });

    it("keeps the checkpoints at a commit by default, and in a store in memory", async () => {
      const store = openStore(":memory:", { checkpoints: "worker" });
      await store.checkpointsReady;
      expect(store.checkpointStats()).toMatchObject({ place: "commit", notes: { behind: 0, "caught-up": 0, slow: 0, fault: 0 } });
      store.close();
      await store.closed;
    });

    it("moves the checkpoints to a worker thread, so no commit does a checkpoint", async () => {
      const { mkdtempSync, rmSync } = await import("node:fs");
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");
      const folder = mkdtempSync(join(tmpdir(), "otel-sink-"));
      try {
        const path = join(folder, "sink.db");
        const commit = openStore(path);
        expect(commit.checkpointStats().place).toBe("commit");
        expect(autocheckpoint(commit)).toBeGreaterThan(0);
        commit.close();
        await commit.closed;

        const store = openStore(path, { checkpoints: "worker", checkpointEveryMs: 20 });
        expect(store.checkpointStats().place).toBe("starting");
        await store.checkpointsReady;
        expect(store.checkpointStats()).toMatchObject({ place: "worker", ended: undefined });
        expect(autocheckpoint(store)).toBe(0);
        store.insert({ spans: spanRows(traces([{ trace: 1, span: 1, startMs: T0, durationMs: 1 }])) });
        expect(store.sizes().spans.rows).toBe(1);
        store.close();
        store.close();
        await store.closed;
        // The stopped thread holds no file, thus the folder goes.
        rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } finally {
        rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    });

    it("refuses a bad time of a round and a bad limit of a hold", async () => {
      for (const everyMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => openStore(":memory:", { checkpointEveryMs: everyMs })).toThrow(RangeError);
      const store = openStore(":memory:");
      for (const maxMs of [-1, Number.NaN, Number.POSITIVE_INFINITY]) await expect(store.holdForCheckpoints({ maxMs })).rejects.toThrow(RangeError);
      store.close();
    });

    it("does not hold a prune when a commit does the checkpoints", async () => {
      const store = openStore(":memory:");
      const hold = await store.holdForCheckpoints();
      expect(hold.end).toBe("none");
      expect(store.checkpointStats().holds).toEqual({ none: 1, "caught-up": 0, fault: 0, limit: 0, abort: 0 });
      // A prune step of a store with no worker only prunes.
      store.insert({ spans: spanRows(traces([{ trace: 1, span: 1, startMs: T0, durationMs: 1 }])) });
      const step = await store.pruneStep(T0 + 30 * 24 * 60 * MINUTE);
      expect(step.pruned.done).toBe(true);
      expect(step.hold).toEqual({ ms: 0, end: "none" });
      expect(store.sizes().spans.rows).toBe(0);
      store.close();
    });

    /**
     * This function opens a store with the worker of checkpoints in a new folder, with rows that fill more than HOLD_PAGES
     * pages of the log. The worker does a round each minute, thus no round of its timer comes in the time of a test. With
     * `reader`, a second connection keeps a read transaction from before the rows. Thus no checkpoint copies past it.
     */
    const withLog = async (test: (store: ReturnType<typeof openStore>) => Promise<void>, reader = false): Promise<void> => {
      const { mkdtempSync, rmSync } = await import("node:fs");
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");
      const folder = mkdtempSync(join(tmpdir(), "otel-sink-"));
      try {
        const path = join(folder, "sink.db");
        const store = openStore(path, { checkpoints: "worker", checkpointEveryMs: 60_000 });
        await store.checkpointsReady;
        expect(store.checkpointStats().place).toBe("worker");
        const read = reader ? openDatabase(path, { busyTimeoutMs: 5000 }) : undefined;
        read?.exec("BEGIN");
        read?.prepare("SELECT count(*) FROM spans").get();
        store.insert({ spans: spanRows(traces(Array.from({ length: 4000 }, (_, index) => ({ trace: index + 1, span: 1, startMs: T0 + index, durationMs: 1 })))) });
        if (hasNoopCheckpoint(store.db)) expect(store.checkpointBehind()).toBeGreaterThan(HOLD_PAGES);
        else expect(store.checkpointBehind()).toBeUndefined();
        try {
          await test(store);
        } finally {
          read?.exec("COMMIT");
          read?.close();
          store.close();
          await store.closed;
        }
      } finally {
        rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    };

    it("holds a prune until a round on request of the worker copied the log, also with no round of the timer", async () => {
      await withLog(async (store) => {
        const hold = await store.holdForCheckpoints({ maxMs: 10_000 });
        expect(hold.end).toBe("caught-up");
        if (hasNoopCheckpoint(store.db)) expect(store.checkpointBehind()).toBeLessThanOrEqual(HOLD_PAGES);
        expect(store.checkpointStats().holdMs).toBe(hold.ms);
      });
    });

    it("ends a hold at its limit when a reader stops the copy, and at the abort of its signal", async () => {
      await withLog(async (store) => {
        const limit = await store.holdForCheckpoints({ maxMs: 30 });
        expect(limit.end).toBe("limit");
        expect(limit.ms).toBeGreaterThanOrEqual(25);
        const controller = new AbortController();
        controller.abort();
        expect((await store.holdForCheckpoints({ signal: controller.signal })).end).toBe("abort");
        expect(store.checkpointStats().holds).toMatchObject({ limit: 1, abort: 1 });
      }, true);
    });

    it("prunes in a step with a hold when work is left, and with no hold at the end", async () => {
      await withLog(async (store) => {
        const late = T0 + 30 * 24 * 60 * MINUTE;
        // One delete takes the spans. The next part has no delete left, so the prune has work left.
        const first = await store.pruneStep(late, { batches: 1 });
        expect(first.pruned.done).toBe(false);
        expect(first.pruned.spans.aged).toBe(4000);
        expect(first.hold.end).toBe("caught-up");
        let last = first;
        for (let step = 0; step < 10 && !last.pruned.done; step++) last = await store.pruneStep(late, { batches: 20 });
        expect(last.pruned.done).toBe(true);
        expect(last.hold).toEqual({ ms: 0, end: "none" });
        expect(store.sizes().spans.rows).toBe(0);
        // Each step with work left held once, and the last step did not hold.
        const holds = store.checkpointStats().holds;
        expect(holds["caught-up"] + holds.limit + holds.fault).toBeGreaterThan(0);
        expect(holds.none).toBe(0);
      });
    });
  });
});

describe("the queries", () => {
  const filled = () => {
    const store = openStore(":memory:");
    store.insert({
      spans: spanRows(
        traces([
          { trace: 1, span: 1, startMs: T0, durationMs: 900, name: "GET /slow" },
          { trace: 1, span: 2, parent: 1, startMs: T0 + 10, durationMs: 800, name: "SELECT", service: "db" },
          { trace: 2, span: 3, startMs: T0 + 20, durationMs: 30, error: true, name: "POST /pay" },
          { trace: 3, span: 4, startMs: T0 - 2 * 60 * MINUTE, durationMs: 5000, name: "GET /old" },
        ]),
      ),
      logs: logRows(
        logs([
          { timeMs: T0 + 25, severity: 17, body: "the payment failed", trace: 2 },
          { timeMs: T0 + 5, severity: 9, body: "a request", trace: 1 },
        ]),
      ),
    });
    return store;
  };
  const window = { sinceMs: T0 - MINUTE, limit: 10 };

  it("give the slowest spans of the window, the slowest first, with a service filter", () => {
    const store = filled();
    try {
      expect(slowest(store.db, window).map((span) => [span.name, span.durationMs])).toEqual([
        ["GET /slow", 900],
        ["SELECT", 800],
        ["POST /pay", 30],
      ]);
      expect(slowest(store.db, { ...window, service: "db" }).map((span) => span.name)).toEqual(["SELECT"]);
      expect(slowest(store.db, { ...window, limit: 1 })[0]?.startMs).toBe(T0);
    } finally {
      store.close();
    }
  });

  it("give the failed spans and the error logs, and one trace with its logs in order", () => {
    const store = filled();
    try {
      const found = errors(store.db, window);
      expect(found.spans.map((span) => span.name)).toEqual(["POST /pay"]);
      expect(found.logs.map((log) => [log.body, log.traceId])).toEqual([["the payment failed", traceId(2)]]);
      const one = trace(store.db, traceId(1).toUpperCase());
      expect(one.spans.map((span) => [span.name, span.parentId])).toEqual([
        ["GET /slow", null],
        ["SELECT", "0000000000000001"],
      ]);
      expect(one.logs.map((log) => log.body)).toEqual(["a request"]);
      expect(one.spans[0]?.attributes).toEqual({ "http.response.status_code": 200 });
    } finally {
      store.close();
    }
  });

  it("give the counts of each service, the most failed first", () => {
    const store = filled();
    try {
      expect(services(store.db, window)).toEqual([
        { service: "api", spans: 2, failed: 1, errorRate: 0.5, slowestMs: 900, lastMs: T0 + 900, newestMs: T0 + 900 },
        { service: "db", spans: 1, failed: 0, errorRate: 0, slowestMs: 800, lastMs: T0 + 810, newestMs: T0 + 810 },
      ]);
    } finally {
      store.close();
    }
  });

  it("give the newest record of each service, of each signal and of each window", () => {
    const store = filled();
    const newest = () => Object.fromEntries(services(store.db, window).map((row) => [row.service, row.newestMs - T0]));
    const log = (timeMs: number) => logRows(logs([{ timeMs, severity: 9, body: "late" }], "db"));
    try {
      expect(newest()).toEqual({ api: 900, db: 810 });
      store.insert({ logs: log(T0 + 5000) });
      expect(newest()).toEqual({ api: 900, db: 5000 });
      // The service `api` sends only metrics after its last span.
      store.insert({ points: pointRows(metrics(T0 + 7000)) });
      expect(newest()).toEqual({ api: 7000, db: 5000 });
      // An older record that arrives late does not move the time back, and the end of the window does not cut it.
      store.insert({ logs: log(T0 + 1) });
      expect(services(store.db, { ...window, untilMs: T0 + 15 }).map((row) => [row.service, row.newestMs - T0])).toEqual([["api", 7000], ["db", 5000]]);
      // A clock that is ahead gives the time of the insert.
      store.insert({ logs: log(Date.now() + 10 * 60 * MINUTE) });
      expect(newest()["db"]).toBeLessThanOrEqual(Date.now() - T0);
      expect(newest()["db"]).toBeGreaterThan(5000);
      expect(store.db.prepare("SELECT COUNT(*) AS n FROM service_newest").get()?.["n"]).toBe(2);
    } finally {
      store.close();
    }
  });

  it("read the newest record of each service in an old store from its spans and its logs", () => {
    const folder = mkdtempSync(join(tmpdir(), "otel-sink-"));
    const path = join(folder, "before-newest.db");
    const step = MIGRATIONS.findIndex((sql) => typeof sql === "string" && sql.includes("CREATE TABLE service_newest"));
    const old = openDatabase(path, { makeFolder: true });
    migrate(old, MIGRATIONS.slice(0, step), { name: "otel-sink" });
    const ns = (ms: number): bigint => BigInt(ms) * 1_000_000n;
    old.prepare("INSERT INTO spans (trace_id, span_id, service, name, start_ns, end_ns, status, attributes, bytes) VALUES ('t', 's', 'api', 'call', ?, ?, 0, '{}', 100)").run(ns(T0), ns(T0 + 9));
    old.prepare("INSERT INTO logs (time_ns, service, attributes, bytes) VALUES (?, 'api', '{}', 100)").run(ns(T0 + 50));
    old.close();
    const store = openStore(path);
    try {
      expect(services(store.db, window).map((row) => [row.service, row.lastMs - T0, row.newestMs - T0])).toEqual([["api", 9, 50]]);
    } finally {
      store.close();
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("give the metric points of one name or of a prefix, the newest first, with a service filter", () => {
    const store = openStore(":memory:");
    try {
      store.insert({ points: [...pointRows(metrics(T0 - 2 * 60 * MINUTE)), ...pointRows(metrics(T0)), ...pointRows(metrics(T0 + 5))] });
      expect(points(store.db, { ...window, name: "requests" }).map((point) => [point.timeMs, point.metric, point.value, point.attributes])).toEqual([
        [T0 + 5, "requests", 7, { route: "/" }],
        [T0, "requests", 7, { route: "/" }],
      ]);
      const [duration] = points(store.db, { ...window, name: "duration", limit: 1 });
      expect([duration?.value, duration?.histogram]).toEqual([0.6, { count: 3, explicitBounds: [0.1, 1], bucketCounts: [1, 2, 0] }]);
      expect(points(store.db, { ...window, name: "re*" }).map((point) => point.metric)).toEqual(["requests", "requests"]);
      expect(points(store.db, { ...window, name: "*" })).toHaveLength(4);
      // a character of GLOB in the name is a literal: "re?uests" matches no metric
      expect(points(store.db, { ...window, name: "re?uests" })).toEqual([]);
      expect(points(store.db, { ...window, name: "requests", service: "db" })).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("refuse a window of points with no name, or with a * that is not last", () => {
    expect(pointWindowProblems({ ...window, name: "netdiag.*" })).toEqual([]);
    expect(pointWindowProblems({ ...window, name: "" })).toEqual(["name must be a metric name, or a prefix with a last *"]);
    expect(pointWindowProblems({ ...window, name: "a*b", limit: 0 })).toHaveLength(2);
  });

  it("refuse a window with a bad time or a bad limit", () => {
    expect(windowProblems(window)).toEqual([]);
    expect(windowProblems({ sinceMs: Number.NaN, limit: 0 })).toHaveLength(2);
    expect(windowProblems({ sinceMs: 0, limit: 1001 })).toHaveLength(1);
  });
});

describe("the endpoint of the telemetry of the sink", () => {
  it("is not the receiver of the sink", () => {
    expect(isOwnEndpoint("http://127.0.0.1:4318", 4318)).toBe(true);
    expect(isOwnEndpoint("http://localhost:4318/v1/traces", 4318)).toBe(true);
    expect(isOwnEndpoint("http://[::1]:4318", 4318)).toBe(true);
    expect(isOwnEndpoint("http://localhost", 80)).toBe(true);
    expect(isOwnEndpoint("http://collector:4318", 4318)).toBe(false);
    expect(isOwnEndpoint("http://127.0.0.1:4317", 4318)).toBe(false);
    expect(isOwnEndpoint(undefined, 4318)).toBe(false);
    expect(isOwnEndpoint("not a url", 4318)).toBe(false);
  });
});
