/**
 * The query gate of the store (see `queries-gate.ts`). The children run the source with the type strip of Node.js, so
 * no build is necessary.
 *
 * Usage:
 * - `node bench/queries.ts measure <job> [rounds] [scale]` builds the small store and the large store in a temporary
 *   folder. Then it runs the arms with `freshRun()` in the order `arms`. It writes one JSON line for each child, the
 *   rows of each store and the plan of the statement of each case. A last line gives the computer and the skips. The
 *   scale (1 by default) multiplies the rows of the fixture. A smaller scale only checks the code: its times tell nothing.
 * - `node bench/queries.ts verdict <folder>` reads each `records.jsonl` in the folder. The budget and the answer decide
 *   the check. The margin of the growth claim comes from the variable `QUERIES_GROWTH_MARGIN`: a ratio of 1 or more,
 *   for example `1.5`. Without it, the growth claim only reports, and the read prints the margin of 5 jobs or more.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { balancedRounds, gateLine, isBlock, isNoRead, writeGateLine, writeGateVerdict } from "@mark1russell7/rigor-bench";
import { freshRun } from "@mark1russell7/rigor-bench/fresh";
import { createPrinter } from "@mark1russell7/text/print";
import { openStore } from "../src/store.ts";
import { statementPlan } from "./fixture.ts";
import {
  BASE_ARM,
  BUDGET_MS,
  caseQuery,
  fixtureRows,
  isChildRecord,
  LARGE_ARM,
  QUERY_CASES,
  queriesRead,
  smallRows,
  type ChildRecord,
  type SkipRecord,
} from "./queries-gate.ts";

const CHILD = fileURLToPath(new URL("./queries-child.ts", import.meta.url));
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

/** This function gives the records of the children and the skips in the files `records.jsonl` of a folder and its folders. */
function recordsIn(folder: string): { children: ChildRecord[]; skips: SkipRecord[]; scales: number[] } {
  const children: ChildRecord[] = [];
  const skips: SkipRecord[] = [];
  const scales: number[] = [];
  for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || entry.name !== "records.jsonl") continue;
    for (const text of readFileSync(join(entry.parentPath, entry.name), "utf8").split("\n")) {
      if (!text.startsWith("{")) continue;
      const line: unknown = JSON.parse(text);
      if (isChildRecord(line)) children.push(line);
      else if (typeof line === "object" && line !== null && (line as { record?: unknown }).record === "env") {
        const env = line as { skipped?: SkipRecord[]; scale?: number };
        skips.push(...(env.skipped ?? []));
        scales.push(env.scale ?? 1);
      }
    }
  }
  return { children, skips, scales };
}

/** This function reads a margin from a variable: a ratio of 1 or more, as a log. */
function marginOf(name: string): number | undefined {
  const text = process.env[name];
  if (text === undefined || text === "") return undefined;
  const ratio = Number(text);
  if (!(Number.isFinite(ratio) && ratio >= 1)) throw new RangeError(`${name} is a ratio of 1 or more, for example 1.5, not ${JSON.stringify(text)}.`);
  return Math.log(ratio);
}

/** This function reads the records of a folder, prints the read and sets the gate. */
function verdict(folder: string): void {
  const { children, skips, scales } = recordsIn(folder);
  const read = queriesRead(children, skips, marginOf("QUERIES_GROWTH_MARGIN"));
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
  out.line(JSON.stringify({ record: "run limit", jobs, derived: read.derived }));

  const cases: { case: string; outcome: string }[] = [
    { case: "budget", outcome: read.budget },
    { case: "same answer", outcome: read.answer },
  ];
  // A run at a smaller scale only checks the code: its times are no read.
  if (scales.some((scale) => scale !== 1)) cases.push({ case: "scale", outcome: "no read" });
  if (read.gate === undefined) {
    const ratio = read.derived === undefined ? undefined : Math.exp(read.derived.limit);
    const words = ratio === undefined ? "fewer than 5 jobs give no margin" : `the jobs give the margin QUERIES_GROWTH_MARGIN: "${Math.max(1, ratio).toFixed(4)}"`;
    out.line(`growth: no margin, so the claim only reports: ${words}.`);
  } else {
    out.line(`growth: ${read.gate.outcome}. ${read.gate.reason}`);
    cases.push({ case: "growth", outcome: read.gate.outcome === "pass" ? "within" : read.gate.outcome === "block" ? "beyond" : "cannot decide" });
  }
  const timed = read.budgets.filter((item) => item.ms !== undefined);
  const worst = timed.length === 0 ? undefined : Math.max(...timed.map((item) => item.ms ?? 0));
  const reason = `the slowest median of the large store (${QUERY_CASES.length} cases) is ${worst === undefined ? "no read" : `${worst.toFixed(2)} ms`}, and the budget is ${BUDGET_MS} ms, over ${jobs} jobs`;
  writeGateLine(gateLine(cases, { title: "otel-sink queries", enforced: true, reason }));
  const blocked = cases.some((item) => isBlock(item.outcome));
  const noRead = cases.some((item) => isNoRead(item.outcome));
  const outcome = blocked ? "block" : noRead ? "no read" : "pass";
  writeGateVerdict(outcome);
  out.line(`gate: ${outcome}. ${reason}.`);
  if (outcome !== "pass") process.exitCode = 1;
}

const [mode, first, second, third] = process.argv.slice(2);
if (mode === "measure" && first !== undefined) await measure(first, second === undefined ? DEFAULT_ROUNDS : Number(second), third === undefined ? 1 : Number(third));
else if (mode === "verdict" && first !== undefined) verdict(first);
else throw new Error("Usage: node bench/queries.ts measure <job> [rounds] [scale] | verdict <folder>");
