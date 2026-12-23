/**
 * The read of the memory gate: the bytes that the entry `/node/context` adds to a process with only `@opentelemetry/api`.
 *
 * Each job of CI starts one fresh child for each arm in each round (`bench/memory.ts`). The arms are `api-a` and `api-b`
 * (the A/A pair of the baseline), `context-a` and `context-b`, and `node`. In each round, the value of a case is the
 * measure of one arm minus the measure of one `api` arm:
 *
 * - `context rss` and `context heap`: `context-a` minus `api-a`, and the A/A arm `context-b` minus `api-b`.
 * - `node rss`: `node` minus `api-a`, and the A/A arm `node` minus `api-b`. The gate must see this case beyond the limit
 *   of `context rss`. Else the gate cannot tell the two entries apart, and it has no read.
 *
 * A value below 0 becomes 0. For a claim "at most the limit", this change can only make a pass harder.
 *
 * A limit comes from the jobs of 5 runs or more, never from one run. The read with limits also gives the margin of each
 * limit over the worst job. A margin below one heap mode gives a warning, before a job crosses the limit.
 */
import { createHash } from "node:crypto";
import { budgetVerdict, gateOf, runLimit, type BudgetRound, type CaseBudget, type Gate, type GateCaseOutcome, type GateRecordCase, type RunLimit } from "@mark1russell7/rigor-bench";
import type { EngineClosure } from "@mark1russell7/rigor-bench/code-stamp";

/** A measure of a child: the resident set or the live heap after a full GC, in bytes. */
export type Measure = "rss" | "heap";

/** The id of an arm of a job. */
export type ArmId = "api-a" | "api-b" | "context-a" | "context-b" | "node";

/** The case of a child: the entry that it loads. */
export type ChildCase = "api" | "context" | "node";

/** The name of a case of the gate. */
export type GateCase = "context rss" | "context heap" | "node rss";

/** One arm of a job: its id and the case of its child. */
export interface MemoryArm {
  readonly id: ArmId;
  readonly case: ChildCase;
}

/** One case of the gate: one measure of one arm over one `api` arm, and the same for the A/A pair. */
export interface MemoryCase {
  readonly case: GateCase;
  readonly measure: Measure;
  readonly arm: readonly [ArmId, ArmId];
  readonly aa: readonly [ArmId, ArmId];
}

/** The record of one child: its arm, its round and its two measures in bytes. */
export interface MemoryChild {
  readonly arm: string;
  readonly round: number;
  readonly rss: number;
  readonly heap: number;
}

/** The children of one job of CI. `run` names the workflow run and its attempt. A job with no `run` gives no run. */
export interface MemoryJob {
  readonly run?: string;
  readonly job: string;
  readonly children: readonly MemoryChild[];
}

/** The budget rounds of one case of one job, and the rounds of its A/A pair. */
export interface CaseRounds {
  readonly rounds: BudgetRound[];
  readonly aa: BudgetRound[];
}

/** The limit of one measure, in bytes, and the largest A/A difference that the measure allows. */
export interface MeasureLimit {
  readonly limit: number;
  readonly maxDifference: number;
}

/** The limits of the gate. */
export type MemoryLimits = Readonly<Record<Measure, MeasureLimit>>;

/** The budget verdict of one case of one job. */
export type CaseRead = Omit<CaseBudget, "case"> & { readonly case: GateCase };

/** The read of one job. */
export interface JobRead {
  readonly job: string;
  readonly cases: readonly CaseRead[];
}

/** The limits that 5 jobs or more give for one measure. */
export interface DerivedLimit {
  readonly limit: RunLimit;
  readonly maxDifference: RunLimit;
}

/** The name of a limit: its variable in the environment of the read. */
export type LimitName = "MEMORY_RSS_LIMIT" | "MEMORY_RSS_AA" | "MEMORY_HEAP_LIMIT" | "MEMORY_HEAP_AA";

/** The distance of one limit from the worst job, in bytes. `margin` is `limit` minus `worst`. */
export interface LimitMargin {
  readonly name: LimitName;
  readonly limit: number;
  readonly worst: number;
  readonly margin: number;
}

/**
 * The read of the gate over the jobs. `gate` is `undefined` and `margins` is empty when the read has no limits. `runs`
 * has each run of the jobs one time.
 */
export interface MemoryRead {
  readonly runs: readonly string[];
  readonly margins: readonly LimitMargin[];
  readonly reads: readonly JobRead[];
  readonly derived: Readonly<Record<Measure, DerivedLimit | undefined>>;
  readonly gate: Gate | undefined;
}

/** The arms of a job, in the order of the first round. */
export const ARMS: readonly MemoryArm[] = [
  { id: "api-a", case: "api" },
  { id: "api-b", case: "api" },
  { id: "context-a", case: "context" },
  { id: "context-b", case: "context" },
  { id: "node", case: "node" },
];

/** The fewest jobs of a gate read: fewer jobs give no spread. */
export const MIN_JOBS = 5;

/** The fewest runs that give a limit. The jobs of one run have a smaller spread than the jobs of many runs. */
export const MIN_RUNS = 5;

/** The distance between two modes of the heap, in bytes. A margin below it gives a warning. */
export const HEAP_MODE = 72;

/** The measures of a child. */
const MEASURES: readonly Measure[] = ["rss", "heap"];

/** The cases of the gate: each case is one measure of one arm over one `api` arm. */
export const CASES: readonly MemoryCase[] = [
  { case: "context rss", measure: "rss", arm: ["context-a", "api-a"], aa: ["context-b", "api-b"] },
  { case: "context heap", measure: "heap", arm: ["context-a", "api-a"], aa: ["context-b", "api-b"] },
  { case: "node rss", measure: "rss", arm: ["node", "api-a"], aa: ["node", "api-b"] },
];

/**
 * This function gives the budget rounds of each case of one job from the records of its children.
 *
 * @throws {RangeError} when a round does not have each arm once, or a measure is not a finite number.
 */
export function jobRounds(children: readonly MemoryChild[]): Map<GateCase, CaseRounds> {
  const byRound = new Map<number, Map<string, MemoryChild>>();
  for (const child of children) {
    for (const measure of MEASURES) {
      if (!Number.isFinite(child[measure])) throw new RangeError(`jobRounds: the ${measure} of the arm ${JSON.stringify(child.arm)} in round ${child.round} is not a finite number.`);
    }
    const arms = byRound.get(child.round) ?? new Map<string, MemoryChild>();
    if (arms.has(child.arm)) throw new RangeError(`jobRounds: the arm ${JSON.stringify(child.arm)} comes twice in round ${child.round}.`);
    byRound.set(child.round, arms.set(child.arm, child));
  }
  const out = new Map<GateCase, CaseRounds>(CASES.map((item) => [item.case, { rounds: [], aa: [] }]));
  for (const [round, arms] of byRound) {
    const armOf = (id: ArmId): MemoryChild => {
      const child = arms.get(id);
      if (child === undefined) throw new RangeError(`jobRounds: round ${round} has no child of the arm ${JSON.stringify(id)}.`);
      return child;
    };
    for (const arm of ARMS) armOf(arm.id);
    for (const item of CASES) {
      const value = ([top, base]: readonly [ArmId, ArmId]): number => Math.max(0, armOf(top)[item.measure] - armOf(base)[item.measure]);
      const rounds = caseRoundsOf(out, item.case);
      rounds.rounds.push({ case: item.case, round, value: value(item.arm) });
      rounds.aa.push({ case: item.case, round, value: value(item.aa) });
    }
  }
  return out;
}

/** This function gives the rounds of one case. Each case of `CASES` has its rounds, so a missing case is a bug. */
function caseRoundsOf(rounds: ReadonlyMap<GateCase, CaseRounds>, name: GateCase): CaseRounds {
  const found = rounds.get(name);
  if (found === undefined) throw new Error(`memory gate: the case ${JSON.stringify(name)} has no rounds.`);
  return found;
}

/**
 * This function gives the read of the gate over the jobs.
 *
 * - Without `limits`, the read only reports. With the jobs of 5 runs or more, it gives the limits that the jobs give:
 *   for each measure, the worst high end of the interval of the median plus the spread, and the same for the A/A
 *   difference.
 * - With `limits`, each case of each job gets a budget verdict. The case `node rss` uses the limit of `context rss`, and
 *   it must be beyond it. Fewer than 5 jobs give no read. The read also gives the margin of each limit.
 */
export function memoryRead(jobs: readonly MemoryJob[], limits: MemoryLimits | undefined): MemoryRead {
  const reads: JobRead[] = jobs.map(({ job, children }) => {
    const rounds = jobRounds(children);
    const cases = CASES.map((item): CaseRead => {
      const options = limits?.[item.measure] ?? { limit: Number.MAX_SAFE_INTEGER, maxDifference: Number.MAX_SAFE_INTEGER };
      const { rounds: values, aa } = caseRoundsOf(rounds, item.case);
      const first = budgetVerdict(values, aa, options).cases[0];
      if (first === undefined) throw new Error(`memory gate: the budget verdict of ${JSON.stringify(item.case)} has no case.`);
      return { ...first, case: item.case };
    });
    return { job, cases };
  });
  const enough = jobs.length >= MIN_JOBS;
  const runs = [...new Set(jobs.flatMap(({ run }) => (run === undefined ? [] : [run])))];
  const derivedOf = (measure: Measure): DerivedLimit | undefined => {
    if (runs.length < MIN_RUNS) return undefined;
    const of = contextReads(reads, measure);
    return {
      limit: runLimit(of.map((item) => item.high), { digits: 0 }),
      maxDifference: runLimit(of.map((item) => item.difference ?? Number.NaN), { digits: 0 }),
    };
  };
  const derived = { rss: derivedOf("rss"), heap: derivedOf("heap") };
  if (limits === undefined) return { runs, margins: [], reads, derived, gate: undefined };
  const outcomes: GateCaseOutcome[] = [];
  for (const read of reads) {
    for (const item of read.cases) {
      const name = `${item.case}, job ${read.job}`;
      if (item.case === "node rss") outcomes.push({ case: name, outcome: item.outcome === "beyond" ? "within" : "cannot decide" });
      else outcomes.push({ case: name, outcome: enough ? item.outcome : "cannot decide" });
    }
  }
  if (!enough) outcomes.push({ case: `${MIN_JOBS} jobs or more`, outcome: "cannot decide" });
  return { runs, margins: limitMargins(reads, limits), reads, derived, gate: gateOf(outcomes) };
}

/** This function gives the read of the context case of one measure in each job. */
function contextReads(reads: readonly JobRead[], measure: Measure): CaseRead[] {
  const name = `context ${measure}`;
  return reads.map((read) => {
    const found = read.cases.find((item) => item.case === name);
    if (found === undefined) throw new Error(`memory gate: the job ${read.job} has no case ${JSON.stringify(name)}.`);
    return found;
  });
}

/**
 * This function gives the margin of each of the four limits over the worst job: over the worst high end of the context
 * case for a limit, and over the worst A/A difference for an A/A limit. Without jobs, it gives no margin.
 */
function limitMargins(reads: readonly JobRead[], limits: MemoryLimits): LimitMargin[] {
  if (reads.length === 0) return [];
  const margin = (name: LimitName, limit: number, values: readonly number[]): LimitMargin => {
    const worst = Math.max(...values);
    return { name, limit, worst, margin: limit - worst };
  };
  return MEASURES.flatMap((measure) => {
    const of = contextReads(reads, measure);
    const upper = measure === "rss" ? "RSS" : "HEAP";
    return [
      margin(`MEMORY_${upper}_LIMIT`, limits[measure].limit, of.map((item) => item.high)),
      margin(`MEMORY_${upper}_AA`, limits[measure].maxDifference, of.map((item) => item.difference ?? Number.NaN)),
    ];
  });
}

/**
 * This function gives the cases of the gate record. Each context case has the median and the interval of its worst job, and
 * its limit in bytes. The case `node rss` has its value only: it must be beyond the limit, so a limit gives a false margin.
 * Fewer than 5 jobs, and jobs on more than one version of Node.js (`mixed`), give a case with no read.
 */
export function memoryRecordCases(read: Pick<MemoryRead, "reads">, limits: MemoryLimits, mixed: boolean): GateRecordCase[] {
  const enough = read.reads.length >= MIN_JOBS;
  const cases = CASES.flatMap((item): GateRecordCase[] => {
    const jobs = read.reads.flatMap((job) => job.cases.filter((found) => found.case === item.case));
    const [first, ...others] = jobs;
    if (first === undefined) return [];
    const worst = others.reduce((a, b) => (b.high > a.high ? b : a), first);
    const value = { value: worst.median, low: worst.low, high: worst.high, unit: "bytes" };
    if (item.case === "node rss") return [{ case: item.case, outcome: jobs.every((job) => job.outcome === "beyond") ? "within" : "cannot decide", ...value }];
    const outcome = !enough ? "cannot decide" : (["beyond", "cannot decide"].find((name) => jobs.some((job) => job.outcome === name)) ?? "within");
    return [{ case: item.case, outcome, ...value, limit: limits[item.measure].limit }];
  });
  if (!enough) cases.push({ case: `${MIN_JOBS} jobs or more`, outcome: "cannot decide" });
  if (mixed) cases.push({ case: "one version of Node.js", outcome: "no read" });
  return cases;
}

/** This function gives the words of a warning for each limit whose margin is less than one heap mode. */
export function marginWarnings(margins: readonly LimitMargin[]): string[] {
  return margins
    .filter(({ margin }) => margin < HEAP_MODE)
    .map(({ name, limit, worst, margin }) => `The margin of ${name} is ${margin} bytes, less than one heap mode (${HEAP_MODE} bytes): the limit is ${limit}, and the worst job read ${worst}. Set the limit again from ${MIN_RUNS} runs or more.`);
}

/**
 * This function reads the runs that the limits came from: run ids with spaces between them.
 *
 * @throws {RangeError} when the text has fewer than 5 different runs.
 */
export function limitRuns(text: string): string[] {
  const runs = [...new Set(text.split(/\s+/).filter(Boolean))];
  if (runs.length < MIN_RUNS) throw new RangeError(`MEMORY_LIMIT_RUNS has ${runs.length} of ${MIN_RUNS} runs or more: a limit of the memory gate never comes from one run.`);
  return runs;
}

/**
 * This function gives the name of the run of a measure from the variables of GitHub Actions, for example `123.1`. A new
 * attempt of a run measures again, so it has its own name. Outside GitHub Actions, it gives `undefined`.
 */
export function runName(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const id = env["GITHUB_RUN_ID"];
  return id === undefined || id === "" ? undefined : `${id}.${env["GITHUB_RUN_ATTEMPT"] ?? "1"}`;
}

/**
 * The packages that the children of the gate load: the entries `/node/context` and `/node`, and the child itself. The
 * test `test/node/entries.test.ts` holds this list equal to the module graph of the three files.
 */
export const ENGINES: readonly string[] = [
  "@mark1russell7/rigor-bench",
  "@mark1russell7/text",
  "@opentelemetry/api",
  "@opentelemetry/context-async-hooks",
  "@opentelemetry/core",
  "@opentelemetry/instrumentation",
  "@opentelemetry/resources",
  "@opentelemetry/sdk-logs",
  "@opentelemetry/sdk-metrics",
  "@opentelemetry/sdk-node",
  "@opentelemetry/sdk-trace",
  "@opentelemetry/semantic-conventions",
];

/**
 * This function gives the stamp of the engines: `name@version#hash` for each engine, with spaces between them. The hash
 * is the first 12 characters of the SHA-256 of the lock closure of the engine. Thus a new version of a package that an
 * engine pulls in also moves the stamp, and a change names its engine.
 */
export function engineStamp(engines: readonly EngineClosure[]): string {
  return engines.map(({ name, version, closure }) => `${name}@${version}#${createHash("sha256").update(JSON.stringify(closure)).digest("hex").slice(0, 12)}`).join(" ");
}

/**
 * This function gives each difference between the stamp of the limits and the stamp of the run, as words. An empty
 * list tells that the limits came from the same engines.
 */
export function stampChanges(limits: string, run: string): string[] {
  const parse = (stamp: string): Map<string, string> =>
    new Map(
      stamp
        .split(/\s+/)
        .filter(Boolean)
        .map((part) => {
          const at = part.indexOf("@", 1);
          return at === -1 ? [part, ""] : [part.slice(0, at), part.slice(at + 1)];
        }),
    );
  const [before, after] = [parse(limits), parse(run)];
  const changes: string[] = [];
  for (const [name, value] of after) {
    const old = before.get(name);
    if (old === undefined) changes.push(`${name} is new (${value})`);
    else if (old !== value) changes.push(`${name}: ${old} to ${value}`);
  }
  for (const [name, value] of before) if (!after.has(name)) changes.push(`${name} is gone (${value})`);
  return changes;
}

/** The version of Node.js of one job, from the field `node` of its record `env` */
export interface JobNode {
  readonly job: string;
  readonly node: string;
}

/**
 * This function gives the jobs of each version of Node.js, from the oldest version to the newest. The heap of a child
 * moves with the version of Node.js: on the runners of 2026-12-17, 26.15.0 read about 20 KB more than 26.13.1. Thus a
 * read over two versions compares two engines, and the limits came from one of them only.
 */
export function nodeVersions(jobs: readonly JobNode[]): Map<string, string[]> {
  const byVersion = new Map<string, string[]>();
  // The env record of rigor-bench gives `process.version`, for example `v26.13.1`. The stamp has no `v`.
  for (const { job, node } of jobs) {
    const version = node.replace(/^v/, "");
    byVersion.set(version, [...(byVersion.get(version) ?? []), job]);
  }
  const order = (a: string, b: string): number => a.localeCompare(b, "en", { numeric: true });
  return new Map([...byVersion].sort(([a], [b]) => order(a, b)).map(([node, ids]) => [node, [...new Set(ids)].sort(order)]));
}

/** This function gives the words of the versions of Node.js and their jobs, for example `26.13.1 (job 3); 26.15.0 (jobs 1, 2)`. */
export function nodeVersionsText(versions: ReadonlyMap<string, readonly string[]>): string {
  return [...versions].map(([node, jobs]) => `${node} (${jobs.length === 1 ? "job" : "jobs"} ${jobs.join(", ")})`).join("; ");
}
