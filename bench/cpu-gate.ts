/**
 * The read of the CPU gate: the CPU time that a capture of the entry `/node/profile` adds to a fixed work.
 *
 * Each job of CI runs the pairs of `freshRun` of rigor-bench (`bench/cpu.ts`). Each arm of each pair is a fresh child
 * (`bench/cpu-child.ts`). The base arm `plain` does the work only. The candidate arm `profile` does the same work during
 * a capture. The A/A pair is (`plain`, `plain`). The time of a child is its CPU time, not its wall time, because the
 * sampler of the profiler runs on a second thread.
 *
 * - Without a margin, the read only reports. It gives the ratio of each case in each job. With 5 jobs or more, it also
 *   gives the margin of the jobs. The margin is `runLimit()` over the worst log ratio of each job: the worst value plus
 *   the range.
 * - With a margin, the read gives the claim "the capture is not slower by more than the margin" of `notSlowerVerdict()`.
 */
import { caseRatios, notSlowerVerdict, runLimit, type GateRecordCase, type JobRecords, type NotSlowerVerdict, type RunLimit } from "@mark1russell7/rigor-bench";

/** The cases of the work. `flat` is one hot function. `deep` is a recursion, so each sample has a deep stack. */
export const CPU_CASES = ["flat", "deep"] as const;

/** A case of the work. */
export type CpuCase = (typeof CPU_CASES)[number];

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
