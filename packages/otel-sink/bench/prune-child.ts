/**
 * One child of the prune gate (refer to `prune-gate.ts`). It opens a copy of a fixture file, prunes the spans past their
 * age and prints one JSON line. `prune.ts` starts it through `freshRun` of rigor-bench, after a fresh copy of the file.
 *
 * - An arm in the mode `full` does one prune with no limit, as the store did before the time budget.
 * - An arm in the mode `budget` does the loop of the retention worker. It does prunes with a time budget until a prune
 *   is done, and the event loop turns between two prunes. The arm `budget` has the worker of checkpoints of the service.
 *   It does each prune as a `pruneStep`: in a pause of the worker, with a hold after a prune with work left.
 *
 * The line has `ms` (the sum of the times of the prunes and of the starts of the log), `rows`, `vacuumMs`, `longestMs`
 * (the longest prune or start of the log), `logStartMs` (the longest start of the log), `calls` and `loopMaxMs`. It
 * also has `steps` (the longest step of each kind over the prunes), `firstMs` (the time of the first prune) and
 * `walBytes` (the size of the write-ahead log after the prunes). Its `checkpoints` gives the place and the notes of the
 * checkpoints. Its `holds` gives the sum of the times of the holds and the count of their ends. Its `logStartsOn` gives
 * the count of the starts of the log on the worker of checkpoints and on the main thread.
 * A child that deletes another count of rows than the fixture has past their age is an error.
 *
 * Usage: `node bench/prune-child.ts --arm <id> --db <file> --case <id>`
 */
import { statSync } from "node:fs";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { setImmediate as turn } from "node:timers/promises";
import { parseArgs } from "node:util";
import { createPrinter } from "@mark1russell7/text/print";
import { openStore, type HoldEnd, type Pruned, type PruneSteps } from "../src/store.ts";
import { AGED_SPANS, BUDGET_BATCHES, BUDGET_MS, isPruneArm, PRUNE_ARMS, PRUNE_NOW_MS, type PruneArm } from "./prune-gate.ts";

const { values } = parseArgs({ options: { arm: { type: "string" }, db: { type: "string" }, case: { type: "string" } }, strict: true });
const id = values.arm ?? "";
if (!isPruneArm(id) || values.db === undefined) throw new RangeError(`Usage: node bench/prune-child.ts --arm <${Object.keys(PRUNE_ARMS).join(" | ")}> --db <file> --case <id>`);
const arm: PruneArm = PRUNE_ARMS[id];

const store = openStore(values.db, { checkpoints: arm.checkpoints, checkpointEveryMs: arm.checkpointEveryMs });
if (arm.cacheKib !== undefined) store.db.exec(`PRAGMA cache_size = -${arm.cacheKib}`);
// The service starts its retention worker after the start of the worker of checkpoints.
await store.checkpointsReady;
if (arm.checkpoints === "worker" && store.checkpointStats().place !== "worker") throw new Error(`the arm ${id} has no worker of checkpoints: ${store.checkpointStats().ended ?? "no end"}`);

// The resolution of 1 ms is the smallest. The histogram gives the longest delay of a timer of the event loop.
const delay = monitorEventLoopDelay({ resolution: 1 });
const calls: Pruned[] = [];
/** The time of the write that started the log before each prune of the loop `step` */
const logStarts: number[] = [];
/** The count of the starts of the log by the thread that did them: the worker of checkpoints, or the main thread */
const logStartsOn = { worker: 0, main: 0 };
delay.enable();
if (arm.mode === "full") calls.push(store.prune(PRUNE_NOW_MS));
else
  for (;;) {
    const limits = { batches: BUDGET_BATCHES, budgetMs: BUDGET_MS };
    // A step stops the event loop two times: for the start of the log, and for the prune. The pause and the hold do not stop it.
    let pruned: Pruned;
    if (arm.loop === "step") {
      const step = await store.pruneStep(PRUNE_NOW_MS, limits);
      logStarts.push(step.logStartMs);
      if (step.logStartOn !== "none") logStartsOn[step.logStartOn]++;
      pruned = step.pruned;
    } else pruned = store.prune(PRUNE_NOW_MS, limits);
    calls.push(pruned);
    if (pruned.done) break;
    await turn();
    if (arm.loop === "hold") await store.holdForCheckpoints();
  }
delay.disable();
// The size of the log before the close: the close of the last connection does a checkpoint.
const walBytes = statSync(`${values.db}-wal`, { throwIfNoEntry: false })?.size ?? 0;
const { place, notes, holds: ends, holdMs } = store.checkpointStats();
const holds: { readonly ms: number; readonly ends: { readonly [end in HoldEnd]: number } } = { ms: holdMs, ends };
store.close();
// The thread of the worker of checkpoints keeps the process alive until it stops.
await store.closed;

const rows = calls.reduce((sum, pruned) => sum + pruned.spans.aged, 0);
if (rows !== AGED_SPANS) throw new Error(`the arm ${id} deleted ${rows} spans, not the ${AGED_SPANS} spans past their age of the fixture`);
const logStartMs = logStarts.length === 0 ? undefined : Math.max(...logStarts);
// The time of the loop holds the starts of the log, so the time gate still reads each write of the loop.
const ms = calls.reduce((sum, pruned) => sum + pruned.ms, 0) + logStarts.reduce((sum, start) => sum + start, 0);
const vacuumMs = calls.reduce((sum, pruned) => sum + pruned.vacuumMs, 0);
const longestMs = Math.max(...calls.map((pruned) => pruned.ms), ...logStarts);
// A histogram with no sample gives 0 as its max.
const loopMaxMs = delay.max / 1e6;
const kinds = ["statement", "commit", "sweep", "vacuum"] as const;
const steps = Object.fromEntries(kinds.map((kind) => [kind, Math.max(...calls.map((pruned) => pruned.steps[kind]))])) as unknown as PruneSteps;
const firstMs = calls[0]?.ms ?? 0;
createPrinter({ out: process.stdout, err: process.stderr }).line(JSON.stringify({ ms, rows, vacuumMs, longestMs, calls: calls.length, loopMaxMs, steps, logStartMs, firstMs, walBytes, checkpoints: { place, notes }, holds, logStartsOn }));
