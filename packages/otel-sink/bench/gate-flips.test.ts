/**
 * The flip tests of the query gate and the prune gate. The tests of `queriesRead()` and `pruneRead()` do not start the command, so
 * they do not show its exit code. Each test here starts the command `verdict` that the workflow starts, on records that
 * the test makes (`packages/otel-sink/bench/gate-flip.ts`). The limits are the limits of the test, not of the workflows.
 * So a new limit in a workflow does not change these tests.
 */
import { armOrder } from "@mark1russell7/rigor-bench";
import { describe, it } from "vitest";
import { expectFlip, JOBS, noiseOf, verdict, type Line, type Started } from "./gate-flip.ts";
import { PRUNE_ARMS, STOP_LIMIT_MS, WAL_LIMIT_BYTES, type PruneArmId } from "./prune-gate.ts";
import { BUDGET_MS, QUERY_CASES } from "./queries-gate.ts";
import { TEXT_CASE_IDS, TEXT_RUNG_IDS } from "./queries-text.ts";

const QUERIES = new URL("./queries.ts", import.meta.url);
const PRUNE = new URL("./prune.ts", import.meta.url);

/** The records of the text search: 10 fast searches at each rung. The rungs only report, but a lost rung is no read. */
const TEXT_LINES: readonly Line[] = JOBS.flatMap((job) => TEXT_RUNG_IDS.flatMap((arm) => TEXT_CASE_IDS.map((name) => ({ record: "text", job, arm, case: name, round: 0, rows: 50, samples: Array.from({ length: 10 }, () => 5) }))));

describe("the flip tests of the gates of the store", { timeout: 120_000 }, () => {
  it("the query gate: a query over its budget, a growth of 1.5, another answer and a lost case", () => {
    const records = (smallMs: number, largeMs: number, change: (line: Line) => Line | null = (line) => line): Line[] => [
      ...JOBS.flatMap((job, jobIndex) =>
        QUERY_CASES.flatMap((name) =>
          Array.from({ length: 24 }, (_, round) =>
            armOrder(["small", "large", "small~aa"], round).map((arm, position) =>
              change({ record: "child", job, arm, case: name, round, position, ms: (arm === "large" ? largeMs : smallMs) * noiseOf(round, jobIndex * 3 + position), rows: 50, answer: `the answer of ${name}` }),
            ),
          ).flat(),
        ),
      ).filter((line) => line !== null),
      ...TEXT_LINES,
    ];
    const gate = (lines: readonly Line[]): Started => verdict(QUERIES, lines);
    expectFlip(["otel-sink-queries"], gate(records(20, 20)), {
      budget: [gate(records(1.1 * BUDGET_MS, 1.1 * BUDGET_MS)), /block for 1 of 4 cases: budget\./],
      growth: [gate(records(20, 30)), /^growth: block\./m],
      answer: [gate(records(20, 20, (line) => (line["arm"] === "large" && line["case"] === "traces-1h" ? { ...line, answer: "another answer" } : line))), /block for 1 of 4 cases: same answer\./],
      lost: [gate(records(20, 20, (line) => (line["job"] === "3" && line["case"] === "traces-6h" ? null : line))), /no read for \d of 4 cases: budget/],
    });
  });

  it("the prune gate: a stop over the limit, a log over its size, a slower prune and a lost arm", () => {
    const records = ({ stopMs = STOP_LIMIT_MS / 2, walBytes = WAL_LIMIT_BYTES / 2, storeMs = 200, arms = Object.keys(PRUNE_ARMS) as PruneArmId[] }): Line[] =>
      JOBS.flatMap((job, jobIndex) =>
        Array.from({ length: 24 }, (_, round) =>
          armOrder([...arms, "bare~aa"], round).map((arm, position) => {
            const budget = arm !== "bare~aa" && PRUNE_ARMS[arm as PruneArmId].mode === "budget";
            const ms = (arm === "store" ? storeMs : arm === "budget" ? 200 : 100) * noiseOf(round, jobIndex * 3 + position);
            const stop = budget ? { longestMs: stopMs, calls: 90, loopMaxMs: stopMs, walBytes } : { longestMs: ms, calls: 1, loopMaxMs: 0 };
            return { record: "child", job, arm, case: "spans-100k", round, position, ms, rows: 100_000, vacuumMs: 10, ...stop };
          }),
        ).flat(),
      );
    const gate = (lines: readonly Line[]): Started => verdict(PRUNE, lines, { PRUNE_STORE_MARGIN: "3", PRUNE_BUDGET_MARGIN: "1.1" });
    expectFlip(["otel-sink-prune"], gate(records({})), {
      stop: [gate(records({ stopMs: STOP_LIMIT_MS + 1 })), /block for 1 of 4 cases: longest stop\./],
      log: [gate(records({ walBytes: WAL_LIMIT_BYTES + 1 })), /block for 1 of 4 cases: log size\./],
      slower: [gate(records({ storeMs: 400 })), /^store: block\./m],
      lost: [gate(records({ arms: (Object.keys(PRUNE_ARMS) as PruneArmId[]).filter((arm) => arm !== "budget") })), /no read for \d of \d cases: longest stop/],
    });
  });
});
