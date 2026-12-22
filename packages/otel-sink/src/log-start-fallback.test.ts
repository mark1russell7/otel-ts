/** A prune step whose thread of the log start does not run does the write on the main thread, so the prune goes on. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { traces } from "./fixtures.test-util.ts";
import type { LogStarter } from "./log-start.ts";
import { spanRows } from "./otlp.ts";
import { openStore } from "./store.ts";

const starts = vi.hoisted(() => ({ count: 0 }));
vi.mock("./log-start.ts", () => ({
  startLogStarter: (): LogStarter => ({
    ready: Promise.resolve(),
    start: () => {
      starts.count++;
      return Promise.reject(new Error("no thread"));
    },
    stop: () => Promise.resolve(),
  }),
}));

it("does the write on the main thread when the thread fails", async () => {
  const folder = mkdtempSync(join(tmpdir(), "otel-sink-log-"));
  const store = openStore(join(folder, "sink.db"), { checkpoints: "worker", checkpointEveryMs: 60_000 });
  try {
    await store.checkpointsReady;
    store.insert({ spans: spanRows(traces([{ trace: 1, span: 1, startMs: 1000, durationMs: 1 }])) });
    const step = await store.pruneStep(Date.now());
    expect(starts.count).toBe(1);
    expect(step.logStartMs).toBeGreaterThan(0);
    expect(step.pruned.spans.aged).toBe(1);
  } finally {
    store.close();
    await store.closed;
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
