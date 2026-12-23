/**
 * The stops of a prune that come from the checkpoints of the write-ahead log, with no real disk time.
 *
 * - A round of the worker in a delete: a trigger holds the delete until the worker copied pages of the log, and only then
 *   the test clock adds the stall. Thus the stall comes on each run with no pause, not on 1 run of 15.
 * - The start of a log: SQLite syncs the header of a log that starts again, on the thread of the write. The header has a
 *   salt that grows by 1 at each start, and the test clock adds the time of one sync for each start.
 */
import { closeSync, mkdtempSync, openSync, readSync, rmSync } from "node:fs";
import { endianness, tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@mark1russell7/sqlite";
import { describe, expect, it } from "vitest";
import { traces } from "./fixtures.test-util.ts";
import { spanRows } from "./otlp.ts";
import { openStore, type Store } from "./store.ts";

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
 * This function gives the first salt of the header of the log. It grows by 1 at each start of the log, on each connection.
 * The checkpoint sequence number is not a measure: each connection counts its own starts, so a new connection writes 1.
 */
const logSalt = (path: string): number => wordOf(`${path}-wal`, 16).readUInt32BE();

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

  it("is a write of its own, so its sync adds to no prune and to no cost of a row", async () => {
    await inFolder(async (path) => {
      let deleted = 0;
      // The first salt is random, so the test counts the starts from it.
      let firstSalt: number | undefined;
      const logNumber = (): number => (firstSalt === undefined ? 0 : (logSalt(path) - firstSalt) >>> 0);
      const store = openStore(path, { checkpoints: "worker", checkpointEveryMs: 60_000, clock: () => logNumber() * SYNC_MS + deleted * ROW_MS });
      let watching = true;
      try {
        await store.checkpointsReady;
        firstSalt = logSalt(path);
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
        const turns = new Map<string, number>();
        const watch = (): void => {
          if (!watching) return;
          const state = `${logNumber()}:${deleted}`;
          turns.set(state, (turns.get(state) ?? 0) + 1);
          setImmediate(watch);
        };
        watch();

        let steps = 0;
        for (let done = false; !done && steps < 400; steps++) {
          const log = logNumber();
          const rows = deleted;
          const step = await store.pruneStep(LATE, { batches: 20, budgetMs: BUDGET_MS });
          expect(step.logStartMs).toBeCloseTo(SYNC_MS, 6);
          expect(step.pruned.ms).toBeLessThanOrEqual(BUDGET_MS);
          expect(turns.get(`${log + 1}:${rows}`) ?? 0).toBeGreaterThanOrEqual(2);
          done = step.pruned.done;
        }
        expect(deleted).toBe(SPANS);
        // At 0.016 ms a row, 4000 rows fit in 64 ms. With the sync in the cost of a row, each prune deletes 16 rows.
        expect(steps).toBeLessThanOrEqual(5);
        expect(store.pruneStats().rowCostMs.spans).toBeCloseTo(ROW_MS, 6);
        expect(store.pruneStats().longestLogStartMs).toBeCloseTo(SYNC_MS, 6);
      } finally {
        watching = false;
        store.close();
        await store.closed;
      }
    });
  }, 60_000);

  it("does not come with the checkpoints at a commit", async () => {
    const store = openStore(":memory:");
    try {
      fill(store);
      expect((await store.pruneStep(LATE)).logStartMs).toBe(0);
      expect(store.pruneStats().longestLogStartMs).toBe(0);
    } finally {
      store.close();
    }
  });
});
