import { armOrder, gateRecord, gateRecordMargin } from "@mark1russell7/rigor-bench";
import { describe, expect, it } from "vitest";
import { openStore } from "../src/store.ts";
import { AA_ARM, AGED_SPANS, deletePlans, fixtureOf, fixtureSpans, KEPT_SPANS, PRUNE_ARMS, PRUNE_NOW_MS, pruneCases, pruneRead, STOP_LIMIT_MS, textIds, WAL_LIMIT_BYTES, type ChildRecord, type PruneArmId } from "./prune-gate.ts";

const ROWS = AGED_SPANS;
/** The made-up cost of each part of the delete of a row, in microseconds */
const PART_US = { bare: 10, size: 2, links: 1, refs: 3, trace: 1.5, service: 2.5, errors: 0.5, cache: 4, ids: 0.7 } as const;
const STORE_US = PART_US.bare + PART_US.size + PART_US.links + PART_US.refs + PART_US.trace + PART_US.service + PART_US.errors;
const ARM_US: Readonly<Record<PruneArmId, number>> = {
  bare: PART_US.bare,
  store: STORE_US,
  "no-size": STORE_US - PART_US.size,
  "no-links": STORE_US - PART_US.links,
  "text-ids": STORE_US + PART_US.ids,
  "no-refs": STORE_US - PART_US.refs,
  "no-trace-index": STORE_US - PART_US.links - PART_US.trace,
  "no-service-index": STORE_US - PART_US.service,
  "no-errors-index": STORE_US - PART_US.errors,
  "cache-64m": STORE_US - PART_US.cache,
  budget: STORE_US * 1.1,
  "budget-no-pause": STORE_US * 1.08,
  "budget-commit": STORE_US * 1.05,
};

/**
 * Made-up children of `jobs` jobs: each arm takes the time of its cost, with a small noise of the round, and a vacuum of
 * 100 ms. The arm `budget` stops the event loop for `stopMs`, and the arm `budget-commit` for twice `stopMs`.
 */
function children(jobs: number, rounds: number, stopMs: number): ChildRecord[] {
  const records: ChildRecord[] = [];
  const arms = [...(Object.keys(PRUNE_ARMS) as PruneArmId[]), AA_ARM];
  for (let job = 1; job <= jobs; job++)
    for (let round = 0; round < rounds; round++)
      for (const [position, arm] of armOrder(arms, round).entries()) {
        const us = arm === AA_ARM ? PART_US.bare : ARM_US[arm as PruneArmId];
        const noise = 1 + (((round * 7 + job * 3 + position) % 5) - 2) * 0.001;
        const deleteMs = (us * ROWS * noise) / 1000;
        const budget = arm !== AA_ARM && PRUNE_ARMS[arm as PruneArmId].mode === "budget";
        const stop = arm === "budget" ? stopMs : 2 * stopMs;
        const steps = { statement: stop / 2 + round, commit: stop / 4 + job, sweep: 1, vacuum: 0.5 };
        records.push({
          record: "child",
          job: String(job),
          arm,
          case: "spans-100k",
          round,
          position,
          ms: deleteMs + 100,
          rows: ROWS,
          vacuumMs: 100,
          longestMs: budget ? stop : deleteMs + 100,
          calls: budget ? 900 : 1,
          loopMaxMs: budget ? stop : 0,
          ...(budget ? { steps, logStartMs: stop / 5 + round, firstMs: stop / 2, walBytes: 2 ** 20 * (round + 1) } : {}),
        });
      }
  return records;
}

describe("pruneRead", () => {
  it("gives the cost of each part of the delete of a row from the differences of the arms", () => {
    const read = pruneRead(children(5, 4, 60));
    const cost = (part: string): number | undefined => read.costs.find((item) => item.part === part)?.us;
    expect(cost("all the delete of a row (store)")).toBeCloseTo(STORE_US, 1);
    expect(cost("the table, the index on the time and the transactions (bare)")).toBeCloseTo(PART_US.bare, 1);
    expect(cost("the trigger of the size")).toBeCloseTo(PART_US.size, 1);
    expect(cost("the trigger of the links")).toBeCloseTo(PART_US.links, 1);
    expect(cost("the ids as text, not as bytes")).toBeCloseTo(PART_US.ids, 1);
    expect(cost("the triggers of the references")).toBeCloseTo(PART_US.refs, 1);
    // The arm without the index also has no trigger of the links. Its pair is the arm `no-links`.
    expect(cost("the index spans_trace")).toBeCloseTo(PART_US.trace, 1);
    expect(cost("the index spans_service_start")).toBeCloseTo(PART_US.service, 1);
    expect(cost("the index spans_errors")).toBeCloseTo(PART_US.errors, 1);
    expect(cost("the misses of the default page cache")).toBeCloseTo(PART_US.cache, 1);
    expect(cost("the free of the pages (store)")).toBeCloseTo((100 * 1000) / ROWS, 3);
    expect(read.noise.us).toBeLessThan(0.1);
    expect(read.noise.jobs).toHaveLength(5);
  });

  it("passes the stop gate at the limit, and blocks it above the limit", () => {
    expect(pruneRead(children(1, 2, STOP_LIMIT_MS)).stop).toBe("within");
    const beyond = pruneRead(children(1, 2, STOP_LIMIT_MS + 1));
    expect(beyond.stop).toBe("beyond");
    expect(beyond.stops[0]?.longestMs).toBe(STOP_LIMIT_MS + 1);
    // The gate reads only the arm `budget`. The arm with no checkpoint at a commit only reports, also beyond the limit.
    const within = pruneRead(children(2, 3, STOP_LIMIT_MS));
    expect(within.stop).toBe("within");
    const other = within.stops.find((item) => item.arm === "budget-commit" && item.job === "2");
    expect(other).toMatchObject({ longestMs: 2 * STOP_LIMIT_MS, logStartMs: (2 * STOP_LIMIT_MS) / 5 + 2, firstMs: STOP_LIMIT_MS, walBytes: 3 * 2 ** 20 });
    // The longest step of each kind is the most over the rounds of the job.
    expect(other?.steps).toEqual({ statement: STOP_LIMIT_MS + 2, commit: STOP_LIMIT_MS / 2 + 2, sweep: 1, vacuum: 0.5 });
    // A child with no steps gives no read of the steps.
    const old = pruneRead(children(1, 2, 60).map(({ steps: _steps, ...child }) => child));
    expect(old.stops[0]?.steps).toBeUndefined();
    const noBudget = children(1, 2, 60).filter((child) => child.arm !== "budget");
    expect(pruneRead(noBudget).stop).toBe("no read");
  });

  it("passes the gate of the size of the log at the limit, and blocks it above the limit", () => {
    const withLog = (bytes: number | undefined): ChildRecord[] =>
      children(1, 2, 60).map((child) => (child.arm === "budget" ? { ...child, walBytes: bytes } : child));
    expect(pruneRead(children(1, 2, 60)).wal).toBe("within");
    expect(pruneRead(withLog(WAL_LIMIT_BYTES)).wal).toBe("within");
    expect(pruneRead(withLog(WAL_LIMIT_BYTES + 1)).wal).toBe("beyond");
    // The gate reads only the arm `budget`: a large log of another arm only reports.
    const other = children(1, 2, 60).map((child) => (child.arm === "budget-no-pause" ? { ...child, walBytes: 8 * WAL_LIMIT_BYTES } : child));
    expect(pruneRead(other).wal).toBe("within");
    // A child with no size of the log gives no read.
    expect(pruneRead(children(1, 2, 60).map(({ walBytes: _walBytes, ...child }) => child)).wal).toBe("no read");
  });

  it("gives the margin of each time claim from 5 jobs, and no margin from 4", () => {
    const five = pruneRead(children(5, 4, 60));
    // The time of an arm has the free of the pages (100 ms) in it.
    expect(Math.exp(five.derived.store?.limit ?? 0)).toBeGreaterThan((STORE_US * ROWS) / 1000 / ((PART_US.bare * ROWS) / 1000 + 100));
    expect(Math.exp(five.derived.budget?.limit ?? 0)).toBeGreaterThan(1.09);
    expect(five.gates.store).toBeUndefined();
    const four = pruneRead(children(4, 4, 60));
    expect(four.derived.store).toBeUndefined();
    expect(four.derived.budget).toBeUndefined();
  });

  it("gives the stop, the log and each time claim with a margin as the cases of a gate record", () => {
    const record = (list: readonly ChildRecord[], margins = {}) => gateRecord({ gate: "prune", at: "2026-12-22T00:00:00Z", cases: pruneCases(pruneRead(list, margins), margins) });
    const pass = record(children(5, 12, 60), { budget: Math.log(1.5) });
    expect(pass.outcome).toBe("pass");
    // The claim `store` has no margin, so it only reports and has no case.
    expect(pass.cases).toMatchObject([
      { case: "longest stop", outcome: "within", value: 60, limit: STOP_LIMIT_MS, unit: "ms" },
      { case: "log size", outcome: "within", value: 12 * 2 ** 20, limit: WAL_LIMIT_BYTES, unit: "bytes" },
      { case: "budget time", outcome: "within", value: expect.closeTo(1.1, 1), limit: expect.closeTo(1.5, 10), unit: "ratio" },
    ]);
    const block = record(children(1, 2, STOP_LIMIT_MS + 10));
    expect(block.outcome).toBe("block");
    expect(gateRecordMargin(block)).toBeCloseTo(-0.1, 10);
    // A read with no child of the arm `budget` has no value.
    const none = record(children(1, 2, 60).filter((child) => child.arm !== "budget"));
    expect(none.outcome).toBe("no read");
    expect(none.cases.map((item) => item.value)).toEqual([undefined, undefined]);
  });

  it("refuses two children of one arm in one round", () => {
    const records = children(1, 1, 60);
    expect(() => pruneRead([...records, records[0] as ChildRecord])).toThrow(RangeError);
  });
});

describe("the fixture", () => {
  it("has the spans past their age, then the spans in their age, in the order of their start", () => {
    const cutoff = BigInt(PRUNE_NOW_MS - 3 * 24 * 60 * 60 * 1000) * 1_000_000n;
    let aged = 0;
    let kept = 0;
    let last = 0n;
    for (const chunk of fixtureSpans()) {
      for (const span of chunk) {
        expect(span.startNs).toBeGreaterThanOrEqual(last);
        last = span.startNs;
        if (span.startNs < cutoff) aged++;
        else kept++;
      }
    }
    expect([aged, kept]).toEqual([AGED_SPANS, KEPT_SPANS]);
    const [first] = fixtureSpans().next().value ?? [];
    const [again] = fixtureSpans().next().value ?? [];
    expect(first).toEqual(again);
  });
});

describe("the fixture of the arm with the ids as text", () => {
  /** This function inserts one chunk of the fixture in a store, deletes its spans and gives the counts before and after. */
  const drop = (spans = fixtureSpans().next().value ?? []) => {
    const store = openStore(":memory:");
    try {
      store.insert({ spans });
      const read = (sql: string): unknown => Object.values(store.db.prepare(sql).get() ?? {})[0];
      const links = read("SELECT COUNT(*) FROM span_links");
      const form = read("SELECT typeof(trace_id) || length(trace_id) || typeof(span_id) || length(span_id) FROM spans");
      const linkForm = read("SELECT typeof(trace_id) || length(trace_id) || typeof(linked_span_id) || length(linked_span_id) FROM span_links");
      store.db.exec("DELETE FROM spans");
      return { links, form, linkForm, linksAfter: read("SELECT COUNT(*) FROM span_links") };
    } finally {
      store.close();
    }
  };

  it("keeps the ids as text, the store has them as bytes, and each one deletes the links", () => {
    const bytes = drop();
    const text = drop((fixtureSpans().next().value ?? []).map(textIds));
    expect(bytes.links).toBeGreaterThan(50);
    expect(bytes).toMatchObject({ form: "blob16blob8", linkForm: "blob16blob8", linksAfter: 0 });
    expect(text).toEqual({ links: bytes.links, form: "text32text16", linkForm: "text32text16", linksAfter: 0 });
    expect(fixtureOf("text-ids")).toBe("text-ids");
  });
});

describe("the plans of the delete of a span row", () => {
  it("search an index in each statement, and the gate sees the scan of a dropped index", () => {
    const store = openStore(":memory:");
    try {
      for (const plan of deletePlans(store.db)) expect(plan.scans, plan.statement).toEqual([]);
      store.db.exec("DROP INDEX spans_trace");
      const links = deletePlans(store.db).find((plan) => plan.statement === "the delete of the trigger of the links");
      expect(links?.scans).toEqual(["SCAN spans"]);
    } finally {
      store.close();
    }
  });
});
