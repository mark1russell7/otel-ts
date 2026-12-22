/**
 * The prune gate of the store (see `prune-gate.ts`). The children run the source with the type strip of Node.js, so no
 * build is necessary.
 *
 * Usage:
 * - `node bench/prune.ts measure <job> [rounds]` builds the fixture of each arm in a temporary folder. Then it runs the
 *   arms with `freshRun()` in the order `arms`, with a fresh copy of the fixture before each child. It writes one JSON
 *   line for each child and the plans of the statements of the delete of a span row. A last line gives the computer.
 * - `node bench/prune.ts verdict <folder>` reads each `records.jsonl` in the folder. The stop gate decides the check.
 *   The margins of the time claims come from the variables `PRUNE_STORE_MARGIN` (the arm `store` against the arm
 *   `bare`) and `PRUNE_BUDGET_MARGIN` (the arm `budget` against the arm `store`), each a ratio of 1 or more, for example
 *   `1.5`. A ratio of 1 means "not slower". Without them, the time claims only report, and the read prints the margin of
 *   5 jobs or more. The gate of rigor-bench takes no margin below 1, so the read prints 1 for a smaller margin.
 */
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { balancedRounds, gateLine, writeGateLine, writeGateVerdict } from "@mark1russell7/rigor-bench";
import { freshRun } from "@mark1russell7/rigor-bench/fresh";
import { openDatabase } from "@mark1russell7/sqlite";
import { createPrinter } from "@mark1russell7/text/print";
import { openStore } from "../src/store.ts";
import {
  BASE_ARM,
  blobIds,
  deletePlans,
  fixtureOf,
  fixtureSpans,
  isChildRecord,
  isPruneArm,
  PRUNE_ARMS,
  PRUNE_CASES,
  pruneRead,
  STOP_LIMIT_MS,
  WAL_LIMIT_BYTES,
  type ChildRecord,
  type PruneArm,
  type PruneArmId,
  type PruneMargins,
} from "./prune-gate.ts";

const CHILD = fileURLToPath(new URL("./prune-child.ts", import.meta.url));
const ARM_IDS = Object.keys(PRUNE_ARMS) as PruneArmId[];
/** One round of each arm and of the A/A copy in each place of the order */
const DEFAULT_ROUNDS = balancedRounds(ARM_IDS.length + 1);
/** The longest time of one child: a prune of 100k spans takes some seconds */
const CHILD_TIMEOUT_MS = 10 * 60_000;
const out = createPrinter({ out: process.stdout, err: process.stderr });

/** This function builds the fixture of the store, and a copy of it for each arm that drops a part. It gives the file of each fixture. */
function buildFixtures(folder: string): Map<string, string> {
  const files = new Map<string, string>();
  const base = join(folder, "store.db");
  const store = openStore(base);
  for (const spans of fixtureSpans()) store.insert({ spans });
  const plans = deletePlans(store.db);
  store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  store.close();
  files.set("store", base);
  for (const plan of plans) out.line(JSON.stringify({ record: "plan", ...plan }));
  for (const id of ARM_IDS) {
    const name = fixtureOf(id);
    if (files.has(name)) continue;
    const arm: PruneArm = PRUNE_ARMS[id];
    const file = join(folder, `${name}.db`);
    if (arm.ids === "blob") {
      const blobs = openStore(file);
      for (const spans of fixtureSpans()) blobs.insert({ spans: spans.map(blobIds) });
      blobs.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      blobs.close();
    } else copyFileSync(base, file);
    const db = openDatabase(file, { synchronous: "NORMAL" });
    for (const trigger of arm.triggers) db.exec(`DROP TRIGGER ${trigger}`);
    for (const index of arm.indexes) db.exec(`DROP INDEX ${index}`);
    for (const statement of arm.statements ?? []) db.exec(statement);
    // The pages of a dropped index go to the free list. The free here keeps them out of the time of the prune.
    db.exec("PRAGMA incremental_vacuum");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    db.close();
    files.set(name, file);
  }
  return files;
}

/** This function measures one job and prints its records. */
async function measure(job: string, rounds: number): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), "otel-sink-prune-"));
  try {
    const fixtures = buildFixtures(folder);
    const child = join(folder, "child.db");
    const command = (arm: PruneArmId): string[] => [process.execPath, CHILD, "--arm", arm, "--db", child];
    const index = Number(job);
    const run = await freshRun({
      base: { id: BASE_ARM, command: command(BASE_ARM) },
      candidates: ARM_IDS.filter((id) => id !== BASE_ARM).map((id) => ({ id, command: command(id) })),
      cases: PRUNE_CASES,
      rounds,
      // The rounds are global over the jobs, so the merged records have one record of each case and round.
      roundOffset: Number.isSafeInteger(index) && index > 0 ? (index - 1) * rounds : 0,
      job,
      order: "arms",
      warmUp: 1,
      timeoutMs: CHILD_TIMEOUT_MS,
      before: async (turn) => {
        if (!isPruneArm(turn.arm)) throw new RangeError(`no fixture for the arm ${turn.arm}`);
        const fixture = fixtures.get(fixtureOf(turn.arm));
        if (fixture === undefined) throw new RangeError(`no fixture for the arm ${turn.arm}`);
        for (const suffix of ["-wal", "-shm"]) rmSync(child + suffix, { force: true });
        copyFileSync(fixture, child);
      },
    });
    for (const timed of run.children ?? []) {
      const extra = timed.fields?.extra ?? {};
      out.line(JSON.stringify({ record: "child", job, arm: timed.arm, case: timed.case, round: timed.round, position: timed.position, ms: timed.ms, rows: extra["rows"], vacuumMs: extra["vacuumMs"], longestMs: extra["longestMs"], calls: extra["calls"], loopMaxMs: extra["loopMaxMs"], steps: extra["steps"], logStartMs: extra["logStartMs"], firstMs: extra["firstMs"], walBytes: extra["walBytes"], checkpoints: extra["checkpoints"], holds: extra["holds"] }));
    }
    out.line(JSON.stringify({ record: "env", job, env: run.env, skipped: run.skipped, engines: { node: process.versions.node, sqlite: process.versions["sqlite"] } }));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** This function gives the records of the children in the files `records.jsonl` of a folder and its folders. */
function childrenIn(folder: string): ChildRecord[] {
  const children: ChildRecord[] = [];
  for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || entry.name !== "records.jsonl") continue;
    for (const text of readFileSync(join(entry.parentPath, entry.name), "utf8").split("\n")) {
      if (text.trim() === "") continue;
      const line: unknown = JSON.parse(text);
      if (isChildRecord(line)) children.push(line);
    }
  }
  return children;
}

/** This function reads a margin from a variable: a ratio above 1, as a log. */
function marginOf(name: string): number | undefined {
  const text = process.env[name];
  if (text === undefined || text === "") return undefined;
  const ratio = Number(text);
  if (!(Number.isFinite(ratio) && ratio >= 1)) throw new RangeError(`${name} is a ratio of 1 or more, for example 1.5, not ${JSON.stringify(text)}.`);
  return Math.log(ratio);
}

/** This function reads the children of a folder, prints the read and sets the gate. */
function verdict(folder: string): void {
  const children = childrenIn(folder);
  const margins: PruneMargins = { store: marginOf("PRUNE_STORE_MARGIN"), budget: marginOf("PRUNE_BUDGET_MARGIN") };
  const read = pruneRead(children, margins);
  const jobs = new Set(children.map((child) => child.job)).size;
  for (const cost of read.costs) {
    out.line(JSON.stringify({ record: "cost", ...cost }));
    out.line(`${cost.part}: ${cost.us.toFixed(2)} us for each span row (jobs: ${cost.jobs.map((value) => value.toFixed(2)).join(", ")})`);
  }
  out.line(JSON.stringify({ record: "noise", ...read.noise }));
  out.line(`${read.noise.part}: ${read.noise.us.toFixed(2)} us for each span row. A cost under it is not a measure.`);
  for (const item of read.ratios) out.line(JSON.stringify({ record: "ratio", ...item }));
  for (const stop of read.stops) {
    out.line(JSON.stringify({ record: "stop", ...stop }));
    const steps = stop.steps === undefined ? "no read" : (Object.entries(stop.steps) as [string, number][]).map(([kind, ms]) => `${kind} ${ms.toFixed(1)}`).join(", ");
    const wal = stop.walBytes === undefined ? "no read" : `${(stop.walBytes / 2 ** 20).toFixed(1)} MiB`;
    out.line(
      `${stop.arm} in job ${stop.job}: the longest stop is ${stop.longestMs.toFixed(1)} ms. The longest start of the log: ${stop.logStartMs?.toFixed(1) ?? "no read"} ms. The longest step of each kind in ms: ${steps}. The first prune: ${stop.firstMs?.toFixed(1) ?? "no read"} ms. The log after the prunes: ${wal}.`,
    );
  }
  out.line(JSON.stringify({ record: "run limit", jobs, derived: read.derived }));

  const cases: { case: string; outcome: string }[] = [
    { case: "longest stop", outcome: read.stop },
    { case: "log size", outcome: read.wal },
  ];
  for (const claim of ["store", "budget"] as const) {
    const gate = read.gates[claim];
    const derived = read.derived[claim];
    if (gate === undefined) {
      const ratio = derived === undefined ? undefined : Math.exp(derived.limit);
      const below = ratio !== undefined && ratio < 1 ? ` (the jobs give ${ratio.toFixed(4)}, below the smallest margin of the gate)` : "";
      const words = ratio === undefined ? "fewer than 5 jobs give no margin" : `the jobs give the margin ${claim === "store" ? "PRUNE_STORE_MARGIN" : "PRUNE_BUDGET_MARGIN"}: "${Math.max(1, ratio).toFixed(4)}"${below}`;
      out.line(`${claim}: no margin, so the claim only reports: ${words}.`);
      continue;
    }
    out.line(`${claim}: ${gate.outcome}. ${gate.reason}`);
    cases.push({ case: `${claim} time`, outcome: gate.outcome === "pass" ? "within" : gate.outcome === "block" ? "beyond" : "cannot decide" });
  }
  const gated = read.stops.filter((stop) => stop.arm === "budget");
  const worst = gated.length === 0 ? undefined : Math.max(...gated.map((stop) => Math.max(stop.longestMs, stop.loopMaxMs)));
  const walWorst = gated.length === 0 || gated.some((stop) => stop.walBytes === undefined) ? undefined : Math.max(...gated.map((stop) => stop.walBytes ?? 0));
  const reason = `the longest stop of the event loop in a prune with a time budget is ${worst?.toFixed(1) ?? "no read"} ms, and the limit is ${STOP_LIMIT_MS} ms. The largest log is ${walWorst === undefined ? "no read" : `${(walWorst / 2 ** 20).toFixed(1)} MiB`}, and the limit is ${WAL_LIMIT_BYTES / 2 ** 20} MiB, over ${jobs} jobs`;
  writeGateLine(gateLine(cases, { title: "otel-sink prune", enforced: true, reason }));
  const blocked = cases.some((item) => item.outcome === "beyond");
  const noRead = cases.some((item) => item.outcome === "no read" || item.outcome === "cannot decide");
  writeGateVerdict(blocked ? "block" : noRead ? "no read" : "pass");
  out.line(`gate: ${blocked ? "block" : noRead ? "no read" : "pass"}. ${reason}.`);
  if (blocked || noRead) process.exitCode = 1;
}

const [mode, first, second] = process.argv.slice(2);
if (mode === "measure" && first !== undefined) await measure(first, second === undefined ? DEFAULT_ROUNDS : Number(second));
else if (mode === "verdict" && first !== undefined) verdict(first);
else throw new Error("Usage: node bench/prune.ts measure <job> [rounds] | verdict <folder>");
