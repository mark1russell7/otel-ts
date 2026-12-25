/**
 * The read of the CPU gate: the CPU time that a capture of the entry `/node/profile` adds to a fixed work.
 *
 * Each job of CI runs the pairs of `freshRun` of rigor-bench (`bench/cpu.ts`). Each arm of each pair is a fresh child
 * (`bench/cpu-child.ts`). The base arm `plain` does the work only. A candidate arm does the same work during a capture:
 *
 * - `profile`: a CPU capture, on the works `flat` and `deep`.
 * - `heap`: a heap capture, on the work `allocate`. The cost of a heap sample comes from the allocations.
 * - `spans`: a CPU capture with the span of each sample, on the work `await`. The cost comes from the callbacks.
 *
 * The A/A pair is (`plain`, `plain`). The time of a child is its CPU time, not its wall time, because the sampler of the
 * profiler runs on a second thread. Each arm has a read and a margin of its own.
 *
 * - Without a margin, the read only reports. It gives the ratio of each case in each job. With 5 jobs or more, it also
 *   gives the margin of the jobs. The margin is `runLimit()` over the worst log ratio of each job: the worst value plus
 *   the range.
 * - With a margin, the read gives the claim "the capture is not slower by more than the margin" of `notSlowerVerdict()`.
 */
import { caseRatios, notSlowerVerdict, runLimit, type GateRecordCase, type JobRecords, type NotSlowerVerdict, type RunLimit } from "@mark1russell7/rigor-bench";

/** The cases of the work of the arm `profile`. `flat` is one hot function. `deep` is a recursion, so each sample has a deep stack. */
export const CPU_CASES = ["flat", "deep"] as const;

/** A candidate arm of the gate: the works that it runs, and the variable of its margin */
export interface CpuArm {
  readonly id: "profile" | "heap" | "spans";
  readonly cases: readonly string[];
  /** The variable of the environment with the margin of the arm: a ratio above 1 */
  readonly marginEnv: string;
  /** The variable of the margin that holds for the arm until it has a margin of its own */
  readonly budgetEnv?: string;
  /** The words of the capture in the line of the gate */
  readonly capture: string;
}

/**
 * The candidate arms. The workflow gives each arm a margin of its own. Without `HEAP_MARGIN`, a heap capture has the
 * budget of a CPU capture: it can add at most `CPU_MARGIN`. The arm `spans` is an option that is off by default, so without
 * a margin it only reports.
 */
export const CPU_ARMS: readonly CpuArm[] = [
  { id: "profile", cases: CPU_CASES, marginEnv: "CPU_MARGIN", capture: "a capture" },
  { id: "heap", cases: ["allocate"], marginEnv: "HEAP_MARGIN", budgetEnv: "CPU_MARGIN", capture: "a heap capture" },
  { id: "spans", cases: ["await"], marginEnv: "SPANS_MARGIN", capture: "a capture with the spans of the samples" },
];

/** A case of the work. */
export type CpuCase = (typeof CPU_CASES)[number] | "allocate" | "await";

/** This function reads the margin of an arm from the environment, as a log. No margin and no budget give `undefined`. */
export function cpuMarginOf(arm: CpuArm, env: Readonly<Record<string, string | undefined>>): number | undefined {
  for (const name of [arm.marginEnv, ...(arm.budgetEnv === undefined ? [] : [arm.budgetEnv])]) {
    const text = env[name];
    if (text === undefined || text === "") continue;
    const ratio = Number(text);
    if (!(Number.isFinite(ratio) && ratio > 1)) throw new RangeError(`${name} is a ratio above 1, for example 1.05, not ${JSON.stringify(text)}.`);
    return Math.log(ratio);
  }
  return undefined;
}

/** The fewest jobs that give a margin: the limit of a gate comes from 5 or more runs. */
export const MIN_CPU_JOBS = 5;

/** The ratio of one case in one job: the time of `profile` over the time of `plain`, and the same for the A/A pair. */
export interface CpuRatio {
  readonly job: string;
  readonly case: string;
  readonly ratio: number;
  readonly aaRatio: number | undefined;
  readonly rounds: number;
}

/** The read of the gate over the jobs. */
export interface CpuRead {
  readonly ratios: readonly CpuRatio[];
  /** The margin that the jobs give, on a log scale. It is `undefined` with fewer than 5 jobs. */
  readonly derived: RunLimit | undefined;
  /** The verdict of the claim. It is `undefined` when the read has no margin. */
  readonly gate: NotSlowerVerdict | undefined;
}

/**
 * This function gives the read of the gate over the jobs.
 *
 * @param margin - the margin of the claim on a log scale, for example `Math.log(1.05)`. Without it, the read only reports.
 */
export function cpuRead(jobs: readonly JobRecords[], margin: number | undefined): CpuRead {
  const ratios: CpuRatio[] = [];
  for (const job of jobs) {
    const aa = new Map(caseRatios(job.aa).map((item) => [item.case, item.ratio]));
    for (const item of caseRatios(job.candidate)) ratios.push({ job: job.job, case: item.case, ratio: item.ratio, aaRatio: aa.get(item.case), rounds: item.rounds });
  }
  let derived: RunLimit | undefined;
  if (jobs.length >= MIN_CPU_JOBS) {
    const worst = jobs.map((job) => Math.max(...ratios.filter((item) => item.job === job.job).map((item) => Math.log(item.ratio))));
    derived = runLimit(worst, { digits: 4 });
  }
  const gate = margin === undefined ? undefined : notSlowerVerdict(jobs, { margin });
  return { ratios, derived, gate };
}

/**
 * This function gives the cases of the gate record: each case of the claim with the ratio of its worst job and the limit.
 * A read with no margin has no claim, so it gives no cases.
 */
export function cpuRecordCases(read: Pick<CpuRead, "ratios" | "gate">, margin: number): GateRecordCase[] {
  return (read.gate?.cases ?? []).map((item) => {
    const ratios = read.ratios.filter((ratio) => ratio.case === item.case).map((ratio) => ratio.ratio);
    return { case: item.case, outcome: item.outcome, ...(ratios.length === 0 ? {} : { value: Math.max(...ratios) }), limit: Math.exp(margin), unit: "ratio" };
  });
}

/** The packages that the children of the gate load: the entry `/node/profile` and the child itself. */
export const CPU_ENGINES: readonly string[] = ["@mark1russell7/text", "@opentelemetry/api"];
