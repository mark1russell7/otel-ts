import { describe, expect, it } from "vitest";
import { openStore } from "../../otel-sink/src/store.ts";
import { coverageCheck } from "../../otel-sink/src/coverage-check.ts";
import { brokenFirst, COVERAGE_STALE_MS, coverageProblems, readCoverageRecord } from "./coverage.ts";
import { coverageTable } from "./download.ts";
import { sampleCoverage, sampleQuery } from "./sample.ts";
import { checkAge } from "./shape.ts";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);

describe("the record of the coverage", () => {
  it("reads the answer of a real check of a store", () => {
    const store = openStore(":memory:");
    try {
      const gate = { floors: [{ service: "api", signal: "logs", key: "trace_id", share: 0.9 }], budgets: [{ series: 10 }], limits: [{ service: "api", measure: "lost.spans", limit: 2 }, { measure: "cross_service.traces", limit: 1 }], windowMs: 600_000 } as const;
      const record = readCoverageRecord(JSON.parse(JSON.stringify({ ...gate, last: coverageCheck(store.db, NOW, gate) })));
      expect(record).toEqual({
        floors: 1,
        budgets: 1,
        limits: 2,
        lastMs: NOW,
        windowMs: 600_000,
        readings: [{ service: "api", signal: "logs", key: "trace_id", floor: 0.9, better: "higher", records: 0, share: null, holds: false }],
        overruns: [],
        limitReadings: [
          { measure: "lost.spans", service: "api", unit: "{span}", better: "lower", limit: 2, value: 0, holds: true },
          { measure: "cross_service.traces", service: null, unit: "{trace}", better: "higher", limit: 1, value: 0, holds: false },
        ],
      });
      expect(coverageProblems(record)).toBe(2);
    } finally {
      store.close();
    }
  });

  it("reads a gate before its first check, and an answer that is not a record", () => {
    const empty = { floors: 0, budgets: 0, limits: 0, lastMs: null, windowMs: null, readings: [], overruns: [], limitReadings: [] };
    expect(readCoverageRecord({ floors: [{}], last: null })).toEqual({ ...empty, floors: 1 });
    expect(readCoverageRecord("not a record")).toEqual(empty);
  });

  it("skips a reading with no result, an overrun with no budget and a limit with no result", () => {
    const floor = { service: "api", signal: "logs", key: "trace_id", share: 1 };
    const last = { atMs: NOW, sinceMs: NOW - 1, readings: [{ floor, records: 1, share: 1 }, { records: 1, share: 1, holds: true }], overruns: [{ service: "api", metric: "m", series: 3 }], limits: [{ limit: { measure: "deep.share", limit: 1 } }] };
    expect(readCoverageRecord({ floors: [floor], last })).toMatchObject({ readings: [], overruns: [], limitReadings: [] });
  });

  it("counts the broken floors and the overruns, and puts the broken floors first", async () => {
    const record = readCoverageRecord(await sampleQuery(NOW)("coverage/floors", {}));
    expect(coverageProblems(record)).toBe(4);
    expect(brokenFirst(record.readings).map((one) => `${one.service} ${one.key} ${one.holds}`)).toEqual([
      "checkout trace_id false",
      "payments trace_id false",
      "checkout service.version true",
      "payments user.id true",
    ]);
  });

  it("marks a check stale at its limit", () => {
    expect([0, COVERAGE_STALE_MS - 1, COVERAGE_STALE_MS].map((ms) => checkAge(NOW - ms, NOW, COVERAGE_STALE_MS).stale)).toEqual([false, false, true]);
    expect(checkAge(null, NOW, COVERAGE_STALE_MS)).toEqual({ ms: null, text: "no check yet", stale: true });
  });

  it("gives a table with one row for each floor, each overrun and each limit", () => {
    const { columns, rows } = coverageTable(readCoverageRecord(sampleCoverage(NOW)));
    expect(rows.every((row) => row.length === columns.length)).toBe(true);
    expect(rows.map((row) => [row[1], row[4], row[9]])).toEqual([
      ["budget", "queue.depth", false],
      ["floor", "service.version", true],
      ["floor", "trace_id", false],
      ["floor", "trace_id", false],
      ["floor", "user.id", true],
      ["limit", "cross_service.traces", true],
      ["limit", "deep.share", true],
      ["limit", "orphans.share", true],
      ["limit", "lost.spans", false],
      ["limit", "lag.spans", true],
    ]);
  });
});
