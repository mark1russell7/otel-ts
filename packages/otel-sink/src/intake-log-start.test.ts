/**
 * An export does not stop the event loop when the thread of the log start holds the write lock. A second connection
 * holds the lock, so the thread waits for it, and only a timer of the event loop gives the lock back. An insert on the
 * main thread at that time stops the loop: the timer cannot fire, and SQLite answers "database is locked" after its
 * busy timeout. An export that waits for `writable` lets the timer fire.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { embeddedProcess, localDev, service } from "@mark1russell7/service";
import { probeServer } from "@mark1russell7/service/http";
import { openDatabase } from "@mark1russell7/sqlite";
import { describe, expect, it } from "vitest";
import { watchListens } from "../test/listens.test-util.ts";
import { attachApi } from "./api.ts";
import { metrics } from "./fixtures.test-util.ts";
import { openStore, type Store } from "./store.ts";

const HELD_MS = 300;
const s = (value: number) => ({ value, unit: "s" });

/** This function starts the API of a store on a free port. It gives the port and the stop. */
const serve = async (store: Store): Promise<{ port: number; stop: () => Promise<unknown> }> => {
  const ports: number[] = [];
  const stopWatch = watchListens((port) => ports.push(port));
  const life = await attachApi(service("intake").dependency("store", { system: null, knobs: {}, operations: {} }, { connect: async () => undefined, close: async () => undefined }), { port: 0, store: () => store })
    .healthServer(probeServer({ port: 0, server_retry_after: s(1) }))
    .readiness({ type: "debounce", interval: s(5), failAfter: 3, recoverAfter: 1 })
    .liveness({ type: "window", failAfter: s(45) })
    .startup(s(30))
    .profile(localDev)
    .run({ process: embeddedProcess() });
  stopWatch();
  // The server of the probes listens first.
  return { port: ports[1]!, stop: () => life.shutdown("the test ended") };
};

describe("an export at the time of a log start", () => {
  it("waits for the write lock with no stop of the event loop, and the store keeps its rows", async () => {
    const folder = mkdtempSync(join(tmpdir(), "otel-sink-intake-"));
    const path = join(folder, "sink.db");
    const store = openStore(path, { checkpoints: "worker", checkpointEveryMs: 60_000 });
    const other = openDatabase(path, { busyTimeoutMs: 5000 });
    const api = await serve(store);
    let step: Promise<unknown> | undefined;
    try {
      await store.checkpointsReady;
      // The first step starts the thread, so the next step goes to the write at once.
      await store.pruneStep(Date.now());
      other.exec("BEGIN IMMEDIATE");
      step = store.pruneStep(Date.now());
      // The thread takes the start, and it waits for the lock.
      await new Promise((resolve) => setTimeout(resolve, 100));
      let released = false;
      setTimeout(() => {
        released = true;
        other.exec("COMMIT");
      }, HELD_MS);
      const answer = await fetch(`http://127.0.0.1:${api.port}/v1/metrics`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(metrics(Date.now())),
      });
      expect([answer.status, released]).toEqual([200, true]);
      expect(Number(store.db.prepare("SELECT count(*) AS n FROM points").get()?.["n"])).toBeGreaterThan(0);
    } finally {
      await step;
      await api.stop();
      other.close();
      store.close();
      await store.closed;
      rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }, 30_000);

  it("needs no wait when no log start runs", async () => {
    const store = openStore(":memory:");
    try {
      let ready = false;
      void store.writable().then(() => (ready = true));
      await Promise.resolve();
      await Promise.resolve();
      expect(ready).toBe(true);
    } finally {
      store.close();
    }
  });
});
