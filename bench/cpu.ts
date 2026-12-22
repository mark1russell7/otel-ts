/**
 * The CPU gate of the entry `/node/profile` (see `bench/cpu-gate.ts`). Build the package first: the children load `dist`.
 *
 * Usage:
 * - `node bench/cpu.ts measure <job> [rounds]` runs the pairs (`plain`, the arm) and (`plain`, `plain`) of each arm of
 *   `CPU_ARMS` on each case of the arm, with `freshRun()`. It writes one JSON line for each record, then one line with the computer.
 * - `node bench/cpu.ts verdict <folder>` reads each `records.jsonl` in the folder. The margin of the arm `profile`
 *   comes from the variable `CPU_MARGIN`, a ratio above 1, for example `1.05`. `HEAP_MARGIN` and `SPANS_MARGIN` are the margins
 *   of the arms `heap` and `spans`. Without `HEAP_MARGIN`, a heap capture has the budget `CPU_MARGIN`. An arm with no margin
 *   only reports, and it prints the margin of 5 jobs or more.
 *   `CPU_ENGINES_STAMP` is the stamp of the engines that the margin came from. A run on other engines names each change.
 *   `GATE_RECORD_DIR` is the folder of the gate record. Without it, the read writes no record.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gateLine, gateRecord, gateRunPlace, writeGateLine, writeGateRecord, writeGateVerdict, type JobRecords, type PairedTime } from "@mark1russell7/rigor-bench";
import { lockClosure } from "@mark1russell7/rigor-bench/code-stamp";
import { freshRun } from "@mark1russell7/rigor-bench/fresh";
import { createPrinter } from "@mark1russell7/text/print";
import { CPU_ARMS, CPU_ENGINES, cpuMarginOf, cpuRead, cpuRecordCases, type CpuArm } from "./cpu-gate.ts";
import { engineStamp, stampChanges } from "./memory-gate.ts";

const CHILD = fileURLToPath(new URL("./cpu-child.ts", import.meta.url));
const LOCK = fileURLToPath(new URL("../pnpm-lock.yaml", import.meta.url));
const DEFAULT_ROUNDS = 24;
const out = createPrinter({ out: process.stdout, err: process.stderr });

/** The record of one pair in `records.jsonl` */
interface PairRecord extends PairedTime {
  readonly record: "pair";
  readonly job: string;
  readonly pair: string;
  /** The arm of the run. A record from before the arms has no field, and it is of the arm `profile`. */
  readonly arm?: string;
}

/** This function measures one arm of one job and prints its records. */
async function measureArm(arm: CpuArm, job: string, rounds: number): Promise<void> {
  const index = Number(job);
  const command = (id: string): string[] => [process.execPath, CHILD, "--arm", id];
  const run = await freshRun({
    base: { id: "plain", command: command("plain") },
    candidates: [{ id: arm.id, command: command(arm.id) }],
    cases: arm.cases,
    rounds,
    // The rounds are global over the jobs, so the merged records have one record of each case and round.
    roundOffset: Number.isSafeInteger(index) && index > 0 ? (index - 1) * rounds : 0,
    job,
    warmUp: 1,
  });
  for (const [pair, records] of Object.entries(run.pairs)) {
    for (const record of records) {
      const extra = { a: record.fields?.a.extra, b: record.fields?.b.extra };
      out.line(JSON.stringify({ record: "pair", job, arm: arm.id, pair, case: record.case, round: record.round, first: record.first, a: record.a, b: record.b, samples: extra.b?.["samples"], bytes: extra.b?.["bytes"] }));
    }
  }
  out.line(JSON.stringify({ record: "env", job, arm: arm.id, env: run.env, skipped: run.skipped }));
}

/** This function measures one job: each arm in turn. */
async function measure(job: string, rounds: number): Promise<void> {
  for (const arm of CPU_ARMS) await measureArm(arm, job, rounds);
}

/** This function tells if a parsed line is the record of a pair. `caseRatios` checks each time again. */
function isPairRecord(line: unknown): line is PairRecord {
  if (typeof line !== "object" || line === null) return false;
  const record = line as Readonly<Record<string, unknown>>;
  return record["record"] === "pair" && typeof record["job"] === "string" && typeof record["pair"] === "string" && typeof record["round"] === "number";
}

/** This function gives the records of one arm of each job in the files `records.jsonl` of a folder and its folders. */
function jobsIn(folder: string, arm: CpuArm): JobRecords[] {
  const jobs = new Map<string, { candidate: PairedTime[]; aa: PairedTime[] }>();
  for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || entry.name !== "records.jsonl") continue;
    for (const text of readFileSync(join(entry.parentPath, entry.name), "utf8").split("\n")) {
      if (text.trim() === "") continue;
      const line: unknown = JSON.parse(text);
      if (!isPairRecord(line) || (line.arm ?? "profile") !== arm.id) continue;
      const job = jobs.get(line.job) ?? { candidate: [], aa: [] };
      const time: PairedTime = { case: line.case, round: line.round, first: line.first, a: line.a, b: line.b };
      if (line.pair === arm.id) job.candidate.push(time);
      else if (line.pair === "plain~aa") job.aa.push(time);
      jobs.set(line.job, job);
    }
  }
  return [...jobs].map(([job, records]) => ({ job, ...records }));
}

/** This function reads the jobs of a folder against the margin of each arm, prints the reads and sets the gate. */
function verdict(folder: string): void {
  for (const arm of CPU_ARMS) armVerdict(folder, arm);
}

/** This function reads the jobs of a folder against the margin of one arm. */
function armVerdict(folder: string, arm: CpuArm): void {
  const jobs = jobsIn(folder, arm);
  const margin = cpuMarginOf(arm, process.env);
  const stamp = engineStamp(lockClosure(readFileSync(LOCK, "utf8"), ".", CPU_ENGINES));
  const recorded = process.env["CPU_ENGINES_STAMP"] ?? "";
  if (margin !== undefined && recorded === "") throw new RangeError("Give CPU_ENGINES_STAMP with CPU_MARGIN: the stamp of the engines that the margin came from. A read with no margin prints it.");
  const read = cpuRead(jobs, margin);
  for (const item of read.ratios) {
    out.line(JSON.stringify({ record: "ratio", arm: arm.id, ...item }));
    out.line(`job ${item.job}, ${item.case}: ${arm.id} / plain ${item.ratio.toFixed(4)}, A/A ${item.aaRatio?.toFixed(4) ?? "none"}, ${item.rounds} rounds`);
  }
  out.line(JSON.stringify({ record: "run limit", arm: arm.id, jobs: jobs.length, derived: read.derived, ratio: read.derived === undefined ? undefined : Math.exp(read.derived.limit) }));
  out.line(JSON.stringify({ record: "engines", stamp }));
  if (read.gate === undefined || margin === undefined) {
    const words = read.derived === undefined ? "fewer than 5 jobs give no margin" : `the jobs give the margin ${arm.marginEnv}: "${Math.exp(read.derived.limit).toFixed(4)}"`;
    out.line(`gate ${arm.id}: no margin, so the read only reports: ${words}. The stamp of these engines: CPU_ENGINES_STAMP: "${stamp}"`);
    return;
  }
  for (const item of read.gate.cases) out.line(`${item.case}: ${item.outcome}. ${item.reason}`);
  const outcome = read.gate.outcome === "pass" ? "within" : read.gate.outcome === "block" ? "beyond" : "cannot decide";
  writeGateLine(gateLine([{ case: `${arm.id} cpu`, outcome }], { title: arm.id === "profile" ? "node/profile CPU" : `node/profile CPU, ${arm.id}`, enforced: true, reason: `${arm.capture} adds at most ${((Math.exp(margin) - 1) * 100).toFixed(1)} % of CPU time to a fixed work, over ${jobs.length} jobs` }));
  writeGateVerdict(read.gate.outcome);
  const [gateId, title] = arm.id === "profile" ? ["node-profile-cpu", "node/profile CPU"] : [`node-profile-cpu-${arm.id}`, `node/profile CPU, ${arm.id}`];
  writeGateRecord(gateRecord({ gate: gateId, title, enforced: true, at: new Date(), ...gateRunPlace(process.env), cases: cpuRecordCases(read, margin) }));
  out.line(`gate ${arm.id}: ${read.gate.outcome}. ${read.gate.reason}`);
  const changes = stampChanges(recorded, stamp);
  if (changes.length > 0) {
    // A pass on other engines holds, but its margin is old. A fail on other engines can come from the engines, not from the change.
    const words = `The margin came from other engines: ${changes.join("; ")}.`;
    if (read.gate.outcome === "pass") out.line(`::warning title=CPU gate%3A old margin::${words} Set the margin again from 5 runs or more.`);
    else out.line(`::error title=CPU gate%3A old margin::${words} This change of the engines can be the cause. To set the margin again, empty ${arm.marginEnv}: the read prints it.`);
  }
  if (read.gate.outcome !== "pass") process.exitCode = 1;
}

const [mode, first, second] = process.argv.slice(2);
if (mode === "measure" && first !== undefined) await measure(first, second === undefined ? DEFAULT_ROUNDS : Number(second));
else if (mode === "verdict" && first !== undefined) verdict(first);
else throw new Error("Usage: node bench/cpu.ts measure <job> [rounds] | verdict <folder>");
