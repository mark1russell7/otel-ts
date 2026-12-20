/**
 * The read of the heap probe: for each harness and each count of GCs, the bytes that `/node/context` adds to the bare
 * API, with the statistics of the memory gate (`bench/memory-gate.ts`).
 *
 * Each job starts four arms for each harness in each round: `api-a`, `api-b`, `context-a` and `context-b`. The value of
 * a round is `context-a` minus `api-a`, and the A/A value is `context-b` minus `api-b`, as in the gate.
 */
import { budgetVerdict, runLimit, type BudgetRound } from "@mark1russell7/rigor-bench";

/** The count of the reads of each child: after one, two and three full GCs. */
export const GC_READS = 3;

/** The arms of one harness. */
export const PROBE_ARMS = ["api-a", "api-b", "context-a", "context-b"] as const;

/** The id of an arm of one harness. */
export type ProbeArm = (typeof PROBE_ARMS)[number];

/** The record of one child: its job, its round, its harness, its arm and its reads in bytes. */
export interface HeapChild {
  readonly job: string;
  readonly round: number;
  readonly harness: string;
  readonly arm: string;
  readonly heaps: readonly number[];
}

/** The read of one harness at one count of GCs, over each job. */
export interface HeapRow {
  readonly harness: string;
  readonly gcs: number;
  readonly jobs: number;
  /** The smallest and the largest median of a job: the bytes that `context` adds to the bare API. */
  readonly low: number;
  readonly high: number;
  /** The largest A/A difference of a job. */
  readonly difference: number;
  /** The two heap limits that `runLimit()` gives from these jobs. They are absent with fewer than 5 jobs. */
  readonly limit?: number;
  readonly maxDifference?: number;
  /** The largest change of the read of one child from the count of GCs before. It is 0 for one GC. */
  readonly moved: number;
}

/** The fewest jobs that give a limit, as in the memory gate. */
const MIN_JOBS = 5;

/** This function gives the key of one child of one round. */
const keyOf = (job: string, harness: string, round: number, arm: string): string => JSON.stringify([job, harness, round, arm]);

/**
 * This function gives one row for each harness and each count of GCs, in the order of the harnesses of the records.
 *
 * @throws {RangeError} when a round does not have each arm once, or a child does not have each read as a finite number.
 */
export function heapRows(children: readonly HeapChild[]): HeapRow[] {
  const byKey = new Map<string, HeapChild>();
  const harnesses = new Map<string, Map<string, Set<number>>>();
  for (const child of children) {
    if (child.heaps.length !== GC_READS || !child.heaps.every(Number.isFinite)) {
      throw new RangeError(`heapRows: the arm ${JSON.stringify(child.arm)} in round ${child.round} needs ${GC_READS} finite reads.`);
    }
    const key = keyOf(child.job, child.harness, child.round, child.arm);
    if (byKey.has(key)) throw new RangeError(`heapRows: the arm ${JSON.stringify(child.arm)} comes twice in round ${child.round}.`);
    byKey.set(key, child);
    const jobs = harnesses.get(child.harness) ?? new Map<string, Set<number>>();
    jobs.set(child.job, (jobs.get(child.job) ?? new Set<number>()).add(child.round));
    harnesses.set(child.harness, jobs);
  }
  const rows: HeapRow[] = [];
  for (const [harness, jobs] of harnesses) {
    for (let read = 0; read < GC_READS; read++) {
      let moved = 0;
      const verdicts = [...jobs].map(([job, rounds]) => {
        const values: BudgetRound[] = [];
        const aa: BudgetRound[] = [];
        for (const round of rounds) {
          const heapOf = (arm: ProbeArm): number => {
            const child = byKey.get(keyOf(job, harness, round, arm));
            if (child === undefined) throw new RangeError(`heapRows: job ${job}, round ${round} of the harness ${JSON.stringify(harness)} has no child of the arm ${JSON.stringify(arm)}.`);
            const value = child.heaps[read] ?? Number.NaN;
            if (read > 0) moved = Math.max(moved, Math.abs(value - (child.heaps[read - 1] ?? Number.NaN)));
            return value;
          };
          // The gate holds a value below 0 at 0, so the probe does the same.
          values.push({ case: "context heap", round, value: Math.max(0, heapOf("context-a") - heapOf("api-a")) });
          aa.push({ case: "context heap", round, value: Math.max(0, heapOf("context-b") - heapOf("api-b")) });
        }
        const verdict = budgetVerdict(values, aa, { limit: Number.MAX_SAFE_INTEGER, maxDifference: Number.MAX_SAFE_INTEGER }).cases[0];
        if (verdict === undefined) throw new Error("heapRows: the budget verdict has no case.");
        return verdict;
      });
      const medians = verdicts.map((verdict) => verdict.median);
      const differences = verdicts.map((verdict) => verdict.difference ?? Number.NaN);
      const enough = verdicts.length >= MIN_JOBS;
      rows.push({
        harness,
        gcs: read + 1,
        jobs: verdicts.length,
        low: Math.min(...medians),
        high: Math.max(...medians),
        difference: Math.max(...differences),
        ...(enough
          ? {
              limit: runLimit(verdicts.map((verdict) => verdict.high), { digits: 0 }).limit,
              maxDifference: runLimit(differences, { digits: 0 }).limit,
            }
          : {}),
        moved,
      });
    }
  }
  return rows;
}
