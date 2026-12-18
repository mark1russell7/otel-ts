/**
 * The stops of a prune that come from the checkpoints of the write-ahead log, with no real disk time.
 *
 * - A round of the worker in a delete: a trigger holds the delete until the worker copied pages of the log, and only then
 *   the test clock adds the stall. Thus the stall comes on each run with no pause, not on 1 run of 15.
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
