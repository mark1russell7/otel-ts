import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gateRecord, gateRecordMargin } from "@mark1russell7/rigor-bench";
import { describe, expect, it } from "vitest";
import { engineStamp, jobRounds, limitRuns, marginWarnings, memoryRead, memoryRecordCases, nodeVersions, nodeVersionsText, runName, stampChanges, type LimitMargin } from "../../bench/memory-gate.ts";

const MIB = 1024 * 1024;

interface Child {
  readonly arm: string;
  readonly round: number;
  readonly rss: number;
  readonly heap: number;
}

/** Made-up children of one job: the bytes that each arm adds over the baseline, with a small noise from the round. */
function children(added: Readonly<Record<"context" | "node", { rss: number; heap: number }>>, rounds = 10, shift = 0): Child[] {
  const out: Child[] = [];
  for (let round = 0; round < rounds; round++) {
    const noise = ((round * 7 + shift) % 5) * 20_000;
    const base = { rss: 60 * MIB + noise, heap: 4 * MIB + noise / 10 };
    out.push({ arm: "api-a", round, ...base });
    out.push({ arm: "api-b", round, rss: base.rss + 10_000, heap: base.heap + 1_000 });
    for (const arm of ["context-a", "context-b"]) out.push({ arm, round, rss: base.rss + added.context.rss, heap: base.heap + added.context.heap });
    out.push({ arm: "node", round, rss: base.rss + added.node.rss, heap: base.heap + added.node.heap });
  }
  return out;
}

const LIGHT = { context: { rss: 6 * MIB, heap: 1 * MIB }, node: { rss: 32 * MIB, heap: 8 * MIB } };
const jobs = (count: number, added = LIGHT) => Array.from({ length: count }, (_, i) => ({ job: String(i + 1), children: children(added, 10, i) }));
const LIMITS = { rss: { limit: 8 * MIB, maxDifference: 1 * MIB }, heap: { limit: 2 * MIB, maxDifference: 1 * MIB } };

describe("the memory gate of /node/context", () => {
  it("gives each case the measure of one arm over one api arm, in each round", () => {
    const rounds = jobRounds(children(LIGHT, 2));
    expect(rounds.get("context rss")?.rounds.map((r: { value: number }) => r.value)).toEqual([6 * MIB, 6 * MIB]);
    expect(rounds.get("context rss")?.aa.map((r: { value: number }) => r.value)).toEqual([6 * MIB - 10_000, 6 * MIB - 10_000]);
    expect(rounds.get("node rss")?.rounds.map((r: { value: number }) => r.value)).toEqual([32 * MIB, 32 * MIB]);
  });

  it("refuses a round with no child of an arm, and a child that comes twice", () => {
    const some = children(LIGHT, 2);
    expect(() => jobRounds(some.filter((child) => !(child.arm === "node" && child.round === 1)))).toThrow(/round 1 has no child of the arm "node"/);
    expect(() => jobRounds([...some, some[0]!])).toThrow(/comes twice in round 0/);
  });

  it("only reports without limits, and gives the limits of 5 runs: the worst high end plus the spread", () => {
    const read = memoryRead(jobs(5).map((job) => ({ ...job, run: `${job.job}.1` })), undefined);
    expect(read.gate).toBeUndefined();
    expect(read.margins).toEqual([]);
    const highs = read.reads.map((r) => r.cases.find((c) => c.case === "context rss")!.high);
    expect(read.derived.rss?.limit.limit).toBe(Math.max(...highs) + (Math.max(...highs) - Math.min(...highs)));
  });

  it("gives no limit from one run, or from 4 runs, however many jobs they have", () => {
    const of = (runs: number) => memoryRead(jobs(20).map((job, i) => ({ ...job, run: `${i % runs}.1` })), undefined);
    expect(of(1).derived).toEqual({ rss: undefined, heap: undefined });
    expect(of(4).derived).toEqual({ rss: undefined, heap: undefined });
    expect(of(5).derived.heap).toBeDefined();
    // Records with no run name tell nothing about their runs
    expect(memoryRead(jobs(5), undefined).derived).toEqual({ rss: undefined, heap: undefined });
    expect(() => limitRuns("")).toThrow(/has 0 of 5 runs/);
    expect(() => limitRuns("1 2 3 4 4")).toThrow(/has 4 of 5 runs/);
    expect(limitRuns(" 1 2\n3 4 5 ")).toEqual(["1", "2", "3", "4", "5"]);
    expect(runName({ GITHUB_RUN_ID: "77", GITHUB_RUN_ATTEMPT: "2" })).toBe("77.2");
    expect(runName({})).toBeUndefined();
  });

  it("warns when the margin of a limit over the worst job is less than one heap mode", () => {
    const read = memoryRead(jobs(5), LIMITS);
    const worst = (name: string) => read.margins.find((margin) => margin.name === name)!.worst;
    const highs = read.reads.map((r) => r.cases.find((c) => c.case === "context heap")!.high);
    expect(worst("MEMORY_HEAP_LIMIT")).toBe(Math.max(...highs));
    expect(read.margins.map((margin) => margin.name)).toEqual(["MEMORY_RSS_LIMIT", "MEMORY_RSS_AA", "MEMORY_HEAP_LIMIT", "MEMORY_HEAP_AA"]);
    expect(marginWarnings(read.margins)).toEqual([]);
    const at = (margin: number): LimitMargin[] => [{ name: "MEMORY_HEAP_LIMIT", limit: 1877992, worst: 1877992 - margin, margin }];
    expect(marginWarnings(at(72))).toEqual([]);
    // The limit of the incident: 48 bytes above the highs that the jobs read after a lock file update
    expect(marginWarnings(at(48))).toEqual([expect.stringMatching(/MEMORY_HEAP_LIMIT is 48 bytes, less than one heap mode \(72 bytes\): the limit is 1877992, and the worst job read 1877944/)]);
    expect(marginWarnings(at(-24))).toHaveLength(1);
  });

  it("prints the warning of a thin margin in the verdict of a run, and the gate still passes", () => {
    const folder = mkdtempSync(join(tmpdir(), "memory-margin-"));
    try {
      const records = jobs(5).flatMap(({ job, children }) => children.map((child) => JSON.stringify({ record: "child", run: "9.1", job, ...child })));
      writeFileSync(join(folder, "records.jsonl"), records.join("\n"));
      const worst = memoryRead(jobs(5), LIMITS).margins.find((margin) => margin.name === "MEMORY_HEAP_LIMIT")!.worst;
      const verdict = (heapLimit: number, limitRunNames: string | null = "1 2 3 4 5", recordDir?: string) =>
        spawnSync(process.execPath, [fileURLToPath(new URL("../../bench/memory.ts", import.meta.url)), "verdict", folder], {
          encoding: "utf8",
          // No variable of GitHub Actions: else the made-up verdict goes to the summary of the run of the tests
          env: {
            PATH: process.env["PATH"],
            MEMORY_RSS_LIMIT: String(LIMITS.rss.limit),
            MEMORY_RSS_AA: String(LIMITS.rss.maxDifference),
            MEMORY_HEAP_LIMIT: String(heapLimit),
            MEMORY_HEAP_AA: String(LIMITS.heap.maxDifference),
            MEMORY_ENGINES: "made-up@1",
            ...(recordDir === undefined ? {} : { GATE_RECORD_DIR: recordDir }),
            ...(limitRunNames === null ? {} : { MEMORY_LIMIT_RUNS: limitRunNames }),
          },
        });
      const thin = verdict(worst + 71);
      // With no GATE_RECORD_DIR, the verdict writes no record.
      expect(readdirSync(folder)).toEqual(["records.jsonl"]);
      expect(thin.stderr).toBe("");
      expect(thin.status).toBe(0);
      expect(thin.stdout).toContain("::warning title=Memory gate%3A thin margin::The margin of MEMORY_HEAP_LIMIT is 71 bytes");
      expect(verdict(worst + 72).stdout).not.toContain("thin margin");
      const kept = verdict(worst + 72, undefined, join(folder, "gates"));
      expect(kept.status).toBe(0);
      const [name, ...others] = readdirSync(join(folder, "gates"));
      expect(others).toEqual([]);
      expect(JSON.parse(readFileSync(join(folder, "gates", name!), "utf8"))).toMatchObject({ schema: "gate-run/1", gate: "node-context-memory", outcome: "pass", enforced: true });
      // Limits with the runs of fewer than 5 have no read.
      const few = verdict(worst + 72, "1 2 3 4");
      expect(few.status).not.toBe(0);
      expect(few.stderr).toContain("MEMORY_LIMIT_RUNS has 4 of 5 runs or more");
      // A workflow that does not name the runs gets a warning, and the limits still hold.
      const none = verdict(worst + 72, null);
      expect(none.status).toBe(0);
      expect(none.stdout).toContain("::warning title=Memory gate%3A no runs of the limits::");
      expect(verdict(worst - 2000, null).status).toBe(1);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("passes when the light entry is within the limits and the full entry is beyond them", () => {
    const read = memoryRead(jobs(5), LIMITS);
    expect(read.gate?.outcome).toBe("pass");
  });

  it("blocks when the light entry is beyond the limit", () => {
    const heavy = { ...LIGHT, context: { rss: 12 * MIB, heap: 1 * MIB } };
    expect(memoryRead(jobs(5, heavy), LIMITS).gate?.outcome).toBe("block");
  });

  it("gives a gate record with the worst job of each case, and with the outcome of the gate", () => {
    const record = (list: ReturnType<typeof jobs>, mixed = false) => {
      const read = memoryRead(list, LIMITS);
      const out = gateRecord({ gate: "memory", at: "2026-12-22T00:00:00Z", cases: memoryRecordCases(read, LIMITS, mixed) });
      if (!mixed) expect(out.outcome).toBe(read.gate?.outcome);
      return out;
    };
    const pass = record(jobs(5));
    expect(pass.outcome).toBe("pass");
    expect(pass.cases).toMatchObject([
      { case: "context rss", outcome: "within", value: 6 * MIB, limit: 8 * MIB, unit: "bytes" },
      { case: "context heap", outcome: "within", value: 1 * MIB, limit: 2 * MIB, unit: "bytes" },
      { case: "node rss", outcome: "within", value: 32 * MIB, unit: "bytes" },
    ]);
    // The case `node rss` must be beyond the limit, so it has no limit and gives no margin.
    expect(pass.cases[2]).not.toHaveProperty("limit");
    expect(gateRecordMargin(pass)).toBeCloseTo(0.25, 2);
    // One heavy job of 5 blocks, and the record has the value of this job.
    const heavy = jobs(1, { ...LIGHT, context: { rss: 12 * MIB, heap: 1 * MIB } });
    const block = record([...jobs(5).slice(1), ...heavy]);
    expect(block.outcome).toBe("block");
    expect(block.cases[0]).toMatchObject({ case: "context rss", outcome: "beyond", value: 12 * MIB });
    expect(record(jobs(4)).outcome).toBe("no read");
    expect(record(jobs(5, { ...LIGHT, node: LIGHT.context })).outcome).toBe("no read");
    expect(record(jobs(5), true).outcome).toBe("no read");
  });

  it("stamps each engine with its version and the hash of its lock closure, and names each change of a stamp", () => {
    const engines = [
      { name: "@x/a", version: "1.0.0", closure: ["@x/a@1.0.0 sha512-a", "dep@2.0.0 sha512-d"] },
      { name: "b", version: "3.1.0", closure: ["b@3.1.0 sha512-b"] },
    ];
    const stamp = engineStamp(engines);
    expect(stamp).toMatch(/^@x\/a@1\.0\.0#[0-9a-f]{12} b@3\.1\.0#[0-9a-f]{12}$/);
    expect(stampChanges(stamp, stamp)).toEqual([]);
    // A new version of a package that an engine pulls in moves only the hash of that engine
    const moved = engineStamp([{ ...engines[0]!, closure: ["@x/a@1.0.0 sha512-a", "dep@2.0.1 sha512-e"] }, engines[1]!]);
    const changes = stampChanges(stamp, moved);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatch(/^@x\/a: 1\.0\.0#\w{12} to 1\.0\.0#\w{12}$/);
    expect(stampChanges("a@1#x", "b@1#y")).toEqual(["b is new (1#y)", "a is gone (1#x)"]);
  });

  it("groups the jobs by their version of Node.js, so that a read over two engines is named", () => {
    const one = nodeVersions([1, 2, 3, 4, 5].map((job) => ({ job: String(job), node: "26.13.1" })));
    expect([...one.keys()]).toEqual(["26.13.1"]);
    // The jobs of run 50194984444: one runner image had 26.13.1, the newer image had 26.15.0
    const mixed = nodeVersions([
      { job: "5", node: "26.15.0" },
      { job: "2", node: "26.15.0" },
      { job: "3", node: "26.13.1" },
      { job: "4", node: "26.15.0" },
      { job: "1", node: "26.15.0" },
    ]);
    expect([...mixed]).toEqual([
      ["26.13.1", ["3"]],
      ["26.15.0", ["1", "2", "4", "5"]],
    ]);
    expect(nodeVersionsText(mixed)).toBe("26.13.1 (job 3); 26.15.0 (jobs 1, 2, 4, 5)");
    // The order of the versions is by number, not by text
    expect([...nodeVersions([{ job: "1", node: "26.9.0" }, { job: "2", node: "26.10.0" }]).keys()]).toEqual(["26.9.0", "26.10.0"]);
    expect(nodeVersions([]).size).toBe(0);
    // The env record gives process.version, with a "v"
    expect([...nodeVersions([{ job: "1", node: "v26.15.0" }, { job: "2", node: "26.15.0" }])]).toEqual([["26.15.0", ["1", "2"]]]);
  });

  it("has no read when the gate cannot tell the full entry from the light entry, or with fewer than 5 jobs", () => {
    const same = { ...LIGHT, node: LIGHT.context };
    expect(memoryRead(jobs(5, same), LIMITS).gate?.outcome).toBe("no read");
    expect(memoryRead(jobs(4), LIMITS).gate?.outcome).toBe("no read");
  });
});
