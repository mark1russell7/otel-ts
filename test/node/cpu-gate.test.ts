import { firstArm, gateRecord, gateRecordMargin, type JobRecords, type PairedTime } from "@mark1russell7/rigor-bench";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CPU_ARMS, CPU_CASES, cpuMarginOf, cpuRead, cpuRecordCases, type CpuArm } from "../../bench/cpu-gate.ts";

const ROUNDS = 48;

/** Made-up records of one job: the time of `profile` is `factor` times the time of `plain`, with a small noise from the round. */
function job(index: number, factor: number): JobRecords {
  const candidate: PairedTime[] = [];
  const aa: PairedTime[] = [];
  for (const [caseIndex, name] of CPU_CASES.entries()) {
    for (let round = 0; round < ROUNDS; round++) {
      const noise = (((round * 7 + index * 3 + caseIndex) % 5) - 2) * 0.002;
      const a = 1000 * (1 + noise);
      const first = firstArm(round, caseIndex);
      candidate.push({ case: name, round, first, a, b: a * factor * (1 + noise / 2) });
      aa.push({ case: name, round, first, a, b: a * (1 - noise / 2) });
    }
  }
  return { job: String(index + 1), candidate, aa };
}

const jobs = (count: number, factor: number): JobRecords[] => Array.from({ length: count }, (_, index) => job(index, factor));

describe("cpuRead", () => {
  it("gives the ratio of each case in each job, and the margin of 5 jobs", () => {
    const read = cpuRead(jobs(5, 1.02), undefined);

    expect(read.ratios).toHaveLength(10);
    for (const item of read.ratios) {
      expect(item.ratio).toBeGreaterThan(1.01);
      expect(item.ratio).toBeLessThan(1.03);
      expect(item.aaRatio).toBeGreaterThan(0.99);
      expect(item.aaRatio).toBeLessThan(1.01);
    }
    expect(read.derived).toBeDefined();
    expect(Math.exp(read.derived?.limit ?? 0)).toBeGreaterThan(1.02);
    expect(read.gate).toBeUndefined();
  });

  it("gives no margin with fewer than 5 jobs", () => {
    expect(cpuRead(jobs(4, 1.02), undefined).derived).toBeUndefined();
  });

  it("passes a capture within the margin, and blocks a capture beyond it", () => {
    const margin = Math.log(1.05);

    expect(cpuRead(jobs(5, 1.02), margin).gate?.outcome).toBe("pass");
    expect(cpuRead(jobs(5, 1.2), margin).gate?.outcome).toBe("block");
  });

  it("gives a gate record with the ratio of the worst job of each case, and with the outcome of the gate", () => {
    const margin = Math.log(1.05);
    const record = (factor: number) => gateRecord({ gate: "cpu", at: "2026-12-22T00:00:00Z", cases: cpuRecordCases(cpuRead(jobs(5, factor), margin), margin) });
    const pass = record(1.02);
    expect(pass.outcome).toBe("pass");
    expect(pass.cases.map((item) => item.case).sort()).toEqual([...CPU_CASES].sort());
    for (const item of pass.cases) expect(item).toMatchObject({ outcome: "within", value: expect.closeTo(1.02, 1), limit: expect.closeTo(1.05, 10), unit: "ratio" });
    expect(gateRecordMargin(pass)).toBeGreaterThan(0);
    const block = record(1.2);
    expect(block.outcome).toBe("block");
    expect(gateRecordMargin(block)).toBeLessThan(0);
    // A read with no margin has no claim.
    expect(cpuRecordCases(cpuRead(jobs(5, 1.02), undefined), margin)).toEqual([]);
  });
});

describe("the arms of the gate", () => {
  const arm = (id: CpuArm["id"]): CpuArm => {
    const found = CPU_ARMS.find((item) => item.id === id);
    if (found === undefined) throw new Error(`no arm ${id}`);
    return found;
  };

  it("holds a heap capture to the budget of a CPU capture until it has a margin of its own", () => {
    expect(cpuMarginOf(arm("heap"), { CPU_MARGIN: "1.1" })).toBeCloseTo(Math.log(1.1), 12);
    expect(cpuMarginOf(arm("heap"), { CPU_MARGIN: "1.1", HEAP_MARGIN: "1.04" })).toBeCloseTo(Math.log(1.04), 12);
    // The workflow gives an empty text to clear a margin.
    expect(cpuMarginOf(arm("heap"), { CPU_MARGIN: "1.1", HEAP_MARGIN: "" })).toBeCloseTo(Math.log(1.1), 12);
  });

  it("only reports the arm of the spans until it has a margin of its own", () => {
    expect(cpuMarginOf(arm("spans"), { CPU_MARGIN: "1.1" })).toBeUndefined();
    expect(cpuMarginOf(arm("spans"), { SPANS_MARGIN: "1.3" })).toBeCloseTo(Math.log(1.3), 12);
  });

  it("have a margin of their own in the workflow, which blocks a cost that the budget of a CPU capture lets pass", () => {
    const workflow = readFileSync(new URL("../../.github/workflows/measure-cpu.yml", import.meta.url), "utf8");
    const env = Object.fromEntries([...workflow.matchAll(/^ +([A-Z]+_MARGIN): "([^"]*)"$/gm)].map(([, name, value]) => [name, value]));
    const outcome = (id: CpuArm["id"], factor: number) => cpuRead(jobs(5, factor), cpuMarginOf(arm(id), env)).gate?.outcome;

    expect(Object.keys(env).sort()).toEqual(CPU_ARMS.map((item) => item.marginEnv).sort());
    // The worst job of the 20 jobs of the margins passes, and two times its cost is a block
    expect([outcome("heap", 1.041), outcome("heap", 1.082)]).toEqual(["pass", "block"]);
    expect([outcome("spans", 1.153), outcome("spans", 1.306)]).toEqual(["pass", "block"]);
  });

  it("refuses a margin that is no ratio above 1", () => {
    for (const text of ["1", "0.9", "5 %", "Infinity"]) expect(() => cpuMarginOf(arm("profile"), { CPU_MARGIN: text })).toThrow(/CPU_MARGIN is a ratio above 1/);
  });

  it("blocks a heap capture that costs more than its budget", () => {
    const margin = cpuMarginOf(arm("heap"), { CPU_MARGIN: "1.1" });

    expect(cpuRead(jobs(5, 1.04), margin).gate?.outcome).toBe("pass");
    expect(cpuRead(jobs(5, 1.25), margin).gate?.outcome).toBe("block");
  });
});
