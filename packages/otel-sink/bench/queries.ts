/**
 * The query gate of the store (see `queries-gate.ts`). The children run the source with the type strip of Node.js, so
 * no build is necessary.
 *
 * Usage:
 * - `node bench/queries.ts measure <job> [rounds] [scale]` builds the small store and the large store in a temporary
 *   folder. Then it runs the arms with `freshRun()` in the order `arms`. It writes one JSON line for each child, the
 *   rows of each store and the plan of the statement of each case. A last line gives the computer and the skips. The
 *   scale (1 by default) multiplies the rows of the fixture. A smaller scale only checks the code: its times tell nothing.
 * - `node bench/queries.ts verdict <folder>` reads each `records.jsonl` in the folder. The budget, the answer and the
 *   growth against `GROWTH_MARGIN` decide the check. `GATE_RECORD_DIR` is the folder of the gate record. Without it, the
 *   read writes no record.
 * - `node bench/queries.ts margin <folder>` prints the growth margin of many runs. Each folder in the folder has the
 *   records of one run: `gh run download <run> -D <folder>/<run>`. Do not include a run with slower statements.
 * - `node bench/queries.ts week <folder> <rows>` tells if the logs of a sink need an index for the text search. The rows are
 *   the log records of one week of the sink, from its `GET /api/stats`. Refer to `queries-text.ts`.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { balancedRounds, gateLine, gateRecord, gateRunPlace, isBlock, isNoRead, writeGateLine, writeGateRecord, writeGateVerdict } from "@mark1russell7/rigor-bench";
import { freshRun } from "@mark1russell7/rigor-bench/fresh";
import { createPrinter } from "@mark1russell7/text/print";
import { openStore } from "../src/store.ts";
import { statementPlan } from "./fixture.ts";
import {
  BASE_ARM,
  BUDGET_MS,
  caseQuery,
  fixtureRows,
  GROWTH_MARGIN,
  growthLimit,
  isChildRecord,
  LARGE_ARM,
  QUERY_CASES,
  queriesCases,
  queriesRead,
  smallRows,
  type ChildRecord,
  type SkipRecord,
} from "./queries-gate.ts";
import { isTextRecord, TEXT_BUDGET_MS, TEXT_CASE_IDS, TEXT_RULES, TEXT_RUNG_IDS, textRead, textRows, weekRead, type TextRecord } from "./queries-text.ts";

const CHILD = fileURLToPath(new URL("./queries-child.ts", import.meta.url));
const TEXT_CHILD = fileURLToPath(new URL("./queries-text-child.ts", import.meta.url));
/** The rounds of the rungs of the text search: each rung is 2 times at each place of the order */
const TEXT_ROUNDS = balancedRounds(TEXT_RUNG_IDS.length);
/** 24 rounds: each arm is 8 times at each place of the order, and the growth claim reaches its second look */
const DEFAULT_ROUNDS = 4 * balancedRounds(3);
/** The longest time of one child. A child over it skips its case, and the budget reads the skip as beyond. */
const CHILD_TIMEOUT_MS = 2 * 60_000;
const out = createPrinter({ out: process.stdout, err: process.stderr });

/** This function gives the rows and the bytes of a store. */
const sizeOf = (db: DatabaseSync, file: string): { spans: number; points: number; bytes: number } => ({
  spans: Number(db.prepare("SELECT COUNT(*) AS n FROM spans").get()?.["n"]),
  points: Number(db.prepare("SELECT COUNT(*) AS n FROM points").get()?.["n"]),
  bytes: statSync(file).size,
});

/** This function builds the two stores in a folder, and prints their sizes and the plans of the cases. */
function buildFixtures(folder: string, scale: number): { readonly small: string; readonly large: string } {
  const files = { small: join(folder, "small.db"), large: join(folder, "large.db") };
  const large = openStore(files.large);
  const small = openStore(files.small);
  for (const rows of fixtureRows(scale)) {
    large.insert(rows);
    const kept = smallRows(rows);
    if (kept.spans !== undefined || kept.points !== undefined) small.insert(kept);
  }
  for (const [name, store] of [
    [BASE_ARM, small],
    [LARGE_ARM, large],
  ] as const) {
    store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    out.line(JSON.stringify({ record: "store", arm: name, ...sizeOf(store.db, files[name === BASE_ARM ? "small" : "large"]) }));
  }
  for (const id of QUERY_CASES) {
    const { part } = caseQuery(id);
    out.line(JSON.stringify({ record: "plan", case: id, ...statementPlan(large.db, id, part.sql, part.params) }));
  }
  large.close();
  small.close();
  return files;
}

/** This function measures one job and prints its records. */
async function measure(job: string, rounds: number, scale: number): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), "otel-sink-queries-"));
  try {
    const files = buildFixtures(folder, scale);
    const index = Number(job);
    const run = await freshRun({
      base: { id: BASE_ARM, command: [process.execPath, CHILD, "--db", files.small] },
      candidates: [{ id: LARGE_ARM, command: [process.execPath, CHILD, "--db", files.large] }],
      cases: QUERY_CASES,
      rounds,
      // The rounds are global over the jobs, so the merged records have one record of each case and round.
      roundOffset: Number.isSafeInteger(index) && index > 0 ? (index - 1) * rounds : 0,
      job,
      order: "arms",
      warmUp: 1,
      timeoutMs: CHILD_TIMEOUT_MS,
      overLimit: "skip",
    });
    for (const timed of run.children ?? []) {
      const extra = timed.fields?.extra ?? {};
      out.line(JSON.stringify({ record: "child", job, arm: timed.arm, case: timed.case, round: timed.round, position: timed.position, ms: timed.ms, rows: extra["rows"], answer: extra["answer"], calls: extra["calls"], warm: timed.fields?.warm }));
    }
    const skipped = run.skipped.map((skip) => ({ job, arm: skip.arm, case: skip.case, reason: skip.reason, kind: skip.kind }));
    out.line(JSON.stringify({ record: "env", job, env: run.env, skipped, scale, engines: { node: process.versions.node, sqlite: process.versions["sqlite"] } }));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** This function measures the text search of logs at each rung in one job, and prints its records. */
async function readTextRungs(job: string, scale: number): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), "otel-sink-text-"));
  try {
    const arms = TEXT_RUNG_IDS.map((id) => {
      const file = join(folder, `${id}.db`);
      const store = openStore(file, { rules: TEXT_RULES });
      for (const rows of textRows(id, scale)) store.insert(rows);
      const { capped } = store.deleted().logs;
      if (capped > 0) throw new RangeError(`The retention dropped ${capped} log records of the rung ${id}.`);
      store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      out.line(JSON.stringify({ record: "store", arm: id, logs: store.sizes().logs.rows, bytes: statSync(file).size }));
      store.close();
      return { id, command: [process.execPath, TEXT_CHILD, "--db", file] };
    });
    const [base, ...candidates] = arms;
    if (base === undefined) return;
    const index = Number(job);
    const run = await freshRun({
      base,
      candidates,
      cases: TEXT_CASE_IDS,
      rounds: TEXT_ROUNDS,
      roundOffset: Number.isSafeInteger(index) && index > 0 ? (index - 1) * TEXT_ROUNDS : 0,
      job,
      aa: false,
      order: "arms",
      warmUp: 0,
      timeoutMs: CHILD_TIMEOUT_MS,
      overLimit: "skip",
    });
    for (const timed of run.children ?? []) {
      const extra = timed.fields?.extra ?? {};
      out.line(JSON.stringify({ record: "text", job, arm: timed.arm, case: timed.case, round: timed.round, rows: extra["rows"], samples: extra["samples"] }));
    }
    for (const skip of run.skipped) out.line(JSON.stringify({ record: "text skip", job, arm: skip.arm, case: skip.case, reason: skip.reason, kind: skip.kind }));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** This function gives the records of the children and the skips in the files `records.jsonl` of a folder and its folders. */
function recordsIn(folder: string): { children: ChildRecord[]; skips: SkipRecord[]; scales: number[]; texts: TextRecord[] } {
  const children: ChildRecord[] = [];
  const texts: TextRecord[] = [];
  const skips: SkipRecord[] = [];
  const scales: number[] = [];
  for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || entry.name !== "records.jsonl") continue;
    for (const text of readFileSync(join(entry.parentPath, entry.name), "utf8").split("\n")) {
      if (!text.startsWith("{")) continue;
      const line: unknown = JSON.parse(text);
      if (isChildRecord(line)) children.push(line);
      else if (isTextRecord(line)) texts.push(line);
      else if (typeof line === "object" && line !== null && (line as { record?: unknown }).record === "env") {
        const env = line as { skipped?: SkipRecord[]; scale?: number };
        skips.push(...(env.skipped ?? []));
        scales.push(env.scale ?? 1);
      }
    }
  }
  return { children, skips, scales, texts };
}

/** This function prints the growth margin of the runs of a folder: one folder for each run. */
function margin(folder: string): void {
  const runs = readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => recordsIn(join(folder, entry.name)))
    // A run at a smaller scale only checks the code: its times are no read.
    .filter(({ children, scales }) => children.length > 0 && scales.every((scale) => scale === 1));
  const limit = growthLimit(runs.map(({ children }) => children));
  out.line(JSON.stringify({ record: "growth margin", runs: runs.length, jobs: limit.values.length, limit: limit.limit, worst: limit.worst, spread: limit.spread }));
  // The ratio rounds up, as the limit does.
  out.line(`The ${limit.values.length} jobs of ${runs.length} runs give GROWTH_MARGIN = ${(Math.ceil(Math.exp(limit.limit) * 1e4) / 1e4).toFixed(4)}.`);
}

/** This function prints the p95 of the text search at each rung, and gives the read of the rungs. */
function printText(texts: readonly TextRecord[]): ReturnType<typeof textRead> {
  const rungs = textRead(texts);
  for (const item of rungs) {
    out.line(JSON.stringify({ record: "text rung", ...item }));
    const time = item.p95Ms === undefined ? "no read" : `${item.p95Ms.toFixed(2)} ms at p95`;
    out.line(`text search of ${item.rows} log records: ${time} over ${item.samples} searches. The trigger of an index is ${TEXT_BUDGET_MS} ms.`);
  }
  return rungs;
}

/** This function tells if the logs of a sink with `weekRows` log records in one week need an index for the text search. */
function week(folder: string, weekRows: number): void {
  const { texts, scales } = recordsIn(folder);
  // A run at a smaller scale has fewer rows than the name of its rung, so its times are no read.
  if (scales.some((scale) => scale !== 1)) throw new RangeError("The records come from a run at a smaller scale. Their times tell nothing.");
  const read = weekRead(weekRows, printText(texts));
  out.line(`${weekRows} log records in one week take the rung ${read.rung ?? "over the last one"}: ${read.outcome}.`);
  if (read.outcome === "no read") process.exitCode = 1;
}

/** This function reads the records of a folder, prints the read and sets the gate. */
function verdict(folder: string): void {
  const { children, skips, scales, texts } = recordsIn(folder);
  const read = queriesRead(children, skips);
  const jobs = new Set([...children.map((child) => child.job), ...skips.map((skip) => skip.job)]).size;
  for (const item of read.budgets) {
    out.line(JSON.stringify({ record: "budget", ...item }));
    const skip = item.skipped === undefined ? "" : ` The job skipped the case: ${item.skipped}.`;
    out.line(`${item.case} in job ${item.job}: the large store takes ${item.ms === undefined ? "no read" : `${item.ms.toFixed(2)} ms`}, and the budget is ${BUDGET_MS} ms.${skip}`);
  }
  for (const item of read.answers) out.line(JSON.stringify({ record: "answer", ...item }));
  for (const item of read.ratios) {
    out.line(JSON.stringify({ record: "ratio", ...item }));
    out.line(`${item.case} in job ${item.job}: large / small = ${item.ratio.toFixed(3)} (A/A ${item.aaRatio?.toFixed(3) ?? "no read"}).`);
  }

  const cases = [
    ...queriesCases(read),
    // The rungs only report: a slow rung is the trigger of an index, not a fault of the pull request. A lost rung is no read.
    { case: "text rungs", outcome: printText(texts).some((item) => item.outcome === "no read") ? "no read" : "within" },
  ];
  // A run at a smaller scale only checks the code: its times are no read.
  if (scales.some((scale) => scale !== 1)) cases.push({ case: "scale", outcome: "no read" });
  const growth = read.gate?.outcome ?? "no read";
  const worstRatio = read.ratios.length === 0 ? "no read" : Math.max(...read.ratios.map((item) => item.ratio)).toFixed(4);
  out.line(`growth: ${growth}. ${read.gate?.reason ?? "No job has a pair of the two arms."} The worst ratio of a job is ${worstRatio}, and the margin is ${GROWTH_MARGIN}.`);
  const timed = read.budgets.filter((item) => item.ms !== undefined);
  const worst = timed.length === 0 ? undefined : Math.max(...timed.map((item) => item.ms ?? 0));
  const reason = `the slowest median of the large store (${QUERY_CASES.length} cases) is ${worst === undefined ? "no read" : `${worst.toFixed(2)} ms`}, and the budget is ${BUDGET_MS} ms, over ${jobs} jobs`;
  writeGateLine(gateLine(cases, { title: "otel-sink queries", enforced: true, reason }));
  writeGateRecord(gateRecord({ gate: "otel-sink-queries", title: "otel-sink queries", enforced: true, at: new Date(), ...gateRunPlace(process.env), cases }));
  const blocked = cases.some((item) => isBlock(item.outcome));
  const noRead = cases.some((item) => isNoRead(item.outcome));
  const outcome = blocked ? "block" : noRead ? "no read" : "pass";
  writeGateVerdict(outcome);
  out.line(`gate: ${outcome}. ${reason}.`);
  if (outcome !== "pass") process.exitCode = 1;
}

const [mode, first, second, third] = process.argv.slice(2);
if (mode === "measure" && first !== undefined) {
  const scale = third === undefined ? 1 : Number(third);
  await measure(first, second === undefined ? DEFAULT_ROUNDS : Number(second), scale);
  await readTextRungs(first, scale);
} else if (mode === "verdict" && first !== undefined) verdict(first);
else if (mode === "margin" && first !== undefined) margin(first);
else if (mode === "week" && first !== undefined && second !== undefined) week(first, Number(second));
else throw new Error("Usage: node bench/queries.ts measure <job> [rounds] [scale] | verdict <folder> | margin <folder> | week <folder> <rows>");
