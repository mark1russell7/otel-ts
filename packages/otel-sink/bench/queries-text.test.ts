import { describe, expect, it } from "vitest";
import { openStore } from "../src/store.ts";
import {
  isTextRecord,
  TEXT_BUDGET_MS,
  TEXT_CASE_IDS,
  TEXT_RULES,
  TEXT_RUNG_IDS,
  TEXT_RUNGS,
  textRead,
  textRows,
  textSearch,
  weekRead,
  type TextRecord,
} from "./queries-text.ts";

/** Made-up records of 5 jobs: each search of a rung takes the time of the rung, and 1 search of 100 takes 10 times more */
const records = (times: readonly number[]): TextRecord[] =>
  TEXT_RUNG_IDS.flatMap((arm, rung) =>
    TEXT_CASE_IDS.flatMap((id) =>
      Array.from({ length: 5 }, (_, job): TextRecord => {
        const ms = times[rung] ?? 0;
        return { record: "text", job: String(job + 1), arm, case: id, round: job, rows: 50, samples: Array.from({ length: 20 }, (_, index) => (job === 0 && index === 0 ? 10 * ms : id === "text-common" ? ms / 10 : ms)) };
      }),
    ),
  );

describe("textRead", () => {
  it("gives the p95 of the slowest search of each rung, and one slow search does not change it", () => {
    const read = textRead(records([3, 30, 300]));
    expect(read.map((item) => [item.rung, item.rows, item.p95Ms, item.samples, item.outcome])).toEqual([
      ["logs-1e4", 10_000, 3, 300, "within"],
      ["logs-1e5", 100_000, 30, 300, "within"],
      ["logs-1e6", 1_000_000, 300, 300, "beyond"],
    ]);
    expect(read[2]?.cases["text-common"]).toBe(30);
  });

  it("reads the budget as within, and gives no read for a rung with a search that has no time", () => {
    expect(textRead(records([1, TEXT_BUDGET_MS, TEXT_BUDGET_MS + 0.1])).map((item) => item.outcome)).toEqual(["within", "within", "beyond"]);
    const partial = records([3, 30, 300]).filter((record) => !(record.arm === "logs-1e5" && record.case === "text-absent"));
    expect(textRead(partial).map((item) => item.outcome)).toEqual(["within", "no read", "beyond"]);
    expect(textRead([]).every((item) => item.outcome === "no read" && item.p95Ms === undefined)).toBe(true);
  });
});

describe("weekRead", () => {
  const rungs = textRead(records([3, 30, 300]));

  it("takes the first rung with the rows of the week or more", () => {
    expect(weekRead(0, rungs)).toEqual({ rung: "logs-1e4", outcome: "no index" });
    expect(weekRead(100_000, rungs)).toEqual({ rung: "logs-1e5", outcome: "no index" });
    expect(weekRead(100_001, rungs)).toEqual({ rung: "logs-1e6", outcome: "index" });
  });

  it("takes the last rung for more rows only when that rung is over the budget", () => {
    expect(weekRead(5_000_000, rungs)).toEqual({ rung: undefined, outcome: "index" });
    expect(weekRead(5_000_000, textRead(records([1, 2, 3])))).toEqual({ rung: undefined, outcome: "no read" });
    expect(weekRead(5, textRead([])).outcome).toBe("no read");
    expect(() => weekRead(Number.NaN, rungs)).toThrow(RangeError);
  });
});

describe("isTextRecord", () => {
  it("takes a record with samples, and refuses a record with none", () => {
    const [record] = records([1, 1, 1]);
    expect(isTextRecord(record)).toBe(true);
    expect(isTextRecord({ ...record, samples: [] })).toBe(false);
    expect(isTextRecord({ ...record, samples: ["1"] })).toBe(false);
    expect(isTextRecord({ ...record, record: "child" })).toBe(false);
    expect(isTextRecord(null)).toBe(false);
  });
});

describe("the store of a rung", () => {
  it("keeps each log record, and each search finds its known count of bodies", async () => {
    const store = openStore(":memory:", { rules: TEXT_RULES });
    try {
      // 20,000 records: the scale of the rung of 10^5
      for (const rows of textRows("logs-1e5", 0.2)) store.insert(rows);
      expect(store.sizes().logs.rows).toBe(20_000);
      expect(store.deleted().logs).toEqual({ aged: 0, capped: 0 });
      // The rule must hold the last rung too: a deleted row makes the rung smaller than its name.
      expect((store.sizes().logs.bytes / 20_000) * TEXT_RUNGS["logs-1e6"]).toBeLessThan(TEXT_RULES.logs.maxBytes);
      expect(TEXT_CASE_IDS.map((id) => textSearch(store.db, id).length)).toEqual([50, 2, 0]);
    } finally {
      store.close();
      await store.closed;
    }
  });
});
