import { readFileSync } from "node:fs";
import { armOrder, gateRecord, gateRecordMargin } from "@mark1russell7/rigor-bench";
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
  GROWTH_MARGIN,
  growthLimit,
  LARGE_ARM,
  MIN_MARGIN_RUNS,
  QUERY_CASES,
  QUERY_LIMIT,
  QUERY_NOW_MS,
  queriesCases,
  queriesRead,
  SMALL_SINCE_NS,
  smallRows,
  type ChildRecord,
  type SkipRecord,
} from "./queries-gate.ts";

/**
 * Made-up children of `jobs` jobs. The small arm and its copy take `smallMs`, and the large arm takes `largeMs`. Each
 * time has a small noise of the round. Each child of a case gives the same answer. `planted` gives a factor on the
 * times of the large arm for one case.
 */
function children(jobs: number, rounds: number, smallMs: number, largeMs: number, planted: Readonly<Partial<Record<string, number>>> = {}): ChildRecord[] {
  const records: ChildRecord[] = [];
  for (let job = 1; job <= jobs; job++)
    for (const name of QUERY_CASES)
      for (let round = 0; round < rounds; round++)
        for (const [position, arm] of armOrder([BASE_ARM, LARGE_ARM, AA_ARM], round).entries()) {
          const noise = 1 + (((round * 7 + job * 3 + position) % 5) - 2) * 0.002;
          records.push({ record: "child", job: String(job), arm, case: name, round, position, ms: (arm === LARGE_ARM ? largeMs * (planted[name] ?? 1) : smallMs) * noise, rows: 50, answer: `answer of ${name}` });
        }
  return records;
}

/** The times of one recorded run: by job, case and arm, in the order of the rounds */
interface RecordedRun {
  readonly run: number;
  readonly jobs: Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, readonly number[]>>>>>>;
}

const recorded = JSON.parse(readFileSync(new URL("./queries-run.json", import.meta.url), "utf8")) as RecordedRun;

/** The cases of the recorded run. The run came before the cases of the service graph, so it has the first 6 cases only. */
const RECORDED_CASES: readonly string[] = Object.keys(recorded.jobs["1"] ?? {});

/**
 * The children of the recorded run. The queries of the run are the queries of the main branch, and 3 of its 6 cases had
 * no outcome at the margin 1.0274. `planted` gives a factor on the times of the large arm for one case.
 */
function recordedChildren(planted: Readonly<Partial<Record<string, number>>> = {}): ChildRecord[] {
  const records: ChildRecord[] = [];
  for (const [job, cases] of Object.entries(recorded.jobs))
    for (const [name, arms] of Object.entries(cases)) {
      const rounds = arms[BASE_ARM]?.length ?? 0;
      for (let index = 0; index < rounds; index++) {
        const round = (Number(job) - 1) * rounds + index;
        // The order of `freshRun`: each case starts two rounds after the case before it.
        const order = armOrder([BASE_ARM, LARGE_ARM, AA_ARM], round + 2 * (QUERY_CASES as readonly string[]).indexOf(name));
        for (const [position, arm] of order.entries())
          records.push({ record: "child", job, arm, case: name, round, position, ms: (arms[arm]?.[index] ?? Number.NaN) * (arm === LARGE_ARM ? (planted[name] ?? 1) : 1), rows: 50, answer: `answer of ${name}` });
      }
    }
  return records;
}

describe("the growth claim on a recorded run", () => {
  it("passes the queries of the main branch, where the margin of one run gave no read", () => {
    const records = recordedChildren();
    expect(RECORDED_CASES).toEqual(QUERY_CASES.slice(0, 6));
    expect(records).toHaveLength(5 * RECORDED_CASES.length * 24 * 3);
    const old = queriesRead(records, [], 1.0274);
    expect(old.gate?.outcome).toBe("no read");
    expect(old.gate?.cases.filter((item) => item.outcome === "cannot decide").map((item) => item.case)).toEqual(["traces-15m", "traces-1h", "traces-6h"]);
    const read = queriesRead(records);
    expect(read.gate?.outcome).toBe("pass");
    expect(read.gate?.cases.map((item) => item.outcome)).toEqual(RECORDED_CASES.map(() => "within"));
  });

  it.each(RECORDED_CASES)("blocks a growth of 1.5 times in the case %s only", (name) => {
    const read = queriesRead(recordedChildren({ [name]: 1.5 }));
    expect(read.gate?.outcome).toBe("block");
    expect(read.gate?.cases.filter((item) => item.outcome === "beyond").map((item) => item.case)).toEqual([name]);
  });

  it("blocks a growth of 1.15 times, the smallest growth that the margin promises", () => {
    for (const name of RECORDED_CASES) expect(queriesRead(recordedChildren({ [name]: 1.15 })).gate?.outcome).toBe("block");
  });
});

describe("growthLimit", () => {
  it("gives the worst ratio plus the range over the jobs of many runs, and refuses fewer runs", () => {
    const runs = Array.from({ length: MIN_MARGIN_RUNS }, (_, index) => children(2, 12, 2, index === 0 ? 2.1 : 2));
    const limit = growthLimit(runs);
    expect(limit.values).toHaveLength(2 * MIN_MARGIN_RUNS);
    expect(Math.abs(Math.exp(limit.worst) - 1.05)).toBeLessThan(0.01);
    expect(limit.limit).toBeGreaterThan(limit.worst);
    expect(() => growthLimit(runs.slice(1))).toThrow(RangeError);
  });

  it("gives the margin in the code a value above each job of the recorded run", () => {
    const worst = Math.max(...queriesRead(recordedChildren()).ratios.map((item) => item.ratio));
    expect(worst).toBeGreaterThan(1.0274);
    expect(GROWTH_MARGIN).toBeGreaterThan(worst);
  });
});

describe("queriesRead", () => {
  it("passes a large store that takes the time of the small store", () => {
    const read = queriesRead(children(5, 24, 2, 2.1));
    expect(read.budget).toBe("within");
    expect(read.answer).toBe("within");
    expect(read.budgets).toHaveLength(5 * QUERY_CASES.length);
    expect(read.ratios.every((item) => Math.abs(item.ratio - 1.05) < 0.01)).toBe(true);
    expect(read.gate?.outcome).toBe("pass");
  });

  // The recorded run has no case of the service graph, so this test plants the growth in each case of the gate.
  it.each(QUERY_CASES)("blocks a growth of 1.5 times in the case %s of the gate only", (name) => {
    const read = queriesRead(children(5, 24, 2, 2.03, { [name]: 1.5 }));
    expect(read.gate?.outcome).toBe("block");
    expect(read.gate?.cases).toHaveLength(QUERY_CASES.length);
    expect(read.gate?.cases.filter((item) => item.outcome !== "within").map((item) => [item.case, item.outcome])).toEqual([[name, "beyond"]]);
  });

  it("blocks a large store that reads each row: over the budget, and slower than the margin", () => {
    const read = queriesRead(children(5, 24, 60, 600));
    expect(read.budget).toBe("beyond");
    expect(read.budgets.every((item) => item.outcome === "beyond" && (item.ms ?? 0) > BUDGET_MS)).toBe(true);
    expect(read.gate?.outcome).toBe("block");
  });

  it("gives the budget, the answer and the growth as the cases of a gate record", () => {
    const record = (list: readonly ChildRecord[]) => gateRecord({ gate: "queries", at: "2026-12-22T00:00:00Z", cases: queriesCases(queriesRead(list)) });
    const pass = record(children(5, 24, 2, 2.1));
    expect(pass.outcome).toBe("pass");
    expect(pass.cases).toMatchObject([
      { case: "budget", outcome: "within", value: expect.closeTo(2.1, 1), limit: BUDGET_MS, unit: "ms" },
      { case: "same answer", outcome: "within" },
      { case: "growth", outcome: "within", value: expect.closeTo(1.05, 1), limit: GROWTH_MARGIN, unit: "ratio" },
    ]);
    expect(gateRecordMargin(pass)).toBeGreaterThan(0);
    const block = record(children(5, 24, 60, 600));
    expect(block.outcome).toBe("block");
    expect(gateRecordMargin(block)).toBeLessThan(-1);
    const none = record([]);
    expect(none.outcome).toBe("no read");
    expect(none.cases.map((item) => item.value)).toEqual([undefined, undefined, undefined]);
  });

  it("reads a skip over the time limit as beyond, and another skip as no read", () => {
    const records = children(1, 12, 2, 2).filter((child) => child.case !== "traces-6h");
    const skip = (kind: string): SkipRecord => ({ job: "1", arm: LARGE_ARM, case: "traces-6h", reason: "took more than 120000 ms", kind });
    expect(queriesRead(records, [skip("time")]).budget).toBe("beyond");
    expect(queriesRead(records, [skip("memory")]).budget).toBe("no read");
    expect(queriesRead(records).budget).toBe("no read");
  });

  it("blocks two answers of one case, and gives no growth verdict with no children", () => {
    const records = children(4, 12, 2, 2).map((child) => (child.arm === LARGE_ARM && child.case === "metric-names-1h" ? { ...child, answer: "another answer" } : child));
    const read = queriesRead(records);
    expect(read.answer).toBe("beyond");
    expect(read.answers.find((item) => item.case === "metric-names-1h")?.answers).toBe(2);
    expect(queriesRead([]).budget).toBe("no read");
    expect(queriesRead([]).gate).toBeUndefined();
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
        expect(plan.steps.join("\n")).toMatch(id.startsWith("metric-names-") ? /USING INDEX points_time \(time_ns>\?\)/ : /USING INDEX spans_start \(start_ns>\?\)/);
      }
    } finally {
      large.close();
      small.close();
    }
  });
});

describe("statementPlan", () => {
  it("counts a scan of a table of the store, and not a scan of a table that the statement makes", () => {
    const store = openStore(":memory:");
    try {
      const sql = `WITH win AS MATERIALIZED (SELECT service FROM spans WHERE start_ns >= ?)
        SELECT service, COUNT(*) FROM win GROUP BY service UNION ALL SELECT service, COUNT(*) FROM spans s WHERE name = 'x' GROUP BY service`;
      const plan = statementPlan(store.db, "mixed", sql, [0]);
      expect(plan.steps).toContain("SCAN win");
      expect(plan.scans).toEqual(["SCAN s USING INDEX spans_service_start"]);
    } finally {
      store.close();
    }
  });
});
