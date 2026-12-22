/**
 * One child of the CPU gate of the entry `/node/profile` (see `bench/cpu-gate.ts`). Build the package first: the child
 * loads `dist`.
 *
 * The child does a fixed CPU-bound work in 100 steps, with a turn of the event loop between the steps. It prints one
 * JSON line: `ms` is the CPU time of the process during the work, in milliseconds, user and system, for all threads.
 *
 * - The arm `plain` does the work only.
 * - The arm `heap` does the same work during a capture of `captureHeapProfile()`, at the default sampling interval, with
 *   the stop and the conversion.
 * - The arm `spans` is the arm `profile` with the option `spans`, thus also the record of the active span.
 * - The arm `profile` does the same work during a capture of `captureCpuProfile()`, at the default sampling interval.
 *   After the work, it stops the capture and turns the profile into the JSON of OTLP profiles. Thus its time holds the
 *   start of the inspector session, the samples of the profiler thread, the stop and the conversion.
 *
 * Each arm loads the entry and does one untimed step first, so the two arms time the same compiled code.
 *
 * Usage: `node bench/cpu-child.ts --arm plain|profile|heap|spans --case flat|deep|allocate|await`
 */
import { setImmediate as nextTurn } from "node:timers/promises";
import { createPrinter } from "@mark1russell7/text/print";

/** The built entry. The path is a value and not a literal, so the typecheck does not need a build. */
const NODE_PROFILE = "../dist/node-profile.js";

/** The count of the steps of the work */
const STEPS = 100;

/** The depth of the recursion of the case `deep` */
const DEPTH = 64;

/** The count of the iterations of the case `flat` in one step */
const FLAT_ITERATIONS = 400_000;

const argument = (name: string): string | undefined => {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
};

/**
 * The count of the objects of the case `allocate` in one step. The work then takes approximately 400 ms, as long as the
 * other cases. On a shorter work, the start and the stop of the inspector are the largest part of the cost.
 */
const OBJECTS = 400_000;

/** The count of the awaits of the case `await` in one step. With the work between them, one await comes each 20 µs or so. */
const AWAITS = 200;

/** One step of the case `flat`: one hot loop */
function flatStep(): number {
  let sum = 0;
  for (let i = 0; i < FLAT_ITERATIONS; i++) sum += Math.sqrt(sum + i);
  return sum;
}

/** The recursion of the case `deep`: the leaf does the work of a quarter of a flat step */
function deepFrame(depth: number): number {
  if (depth === 0) {
    let sum = 0;
    for (let i = 0; i < FLAT_ITERATIONS / 4; i++) sum += Math.sqrt(sum + i);
    return sum;
  }
  return deepFrame(depth - 1) + depth;
}

/** One step of the case `deep`: four recursions, so a step has the work of a flat step */
function deepStep(): number {
  let sum = 0;
  for (let i = 0; i < 4; i++) sum += deepFrame(DEPTH);
  return sum;
}

/** One step of the case `allocate`: objects that the garbage collector frees */
function allocateStep(): number {
  let sum = 0;
  for (let i = 0; i < OBJECTS; i++) {
    const item = { index: i, text: `item ${i}`, list: [i, i + 1, i + 2] };
    sum += item.list.length + item.text.length;
  }
  return sum;
}

/** One step of the case `await`: the work of a flat step in parts, with an await after each part */
async function awaitStep(): Promise<number> {
  let sum = 0;
  for (let i = 0; i < AWAITS; i++) {
    for (let j = 0; j < FLAT_ITERATIONS / AWAITS; j++) sum += Math.sqrt(sum + j);
    await Promise.resolve();
  }
  return sum;
}

const STEP_OF: Readonly<Record<string, (() => number | Promise<number>) | undefined>> = { flat: flatStep, deep: deepStep, allocate: allocateStep, await: awaitStep };

const arm = argument("--arm");
const kind = argument("--case");
if (arm !== "plain" && arm !== "profile" && arm !== "heap" && arm !== "spans") throw new Error(`cpu-child: the arm is plain, profile, heap or spans, not ${JSON.stringify(arm)}.`);
const step = STEP_OF[kind ?? ""];
if (step === undefined) throw new Error(`cpu-child: the case is flat, deep, allocate or await, not ${JSON.stringify(kind)}.`);

const { captureCpuProfile, captureHeapProfile, cpuProfileToOtlp, heapProfileToOtlp } = (await import(NODE_PROFILE)) as typeof import("../src/node-profile.ts");
let sink = await step();

const before = process.cpuUsage();
const stopping = new AbortController();
const { signal } = stopping;
const capturing = arm === "profile" || arm === "spans" ? captureCpuProfile({ durationMs: 600_000, signal, spans: arm === "spans" }) : undefined;
const heapCapturing = arm === "heap" ? captureHeapProfile({ durationMs: 600_000, signal }) : undefined;
for (let index = 0; index < STEPS; index++) {
  // A case with no promise has no await in the timed work, so its cost stays the cost of the step.
  const work = step();
  sink += typeof work === "number" ? work : await work;
  await nextTurn();
}
let samples = 0;
let bytes = 0;
if (capturing !== undefined) {
  stopping.abort();
  const { profile, ...facts } = await capturing;
  samples = profile.samples?.length ?? 0;
  bytes = JSON.stringify(cpuProfileToOtlp(profile, facts)).length;
}
if (heapCapturing !== undefined) {
  stopping.abort();
  const { profile, ...facts } = await heapCapturing;
  samples = profile.samples?.length ?? 0;
  bytes = JSON.stringify(heapProfileToOtlp(profile, facts)).length;
}
const used = process.cpuUsage(before);
const ms = (used.user + used.system) / 1000;
// A capture with no sample did not run, so the time of the arm tells nothing.
if (arm !== "plain" && samples === 0) throw new Error("cpu-child: the capture has no sample.");
createPrinter({ out: process.stdout, err: process.stderr }).line(JSON.stringify({ ms, samples, bytes, work: sink % 1000 }));
