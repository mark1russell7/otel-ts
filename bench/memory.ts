/**
 * The memory gate of the entry `/node/context` (see `bench/memory-gate.ts`). Build the package first: the children load `dist`.
 *
 * Usage:
 * - `node bench/memory.ts measure <job> [rounds]` starts one fresh child for each arm in each round. It writes one JSON
 *   line for each child, then one line with the computer.
 * - `node bench/memory.ts verdict <folder>` reads each `records.jsonl` in the folder. The limits come from the variables
 *   `MEMORY_RSS_LIMIT`, `MEMORY_RSS_AA`, `MEMORY_HEAP_LIMIT` and `MEMORY_HEAP_AA`, in bytes. Without them, the read only reports.
 *   `MEMORY_ENGINES` is the stamp of the engines that the limits came from, with `node@<version>`. A run on other engines
 *   names each change. A run whose jobs had two versions of Node.js has no read.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gateLine, writeGateLine, writeGateVerdict } from "@mark1russell7/rigor-bench";
import { lockClosure } from "@mark1russell7/rigor-bench/code-stamp";
import { freshArms } from "@mark1russell7/rigor-bench/fresh";
import { createPrinter } from "@mark1russell7/text/print";
import { ARMS, ENGINES, engineStamp, memoryRead, nodeVersions, nodeVersionsText, stampChanges, type JobNode, type MemoryChild, type MemoryLimits } from "./memory-gate.ts";

const CHILD = fileURLToPath(new URL("./memory-child.ts", import.meta.url));
const LOCK = fileURLToPath(new URL("../pnpm-lock.yaml", import.meta.url));
const MIB = 1024 * 1024;
const out = createPrinter({ out: process.stdout, err: process.stderr });

/** The record of one child in `records.jsonl`. */
interface ChildRecord extends MemoryChild {
  readonly record: "child";
  readonly job: string;
}

/** This function measures one job and prints its records. */
async function measure(job: string, rounds: number | undefined): Promise<void> {
  const run = await freshArms({
    arms: ARMS,
    aa: ["api-a", "api-b"],
    // One thread: else a background compile or GC task ends before the read in some children and after it in others.
    command: [process.execPath, "--expose-gc", "--single-threaded", CHILD],
    args: (id) => ["--case", id],
    job,
    warmUp: 1,
    ...(rounds === undefined ? {} : { rounds }),
  });
  for (const warning of run.warnings) out.warn(warning);
  for (const child of run.processes) {
    // The runner keeps each field of the child line that it does not know in `extra`.
    const extra = child.fields?.extra;
    out.line(JSON.stringify({ record: "child", job, arm: child.arm, case: child.case, round: child.round, position: child.position, ms: child.ms, rss: extra?.["rss"], heap: extra?.["heap"] }));
  }
  out.line(JSON.stringify({ record: "env", job, env: run.env, rounds: run.rounds, balanced: run.balanced }));
}

/** This function gives the child records of each file `records.jsonl` in a folder and its folders. */
function childrenIn(folder: string): ChildRecord[] {
  const lines: ChildRecord[] = [];
  for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || entry.name !== "records.jsonl") continue;
    for (const text of readFileSync(join(entry.parentPath, entry.name), "utf8").split("\n")) {
      if (text.trim() === "") continue;
      const line: unknown = JSON.parse(text);
      if (isChildRecord(line)) lines.push(line);
    }
  }
  return lines;
}

/** This function gives the version of Node.js of each job, from the records `env` of the files `records.jsonl` in a folder. */
function nodesIn(folder: string): JobNode[] {
  const nodes: JobNode[] = [];
  for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || entry.name !== "records.jsonl") continue;
    for (const text of readFileSync(join(entry.parentPath, entry.name), "utf8").split("\n")) {
      if (text.trim() === "") continue;
      const line: unknown = JSON.parse(text);
      if (typeof line !== "object" || line === null) continue;
      const record = line as Readonly<Record<string, unknown>>;
      const env = record["env"];
      const node = typeof env === "object" && env !== null ? (env as Readonly<Record<string, unknown>>)["node"] : undefined;
      if (record["record"] === "env" && typeof record["job"] === "string" && typeof node === "string") nodes.push({ job: record["job"], node });
    }
  }
  return nodes;
}

/** This function tells if a parsed line is the record of a child. The read checks each measure again. */
function isChildRecord(line: unknown): line is ChildRecord {
  if (typeof line !== "object" || line === null) return false;
  const record = line as Readonly<Record<string, unknown>>;
  return record["record"] === "child" && typeof record["job"] === "string" && typeof record["arm"] === "string" && typeof record["round"] === "number";
}

/** This function reads one limit in bytes from the environment, or gives `undefined` when the variable is empty. */
function bytes(name: string): number | undefined {
  const text = process.env[name];
  if (text === undefined || text === "") return undefined;
  const value = Number(text);
  if (!(Number.isSafeInteger(value) && value > 0)) throw new RangeError(`${name} is a whole number of bytes above 0, not ${JSON.stringify(text)}.`);
  return value;
}

/** This function reads the four limits of the gate. It gives `undefined` when no limit is set. */
function limitsOf(): MemoryLimits | undefined {
  const [rssLimit, rssAa, heapLimit, heapAa] = [bytes("MEMORY_RSS_LIMIT"), bytes("MEMORY_RSS_AA"), bytes("MEMORY_HEAP_LIMIT"), bytes("MEMORY_HEAP_AA")];
  if (rssLimit === undefined && rssAa === undefined && heapLimit === undefined && heapAa === undefined) return undefined;
  if (rssLimit === undefined || rssAa === undefined || heapLimit === undefined || heapAa === undefined) throw new RangeError("Give the four limits of the memory gate, or none.");
  return { rss: { limit: rssLimit, maxDifference: rssAa }, heap: { limit: heapLimit, maxDifference: heapAa } };
}

/** This function reads the jobs of a folder against the limits, prints the read and sets the gate. */
function verdict(folder: string): void {
  const jobs = new Map<string, ChildRecord[]>();
  for (const line of childrenIn(folder)) jobs.set(line.job, [...(jobs.get(line.job) ?? []), line]);
  const limits = limitsOf();
  // The version of Node.js is an engine too: the heap of a child moves with it. Two versions in one run give `node@a+b`.
  const nodes = nodeVersions(nodesIn(folder));
  const stamp = [engineStamp(lockClosure(readFileSync(LOCK, "utf8"), ".", ENGINES)), ...(nodes.size === 0 ? [] : [`node@${[...nodes.keys()].join("+")}`])].join(" ");
  const recorded = process.env["MEMORY_ENGINES"] ?? "";
  if (limits !== undefined && recorded === "") throw new RangeError("Give MEMORY_ENGINES with the four limits: the stamp of the engines that the limits came from. A read with no limits prints it.");
  const read = memoryRead([...jobs].map(([job, children]) => ({ job, children })), limits);
  for (const { job, cases } of read.reads) {
    for (const item of cases) {
      out.line(JSON.stringify({ record: "case", job, case: item.case, median: item.median, low: item.low, high: item.high, aaMedian: item.aaMedian, difference: item.difference, rounds: item.rounds, outcome: item.outcome }));
      out.line(`job ${job}, ${item.case}: median ${(item.median / MIB).toFixed(2)} MiB, interval to ${(item.high / MIB).toFixed(2)} MiB, A/A difference ${((item.difference ?? 0) / MIB).toFixed(2)} MiB`);
    }
  }
  for (const [measure, derived] of Object.entries(read.derived)) {
    out.line(JSON.stringify({ record: "run limit", measure, jobs: jobs.size, limit: derived?.limit, maxDifference: derived?.maxDifference }));
  }
  out.line(JSON.stringify({ record: "engines", stamp }));
  if (read.gate === undefined || limits === undefined) {
    out.line(`gate: no limits, so the read only reports. The stamp of these engines: MEMORY_ENGINES: "${stamp}"`);
    return;
  }
  const changes = stampChanges(recorded, stamp);
  // A read over two versions of Node.js compares two engines, so a pass of it tells nothing. A block stays a block.
  const mixed = nodes.size > 1 ? nodeVersionsText(nodes) : undefined;
  const outcome = mixed !== undefined && read.gate.outcome === "pass" ? "no read" : read.gate.outcome;
  const cases = [{ case: "context memory", outcome: outcome === "pass" ? "within" : outcome === "block" ? "beyond" : "cannot decide" }];
  writeGateLine(gateLine(cases, { title: "node/context memory", enforced: true, reason: `the entry adds at most ${(limits.rss.limit / MIB).toFixed(1)} MiB of resident memory, over ${jobs.size} jobs` }));
  writeGateVerdict(outcome);
  out.line(`gate: ${outcome}. ${read.gate.reason}${mixed === undefined ? "" : " But the jobs ran on more than one version of Node.js."}`);
  if (mixed !== undefined)
    out.line(`::error title=Memory gate%3A two versions of Node.js::The jobs ran on more than one version of Node.js: ${mixed}. The heap moves with the version, so this read compares two engines. Set one exact node-version in measure-memory.yml.`);
  if (changes.length > 0) {
    // A pass on other engines holds, but its limits are old. A fail on other engines can come from the engines, not from the change.
    const words = `The limits came from other engines: ${changes.join("; ")}.`;
    if (read.gate.outcome === "pass") out.line(`::warning title=Memory gate%3A old limits::${words} Set the limits again from 5 runs or more.`);
    else out.line(`::error title=Memory gate%3A old limits::${words} This change of the engines can be the cause. To set the limits again, empty the five values: the read prints them.`);
  }
  if (outcome !== "pass") process.exitCode = 1;
}

const [mode, first, second] = process.argv.slice(2);
if (mode === "measure" && first !== undefined) await measure(first, second === undefined ? undefined : Number(second));
else if (mode === "verdict" && first !== undefined) verdict(first);
else throw new Error("Usage: node bench/memory.ts measure <job> [rounds] | verdict <folder>");
