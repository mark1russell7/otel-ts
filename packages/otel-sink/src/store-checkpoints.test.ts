/**
 * The stops of a prune that come from the checkpoints of the write-ahead log, with no real disk time.
 *
 * - A round of the worker in a delete: a trigger holds the delete until the worker copied pages of the log, and only then
 *   the test clock adds the stall. Thus the stall comes on each run with no pause, not on 1 run of 15.
 * - The start of a log: SQLite syncs the header of a log that starts again, on the thread of the write. The header has a
 *   number that grows at each start, and the test clock adds the time of one sync for each start.
 * - The start of a log on the worker: the mock of `startCheckpointWorker` sets the log start of the worker for each
 *   test (`logStart.mode`). The mode `none` takes the request away, so the store starts the log on its own thread. The
 *   mode `fake` starts the log on a second connection, as the worker of `@mark1russell7/sqlite` 0.10.2 does on its thread.
 */
import { closeSync, mkdtempSync, openSync, readSync, rmSync } from "node:fs";
import { endianness, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDatabase, startCheckpointWorker, type CheckpointWorker, type CheckpointWorkerOptions } from "@mark1russell7/sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { traces } from "./fixtures.test-util.ts";
import { spanRows } from "./otlp.ts";
import { openStore, type PruneStep, type Store } from "./store.ts";

/**
 * The log start of the worker in a test:
 * - `none`: the worker has no log start, as the worker of `@mark1russell7/sqlite` before 0.10.2.
 * - `real`: the worker keeps the log start of the package, if it has one.
 * - `fake`: a second connection does a passive checkpoint, and after a full copy it writes one page. It gives `started` or `pending`.
 * - `busy`, `fault`: the request gives this outcome and does not write.
 * - `empty`: the request gives no outcome. `reject`: the request rejects, as for a worker that ended.
 */
type LogStartMode = "none" | "real" | "fake" | "busy" | "fault" | "empty" | "reject";
const logStart = vi.hoisted(() => ({ mode: "none" as LogStartMode, requests: 0 }));

/** This function does the log start of the mode `fake` on a connection of its own, and it gives the outcome. */
const fakeLogStart = (file: string): { kind: string } => {
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout = 0");
    const row = db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get() ?? {};
    const log = Number(row["log"] ?? -1);
    if (Number(row["busy"] ?? 0) !== 0) return { kind: "busy" };
    if (log < 0 || log !== Number(row["checkpointed"] ?? -1)) return { kind: "pending" };
    db.exec("BEGIN IMMEDIATE");
    db.exec(`PRAGMA user_version = ${Number(db.prepare("PRAGMA user_version").get()?.["user_version"] ?? 0)}`);
    db.exec("COMMIT");
    return { kind: "started" };
  } finally {
    db.close();
  }
};

/** This function gives the worker with the log start of the mode of the test. */
const withLogStart = (worker: CheckpointWorker, files: readonly string[]): CheckpointWorker => {
  if (logStart.mode === "real") return worker;
  const outcome = (kind: string): { kind: string; path: string; file: string; ms: number; message?: string }[] =>
    files.map((file) => ({ kind, path: file, file, ms: 0, ...(kind === "fault" ? { message: "a fault of the test" } : {}) }));
  const requests: Record<Exclude<LogStartMode, "none" | "real">, () => Promise<unknown[]>> = {
    fake: () => Promise.resolve(files.map((file) => ({ ...fakeLogStart(file), path: file, file, ms: 0 }))),
    busy: () => Promise.resolve(outcome("busy")),
    fault: () => Promise.resolve(outcome("fault")),
    empty: () => Promise.resolve([]),
    reject: () => Promise.reject(new Error("the worker of checkpoints ended")),
  };
  const { mode } = logStart;
  const startLog =
    mode === "none"
      ? undefined
      : () => {
          logStart.requests++;
          return requests[mode]();
        };
  return { ready: worker.ready, stop: () => worker.stop(), pause: () => worker.pause(), resume: () => worker.resume(), round: () => worker.round(), startLog } as CheckpointWorker;
};

vi.mock("@mark1russell7/sqlite", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mark1russell7/sqlite")>();
  return { ...actual, startCheckpointWorker: (options: CheckpointWorkerOptions) => withLogStart(actual.startCheckpointWorker(options), options.files) };
});

afterEach(() => {
  logStart.mode = "none";
  logStart.requests = 0;
});

const T0 = Date.UTC(2026, 10, 26, 12);
/** A time past the age of each span of a test */
const LATE = T0 + 30 * 24 * 60 * 60_000;
const BUDGET_MS = 50;
/** The limit of a stop of the event loop by the prune of the sink */
const STOP_LIMIT_MS = 100;
const SPANS = 4000;

/** This function reads 4 bytes of a file. */
const wordOf = (file: string, at: number): Buffer => {
  const bytes = Buffer.alloc(4);
  const open = openSync(file, "r");
  try {
    readSync(open, bytes, 0, 4, at);
  } finally {
    closeSync(open);
  }
  return bytes;
};
/** This function gives the count of the pages of the log that a checkpoint copied: `nBackfill` of the index of the log, in the byte order of the computer. */
const copiedPages = (path: string): number => {
  const word = wordOf(`${path}-shm`, 96);
  return endianness() === "LE" ? word.readUInt32LE() : word.readUInt32BE();
};
/**
 * This function gives the number of the log: the first salt of its header. SQLite adds 1 to it at each start of the log,
 * on each connection. The checkpoint sequence number of the header is no such number: each connection counts it from 0.
 */
const logNumber = (path: string): number => wordOf(`${path}-wal`, 16).readUInt32BE();
/** This function gives the count of the starts of the log from the number `from` to the number `to`. The salt can wrap at 2^32. */
const startsFrom = (from: number, to: number): number => (to - from) >>> 0;

/** This function runs a test in a new folder, and it removes the folder. */
const inFolder = async (test: (path: string) => Promise<void>): Promise<void> => {
  const folder = mkdtempSync(join(tmpdir(), "otel-sink-"));
  try {
    await test(join(folder, "sink.db"));
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
};
const fill = (store: Store): void => store.insert({ spans: spanRows(traces(Array.from({ length: SPANS }, (_, index) => ({ trace: index + 1, span: 1, startMs: T0 + index, durationMs: 1 })))) });

describe("a round of the worker of checkpoints in the delete of a prune", () => {
  /** The time that a delete waits for the disk when a copy and its sync run in its time: the stop of 287 ms in CI */
  const STALL_MS = 287;
  const ROUND_EVERY_MS = 5;

  /**
   * This function prunes one time, and it gives the time of the prune and if the worker copied pages in the delete. A
   * reader from before the rows stops each copy until the delete runs. Then the first deleted row ends the reader, and
   * it holds the delete until a round copied pages, for `waitMs` at most.
   */
  const pruneWithRound = async (prune: (store: Store) => Promise<{ ms: number }>, waitMs: number): Promise<{ ms: number; copied: boolean; after: boolean }> => {
    let result = { ms: 0, copied: false, after: false };
    await inFolder(async (path) => {
      let time = 0;
      const store = openStore(path, { checkpoints: "worker", checkpointEveryMs: ROUND_EVERY_MS, clock: () => time });
      await store.checkpointsReady;
      expect(store.checkpointStats().place).toBe("worker");
      const reader = openDatabase(path, { busyTimeoutMs: 5000 });
      try {
        reader.exec("BEGIN");
        reader.prepare("SELECT count(*) FROM spans").get();
        fill(store);
        let reading = true;
        let copied = false;
        const cell = new Int32Array(new SharedArrayBuffer(4));
        store.db.function("force_round", () => {
          if (!reading) return null;
          reading = false;
          const before = copiedPages(path);
          reader.exec("COMMIT");
          const end = performance.now() + waitMs;
          while (!copied && performance.now() < end) {
            Atomics.wait(cell, 0, 0, 1);
            copied = copiedPages(path) > before;
          }
          if (copied) time += STALL_MS;
          return null;
        });
        store.db.exec("CREATE TEMP TRIGGER spans_force_round AFTER DELETE ON main.spans BEGIN SELECT force_round(); END");
        const { ms } = await prune(store);
        expect(reading).toBe(false);
        // The pause ended, so a round copies the log after the prune.
        await store.holdForCheckpoints({ maxMs: 10_000 });
        result = { ms, copied, after: copiedPages(path) > 0 };
      } finally {
        reader.close();
        store.close();
        await store.closed;
      }
    });
    return result;
  };
  const limits = { batches: 1, budgetMs: BUDGET_MS };

  it("stalls each prune with no pause", async () => {
    for (let run = 0; run < 5; run++) {
      const { ms, copied } = await pruneWithRound((store) => Promise.resolve(store.prune(LATE, limits)), 10_000);
      expect(copied).toBe(true);
      expect(ms).toBeGreaterThan(STOP_LIMIT_MS);
    }
  }, 60_000);

  it("stalls no prune step, because the step pauses the worker", async () => {
    for (let run = 0; run < 5; run++) {
      // The delete waits for the time of 40 rounds, and the paused worker does none.
      const { ms, copied, after } = await pruneWithRound(async (store) => (await store.pruneStep(LATE, limits)).pruned, 40 * ROUND_EVERY_MS);
      expect(copied).toBe(false);
      expect(ms).toBeLessThan(STOP_LIMIT_MS);
      expect(after).toBe(true);
    }
  }, 60_000);
});

describe("the start of the log before a prune", () => {
  /** The time of the sync of the header of a log: more than the budget of a prune */
  const SYNC_MS = 60;
  const ROW_MS = 0.016;

  /** What a loop of prune steps saw: each step, and if the intake had two turns between the start of the log and the prune */
  interface Loop {
    readonly steps: readonly PruneStep[];
    readonly turns: readonly boolean[];
    readonly deleted: number;
    readonly rowCostMs: number | undefined;
    readonly longestLogStartMs: number;
  }

  /**
   * This function fills a store, lets the worker copy the full log, and runs prune steps until a step is done. The test
   * clock adds `SYNC_MS` for each start of the log and `ROW_MS` for each deleted row. Thus a start of the log on the main
   * thread in a prune takes that prune past its budget.
   */
  const pruneLoop = async (mode: LogStartMode): Promise<Loop> => {
    logStart.mode = mode;
    let loop: Loop | undefined;
    await inFolder(async (path) => {
      let deleted = 0;
      let first: number | undefined;
      const clock = (): number => {
        const log = logNumber(path);
        first ??= log;
        return startsFrom(first, log) * SYNC_MS + deleted * ROW_MS;
      };
      const store = openStore(path, { checkpoints: "worker", checkpointEveryMs: 60_000, clock });
      let watching = true;
      try {
        await store.checkpointsReady;
        expect(store.checkpointStats().place).toBe("worker");
        store.db.function("count_row", () => {
          deleted++;
          return null;
        });
        store.db.exec("CREATE TEMP TRIGGER spans_count_row AFTER DELETE ON main.spans BEGIN SELECT count_row(); END");
        fill(store);
        // The worker copies the full log, so the next write starts the log again.
        expect((await store.holdForCheckpoints({ maxMs: 10_000 })).end).toBe("caught-up");

        // Each check phase of the event loop notes the log and the deleted rows. Between two check phases, the loop reads
        // its sockets one time. Thus the intake had a turn when two check phases saw the new log with no more deleted rows.
        const seen = new Map<string, number>();
        const watch = (): void => {
          if (!watching) return;
          const state = `${logNumber(path)}:${deleted}`;
          seen.set(state, (seen.get(state) ?? 0) + 1);
          setImmediate(watch);
        };
        watch();

        const steps: PruneStep[] = [];
        const turns: boolean[] = [];
        for (let done = false; !done && steps.length < 400; ) {
          const log = logNumber(path);
          const rows = deleted;
          const step = await store.pruneStep(LATE, { batches: 20, budgetMs: BUDGET_MS });
          steps.push(step);
          turns.push((seen.get(`${(log + 1) >>> 0}:${rows}`) ?? 0) >= 2);
          done = step.pruned.done;
        }
        const stats = store.pruneStats();
        loop = { steps, turns, deleted, rowCostMs: stats.rowCostMs.spans, longestLogStartMs: stats.longestLogStartMs };
      } finally {
        watching = false;
        store.close();
        await store.closed;
      }
    });
    if (loop === undefined) throw new Error("the loop did not run");
    return loop;
  };

  /** This function checks the parts of a loop that do not change with the thread of the start of the log. */
  const expectPrunes = (loop: Loop): void => {
    expect(loop.deleted).toBe(SPANS);
    // At 0.016 ms a row, 4000 rows fit in 64 ms. With the sync in the cost of a row, each prune deletes 16 rows.
    expect(loop.steps.length).toBeLessThanOrEqual(5);
    expect(loop.rowCostMs).toBeCloseTo(ROW_MS, 6);
    for (const step of loop.steps) expect(step.pruned.ms).toBeLessThanOrEqual(BUDGET_MS);
    // The log started before each prune, and the intake had a turn between the two.
    expect(loop.turns.every(Boolean)).toBe(true);
  };

  it("is a write of its own, so its sync adds to no prune and to no cost of a row", async () => {
    const loop = await pruneLoop("none");
    expectPrunes(loop);
    for (const step of loop.steps) {
      expect(step.logStartOn).toBe("main");
      expect(step.logStartMs).toBeCloseTo(SYNC_MS, 6);
    }
    expect(loop.longestLogStartMs).toBeCloseTo(SYNC_MS, 6);
  }, 60_000);

  it("is on the worker when the worker starts the log, so the event loop does not stop for the sync", async () => {
    const loop = await pruneLoop("fake");
    // The main thread did no write that started the log: the test clock gives each such write the time of a sync.
    expect(loop.longestLogStartMs).toBe(0);
    expect(logStart.requests).toBe(loop.steps.length);
    for (const step of loop.steps) {
      expect(step.logStartMs).toBe(0);
      expect(step.logStartOn).toBe("worker");
    }
    expectPrunes(loop);
  }, 60_000);

  it.each(["busy", "fault", "empty", "reject"] as const)("is on the main thread when the log start of the worker gives %s", async (mode) => {
    const loop = await pruneLoop(mode);
    expectPrunes(loop);
    for (const step of loop.steps) {
      expect(step.logStartOn).toBe("main");
      expect(step.logStartMs).toBeCloseTo(SYNC_MS, 6);
    }
    expect(logStart.requests).toBe(loop.steps.length);
  }, 60_000);

  it("is on the worker of the package, when the package has the log start", async (context) => {
    logStart.mode = "real";
    await inFolder(async (path) => {
      openStore(path).close();
      const worker = startCheckpointWorker({ files: [path], onNote: () => undefined });
      const has = typeof (worker as CheckpointWorker & { startLog?: unknown }).startLog === "function";
      await worker.stop();
      // @mark1russell7/sqlite has the log start from 0.10.2. An older version runs the other tests of this group only.
      if (!has) context.skip();
    });
    const loop = await pruneLoop("real");
    expectPrunes(loop);
    for (const step of loop.steps) expect(step.logStartOn).toBe("worker");
    expect(loop.longestLogStartMs).toBe(0);
  }, 60_000);

  it("does not come with the checkpoints at a commit", async () => {
    const store = openStore(":memory:");
    try {
      fill(store);
      const step = await store.pruneStep(LATE);
      expect(step.logStartMs).toBe(0);
      expect(step.logStartOn).toBe("none");
      expect(store.pruneStats().longestLogStartMs).toBe(0);
    } finally {
      store.close();
    }
  });
});
