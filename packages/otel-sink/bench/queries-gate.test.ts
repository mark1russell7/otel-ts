import { armOrder } from "@mark1russell7/rigor-bench";
import { canonicalJson, sha256Hex } from "@mark1russell7/rigor-generators";
import { describe, expect, it } from "vitest";
import { DEFAULT_LIMIT } from "../src/api.ts";
import { openStore } from "../src/store.ts";
import { statementPlan } from "./fixture.ts";
import {
  AA_ARM,
  BASE_ARM,
  BUDGET_MS,
  caseQuery,
  fixtureRows,
  LARGE_ARM,
  QUERY_CASES,
  QUERY_LIMIT,
  QUERY_NOW_MS,
  queriesRead,
  SMALL_SINCE_NS,
  smallRows,
  type ChildRecord,
  type SkipRecord,
} from "./queries-gate.ts";

/**
 * Made-up children of `jobs` jobs. The small arm and its copy take `smallMs`, and the large arm takes `largeMs`. Each
 * time has a small noise of the round. Each child of a case gives the same answer.
 */
function children(jobs: number, rounds: number, smallMs: number, largeMs: number): ChildRecord[] {
  const records: ChildRecord[] = [];
  for (let job = 1; job <= jobs; job++)
    for (const name of QUERY_CASES)
      for (let round = 0; round < rounds; round++)
        for (const [position, arm] of armOrder([BASE_ARM, LARGE_ARM, AA_ARM], round).entries()) {
          const noise = 1 + (((round * 7 + job * 3 + position) % 5) - 2) * 0.002;
          records.push({ record: "child", job: String(job), arm, case: name, round, position, ms: (arm === LARGE_ARM ? largeMs : smallMs) * noise, rows: 50, answer: `answer of ${name}` });
        }
  return records;
}

describe("queriesRead", () => {
  it("passes a large store that takes the time of the small store, and derives the margin of 5 jobs", () => {
    const read = queriesRead(children(5, 24, 2, 2.1));
    expect(read.budget).toBe("within");
    expect(read.answer).toBe("within");
    expect(read.budgets).toHaveLength(5 * QUERY_CASES.length);
    expect(read.ratios.every((item) => Math.abs(item.ratio - 1.05) < 0.01)).toBe(true);
    expect(read.derived).toBeDefined();
    expect(Math.exp(read.derived?.limit ?? 0)).toBeGreaterThan(1.05);
    expect(read.gate).toBeUndefined();
    const gated = queriesRead(children(5, 24, 2, 2.1), [], Math.log(1.5));
    expect(gated.gate?.outcome).toBe("pass");
  });

  it("blocks a large store that reads each row: over the budget, and slower than the margin", () => {
    const read = queriesRead(children(5, 24, 60, 600), [], Math.log(1.5));
    expect(read.budget).toBe("beyond");
    expect(read.budgets.every((item) => item.outcome === "beyond" && (item.ms ?? 0) > BUDGET_MS)).toBe(true);
    expect(read.gate?.outcome).toBe("block");
    expect(Math.exp(read.derived?.limit ?? 0)).toBeGreaterThan(9);
  });

  it("reads a skip over the time limit as beyond, and another skip as no read", () => {
    const records = children(1, 12, 2, 2).filter((child) => child.case !== "traces-6h");
    const skip = (kind: string): SkipRecord => ({ job: "1", arm: LARGE_ARM, case: "traces-6h", reason: "took more than 120000 ms", kind });
    expect(queriesRead(records, [skip("time")]).budget).toBe("beyond");
    expect(queriesRead(records, [skip("memory")]).budget).toBe("no read");
    expect(queriesRead(records).budget).toBe("no read");
  });

  it("blocks two answers of one case, and gives no margin with fewer than 5 jobs", () => {
    const records = children(4, 12, 2, 2).map((child) => (child.arm === LARGE_ARM && child.case === "metric-names-1h" ? { ...child, answer: "another answer" } : child));
    const read = queriesRead(records);
    expect(read.answer).toBe("beyond");
    expect(read.answers.find((item) => item.case === "metric-names-1h")?.answers).toBe(2);
    expect(read.derived).toBeUndefined();
    expect(queriesRead([]).budget).toBe("no read");
  });

  it("refuses two children of one arm in one round", () => {
    const records = children(1, 12, 2, 2);
    expect(() => queriesRead([...records, records[0] as ChildRecord])).toThrow(RangeError);
  });
});

describe("the fixture", () => {
  it("asks for the rows of a page of the sink", () => {
    expect(QUERY_LIMIT).toBe(DEFAULT_LIMIT);
  });

  it("gives the rows in the order of their time, and the small store holds the rows of each window", () => {
    const now = BigInt(QUERY_NOW_MS) * 1_000_000n;
    let lastSpan = 0n;
    let lastPoint = 0n;
    let spans = 0;
    let points = 0;
    for (const rows of fixtureRows(0.002)) {
      for (const span of rows.spans ?? []) {
        expect(span.startNs).toBeGreaterThanOrEqual(lastSpan);
        expect(span.startNs).toBeLessThan(now);
        lastSpan = span.startNs;
        spans++;
      }
      for (const point of rows.points ?? []) {
        expect(point.timeNs).toBeGreaterThanOrEqual(lastPoint);
        expect(point.timeNs).toBeLessThan(now);
        lastPoint = point.timeNs;
        points++;
      }
      const kept = smallRows(rows);
      expect([...(kept.spans ?? []).map((span) => span.startNs), ...(kept.points ?? []).map((point) => point.timeNs)].every((ns) => ns >= SMALL_SINCE_NS)).toBe(true);
    }
    expect([spans, points]).toEqual([1000, 2000]);
    const [first] = fixtureRows(0.002);
    const [again] = fixtureRows(0.002);
    expect(first).toEqual(again);
  });

  it("gives the same answer in the two stores, and reads each window from a time index with no scan", () => {
    const large = openStore(":memory:");
    const small = openStore(":memory:");
    try {
      for (const rows of fixtureRows(0.01)) {
        large.insert(rows);
        const kept = smallRows(rows);
        if (kept.spans !== undefined || kept.points !== undefined) small.insert(kept);
      }
      for (const id of QUERY_CASES) {
        const query = caseQuery(id);
        const answer = query.run(large.db);
        expect(answer.length).toBeGreaterThan(0);
        expect(sha256Hex(canonicalJson(query.run(small.db)))).toBe(sha256Hex(canonicalJson(answer)));
        const plan = statementPlan(large.db, id, query.part.sql, query.part.params);
        expect(plan.scans).toEqual([]);
        expect(plan.steps.join("\n")).toMatch(id.startsWith("traces-") ? /USING INDEX spans_start \(start_ns>\?\)/ : /USING INDEX points_time \(time_ns>\?\)/);
      }
    } finally {
      large.close();
      small.close();
    }
  });
});
