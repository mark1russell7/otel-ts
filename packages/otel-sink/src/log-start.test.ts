/**
 * The start of the write-ahead log does not hold the event loop. A second connection holds the write lock, and only a
 * timer of the event loop gives it back. A start on the main thread waits for the lock, so the timer cannot fire, and
 * SQLite answers "database is locked" after its busy timeout. A start on the thread lets the timer fire.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@mark1russell7/sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startLogStarter } from "./log-start.ts";
import { openStore } from "./store.ts";

let folder = "";
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "otel-sink-log-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

const HELD_MS = 300;

describe("the start of the log of a prune step", () => {
  it("lets the event loop turn while the write waits", async () => {
    const path = join(folder, "sink.db");
    const store = openStore(path, { checkpoints: "worker", checkpointEveryMs: 60_000 });
    const other = openDatabase(path, { busyTimeoutMs: 5000 });
    try {
      await store.checkpointsReady;
      // The first step starts the thread, so the next step measures only the write.
      await store.pruneStep(Date.now());
      const version = store.db.prepare("PRAGMA user_version").get();

      other.exec("BEGIN IMMEDIATE");
      let released = false;
      setTimeout(() => {
        released = true;
        other.exec("COMMIT");
      }, HELD_MS);
      const step = await store.pruneStep(Date.now());

      expect(released).toBe(true);
      // The write waited for the lock: at least the half of the hold, because the step pauses the worker before the write.
      expect(step.logStartMs).toBeGreaterThan(HELD_MS / 2);
      expect(store.pruneStats().longestLogStartMs).toBeGreaterThanOrEqual(step.logStartMs);
      expect(store.db.prepare("PRAGMA user_version").get()).toEqual(version);
    } finally {
      other.close();
      store.close();
      await store.closed;
    }
  }, 30_000);
});

describe("startLogStarter", () => {
  it("rejects a start of a file that SQLite cannot open, and it takes the next start", async () => {
    const starter = startLogStarter(folder);
    try {
      await starter.ready;
      await expect(starter.start()).rejects.toThrow(/unable to open/);
      await expect(starter.start()).rejects.toThrow(/unable to open/);
    } finally {
      await starter.stop();
    }
  });

  it("rejects a start after the stop, and a start that the stop cuts", async () => {
    const starter = startLogStarter(join(folder, "sink.db"));
    const cut = expect(starter.start()).rejects.toThrow("the thread that starts the log ended");
    await starter.stop();
    await cut;
    await expect(starter.start()).rejects.toThrow("the thread that starts the log ended");
  });
});
