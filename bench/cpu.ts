/**
 * The CPU gate of the entry `/node/profile` (see `bench/cpu-gate.ts`). Build the package first: the children load `dist`.
 *
 * Usage:
 * - `node bench/cpu.ts measure <job> [rounds]` runs the pairs (`plain`, `profile`) and (`plain`, `plain`) on each case
 *   with `freshRun()`. It writes one JSON line for each record, then one line with the computer.
 * - `node bench/cpu.ts verdict <folder>` reads each `records.jsonl` in the folder. The margin comes from the variable
 *   `CPU_MARGIN`, a ratio above 1, for example `1.05`. Without it, the read only reports, and it prints the margin of 5 jobs or more.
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
import { CPU_CASES, CPU_ENGINES, cpuRead, cpuRecordCases } from "./cpu-gate.ts";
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
}

/** This function measures one job and prints its records. */
async function measure(job: string, rounds: number): Promise<void> {
  const index = Number(job);
  const command = (arm: string): string[] => [process.execPath, CHILD, "--arm", arm];
  const run = await freshRun({
    base: { id: "plain", command: command("plain") },
    candidates: [{ id: "profile", command: command("profile") }],
    cases: CPU_CASES,
    rounds,
    // The rounds are global over the jobs, so the merged records have one record of each case and round.
    roundOffset: Number.isSafeInteger(index) && index > 0 ? (index - 1) * rounds : 0,
    job,
    warmUp: 1,
  });
  for (const [pair, records] of Object.entries(run.pairs)) {
    for (const record of records) {
      const extra = { a: record.fields?.a.extra, b: record.fields?.b.extra };
      out.line(JSON.stringify({ record: "pair", job, pair, case: record.case, round: record.round, first: record.first, a: record.a, b: record.b, samples: extra.b?.["samples"], bytes: extra.b?.["bytes"] }));
    }
  }
  out.line(JSON.stringify({ record: "env", job, env: run.env, skipped: run.skipped }));
}

/** This function tells if a parsed line is the record of a pair. `caseRatios` checks each time again. */
function isPairRecord(line: unknown): line is PairRecord {
  if (typeof line !== "object" || line === null) return false;
  const record = line as Readonly<Record<string, unknown>>;
  return record["record"] === "pair" && typeof record["job"] === "string" && typeof record["pair"] === "string" && typeof record["round"] === "number";
}

/** This function gives the records of each job in the files `records.jsonl` of a folder and its folders. */
function jobsIn(folder: string): JobRecords[] {
  const jobs = new Map<string, { candidate: PairedTime[]; aa: PairedTime[] }>();
  for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || entry.name !== "records.jsonl") continue;
    for (const text of readFileSync(join(entry.parentPath, entry.name), "utf8").split("\n")) {
      if (text.trim() === "") continue;
      const line: unknown = JSON.parse(text);
      if (!isPairRecord(line)) continue;
      const job = jobs.get(line.job) ?? { candidate: [], aa: [] };
      const time: PairedTime = { case: line.case, round: line.round, first: line.first, a: line.a, b: line.b };
      if (line.pair === "profile") job.candidate.push(time);
      else if (line.pair === "plain~aa") job.aa.push(time);
      jobs.set(line.job, job);
    }
  }
  return [...jobs].map(([job, records]) => ({ job, ...records }));
}

/** This function reads the margin of the gate from `CPU_MARGIN`, a ratio above 1, as a log. */
function marginOf(): number | undefined {
  const text = process.env["CPU_MARGIN"];
  if (text === undefined || text === "") return undefined;
  const ratio = Number(text);
  if (!(Number.isFinite(ratio) && ratio > 1)) throw new RangeError(`CPU_MARGIN is a ratio above 1, for example 1.05, not ${JSON.stringify(text)}.`);
  return Math.log(ratio);
}

/** This function reads the jobs of a folder against the margin, prints the read and sets the gate. */
function verdict(folder: string): void {
  const jobs = jobsIn(folder);
  const margin = marginOf();
  const stamp = engineStamp(lockClosure(readFileSync(LOCK, "utf8"), ".", CPU_ENGINES));
  const recorded = process.env["CPU_ENGINES_STAMP"] ?? "";
  if (margin !== undefined && recorded === "") throw new RangeError("Give CPU_ENGINES_STAMP with CPU_MARGIN: the stamp of the engines that the margin came from. A read with no margin prints it.");
  const read = cpuRead(jobs, margin);
  for (const item of read.ratios) {
    out.line(JSON.stringify({ record: "ratio", ...item }));
    out.line(`job ${item.job}, ${item.case}: profile / plain ${item.ratio.toFixed(4)}, A/A ${item.aaRatio?.toFixed(4) ?? "none"}, ${item.rounds} rounds`);
  }
  out.line(JSON.stringify({ record: "run limit", jobs: jobs.length, derived: read.derived, ratio: read.derived === undefined ? undefined : Math.exp(read.derived.limit) }));
  out.line(JSON.stringify({ record: "engines", stamp }));
  if (read.gate === undefined || margin === undefined) {
    const words = read.derived === undefined ? "fewer than 5 jobs give no margin" : `the jobs give the margin CPU_MARGIN: "${Math.exp(read.derived.limit).toFixed(4)}"`;
    out.line(`gate: no margin, so the read only reports: ${words}. The stamp of these engines: CPU_ENGINES_STAMP: "${stamp}"`);
    return;
  }
  for (const item of read.gate.cases) out.line(`${item.case}: ${item.outcome}. ${item.reason}`);
  const outcome = read.gate.outcome === "pass" ? "within" : read.gate.outcome === "block" ? "beyond" : "cannot decide";
  writeGateLine(gateLine([{ case: "profile cpu", outcome }], { title: "node/profile CPU", enforced: true, reason: `a capture adds at most ${((Math.exp(margin) - 1) * 100).toFixed(1)} % of CPU time to a fixed work, over ${jobs.length} jobs` }));
  writeGateVerdict(read.gate.outcome);
  writeGateRecord(gateRecord({ gate: "node-profile-cpu", title: "node/profile CPU", enforced: true, at: new Date(), ...gateRunPlace(process.env), cases: cpuRecordCases(read, margin) }));
  out.line(`gate: ${read.gate.outcome}. ${read.gate.reason}`);
  const changes = stampChanges(recorded, stamp);
  if (changes.length > 0) {
    // A pass on other engines holds, but its margin is old. A fail on other engines can come from the engines, not from the change.
    const words = `The margin came from other engines: ${changes.join("; ")}.`;
    if (read.gate.outcome === "pass") out.line(`::warning title=CPU gate%3A old margin::${words} Set the margin again from 5 runs or more.`);
    else out.line(`::error title=CPU gate%3A old margin::${words} This change of the engines can be the cause. To set the margin again, empty CPU_MARGIN: the read prints it.`);
  }
  if (read.gate.outcome !== "pass") process.exitCode = 1;
}

const [mode, first, second] = process.argv.slice(2);
if (mode === "measure" && first !== undefined) await measure(first, second === undefined ? DEFAULT_ROUNDS : Number(second));
else if (mode === "verdict" && first !== undefined) verdict(first);
else throw new Error("Usage: node bench/cpu.ts measure <job> [rounds] | verdict <folder>");
