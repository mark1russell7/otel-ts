/**
 * The read of the query gate of the store. It times three queries: the search of the newest traces with no service
 * filter, the names of the metrics and the service graph (`GET /api/service-graph`). It times them in a large store and in a small store. The two stores have the
 * same rows in each window.
 *
 * Each job of CI runs the arms of `freshRun` of rigor-bench (`bench/queries.ts`) in the order `arms`. Each arm of each
 * round is a fresh child (`bench/queries-child.ts`). The child opens a fixture file and times one query with `timeArm`.
 * - The base arm `small` holds the newest `SMALL_MS` of the fixture: approximately 55k spans and 111k points.
 * - The arm `large` holds all of the fixture: 500k spans and 1M points over 3 days.
 * - The rows of each window (15 minutes, 1 hour and 6 hours) are the same in the two stores. Thus a query that reads
 *   only its window takes the same time in the two stores. A query that reads each row of a table takes approximately 9
 *   times more in the large store.
 *
 * The gate has three claims:
 * - The budget: the median time of the large arm in each case and each job is at most `BUDGET_MS`. It is the limit of
 *   the product, and it decides the check from the first run.
 * - The answer: the two stores give the same answer to each case. Thus the large arm does the same work.
 * - The growth: the large arm is not slower than the small arm by more than `GROWTH_MARGIN`. The margin comes from the
 *   records of many runs (`growthLimit`), not from the 5 jobs of one run.
 */
import { caseRatios, notSlowerVerdict, runLimit, type GateRecordCase, type JobRecords, type NotSlowerVerdict, type PairedTime, type RunLimit } from "@mark1russell7/rigor-bench";
import { median } from "@mark1russell7/rigor-statistics";
import type { DatabaseSync } from "node:sqlite";
import type { SqlPart } from "../src/logql.ts";
import type { PointRow, SpanRow } from "../src/otlp.ts";
import { names, namesQuery, traceSearch, traceWalk } from "../src/query.ts";
import { serviceGraph, serviceGraphQuery } from "../src/service-graph.ts";
import type { Rows } from "../src/store.ts";
import { seededPoints, seededSpans } from "./fixture.ts";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** The time of each query of the bench: 2026-01-01 at 00:00 UTC. The rows of the fixture come before it. */
export const QUERY_NOW_MS = Date.UTC(2026, 0, 1);

/** The seed of the fixture. Each job has the same fixture, so the jobs differ only in their computers. */
export const FIXTURE_SEED = "otel-sink query gate";

/** The time of the rows of the large store: 3 days, the default age of the spans */
export const FIXTURE_MS = 3 * DAY_MS;

/** The time of the rows of the small store: the newest 8 hours. It holds the widest window and 2 hours more. */
export const SMALL_MS = 8 * HOUR_MS;

/** The spans of the large store. A live sink with no service filter took 6.5 to 39.5 s at 598k spans. */
export const LARGE_SPANS = 500_000;

/** The metric points of the large store */
export const LARGE_POINTS = 1_000_000;

/** The most rows of each answer: `DEFAULT_LIMIT` of the routes of the sink */
export const QUERY_LIMIT = 50;

/** The longest median time of a query of the large arm, in milliseconds: the limit of the product for a page of the sink */
export const BUDGET_MS = 300;

/**
 * The margin of the growth claim, as a ratio of the large arm to the small arm.
 *
 * The trace search takes approximately 1.5 % more time in the large store. The ratio of one job is 0.995 to 1.049. The
 * first margin was 1.0274, from the 5 jobs of one run. It was inside this spread: 25 of 46 runs had no read, with no
 * growth of the queries.
 *
 * This margin is `growthLimit` over the 224 jobs of 47 runs, from 2026-12-12 to 2026-12-19. The worst log ratio of a job
 * (0.0476) plus the range (0.0387) gives a log limit of 0.0864, rounded up. With it, each of the 46 runs with 2 jobs or
 * more passes. Each of these runs also blocks when one case takes 1.15 times more. The old statements, which read each
 * row of a table, took 1.45 to 11.5 times more.
 *
 * To set it again, use `node bench/queries.ts margin <folder>`.
 */
export const GROWTH_MARGIN = 1.0903;

/**
 * The fewest runs that give a margin. The jobs of one run do not show the spread between days and computers. The margin
 * of the first 5 runs of `GROWTH_MARGIN` gave no read for 17 of the 41 later runs, and the margin of the first 25 runs
 * for 1 of 22. The margin of the first 30 runs gave a read for each later run.
 */
export const MIN_MARGIN_RUNS = 30;

/** The windows of the cases, by name */
export const WINDOWS = { "15m": 15 * MINUTE_MS, "1h": HOUR_MS, "6h": 6 * HOUR_MS } as const;

/**
 * The cases of the bench: the newest traces with no service filter, the names of the metrics and the service graph, in
 * each window. A new case comes last, so the order of the arms of the older cases stays the same.
 */
export const QUERY_CASES = [
  "traces-15m",
  "traces-1h",
  "traces-6h",
  "metric-names-15m",
  "metric-names-1h",
  "metric-names-6h",
  "service-graph-15m",
  "service-graph-1h",
  "service-graph-6h",
] as const;

/** The id of a case */
export type QueryCase = (typeof QUERY_CASES)[number];

/** This function tells if a text is the id of a case. */
export const isQueryCase = (id: string): id is QueryCase => (QUERY_CASES as readonly string[]).includes(id);

/** The base arm of the pair: the small store */
export const BASE_ARM = "small";

/** The candidate arm: the large store */
export const LARGE_ARM = "large";

/** The id of the A/A copy of the base arm, as `freshRun` names it */
export const AA_ARM = `${BASE_ARM}~aa`;

/** The query of a case: the call that the child times, and the statement that reads the rows of the window */
export interface CaseQuery {
  readonly run: (db: DatabaseSync) => readonly unknown[];
  readonly part: SqlPart;
}

/** This function gives the query of a case. */
export function caseQuery(id: QueryCase): CaseQuery {
  const kind = id.slice(0, id.lastIndexOf("-"));
  const window = id.slice(id.lastIndexOf("-") + 1);
  const sinceMs = QUERY_NOW_MS - WINDOWS[window as keyof typeof WINDOWS];
  if (kind === "service-graph") {
    // The route of the service graph: the window ends at the time of the query, and `limit` is the most edges.
    const graph = { sinceMs, limit: QUERY_LIMIT };
    return {
      run: (db) => {
        const answer = serviceGraph(db, graph, QUERY_NOW_MS);
        return [...answer.nodes, ...answer.edges];
      },
      part: serviceGraphQuery(graph),
    };
  }
  if (kind === "traces") {
    const traces = { sinceMs, limit: QUERY_LIMIT };
    return { run: (db) => traceSearch(db, traces), part: traceWalk(traces) };
  }
  const metrics = { sinceMs, limit: QUERY_LIMIT, signal: "metrics" };
  return { run: (db) => names(db, metrics), part: namesQuery(metrics) };
}

/** The scale of the fixture: 1 in CI. A smaller scale gives a fast run of the code, and its times tell nothing. */
const countOf = (count: number, scale: number): number => Math.max(1, Math.round(count * scale));

/**
 * This function gives the rows of the large store in chunks, in the order of their time. A sink gets them in this
 * order: first the spans, then the points. The rows spread evenly over the `FIXTURE_MS` before `QUERY_NOW_MS`.
 */
export function* fixtureRows(scale = 1, seed: string = FIXTURE_SEED): Generator<Rows> {
  const spans = countOf(LARGE_SPANS, scale);
  const points = countOf(LARGE_POINTS, scale);
  const evenly =
    (count: number) =>
    (index: number): number =>
      QUERY_NOW_MS - FIXTURE_MS + (index / count) * FIXTURE_MS;
  for (const chunk of seededSpans({ seed: `${seed} spans`, count: spans, timeMs: evenly(spans) })) yield { spans: chunk };
  for (const chunk of seededPoints({ seed: `${seed} points`, count: points, timeMs: evenly(points) })) yield { points: chunk };
}

/** The first time of the small store, in nanoseconds */
export const SMALL_SINCE_NS = BigInt(QUERY_NOW_MS - SMALL_MS) * 1_000_000n;

/** This function gives the rows of a chunk that the small store holds: the rows of the newest `SMALL_MS`. */
export function smallRows(rows: Rows): Rows {
  const spans = (rows.spans ?? []).filter((span: SpanRow) => span.startNs >= SMALL_SINCE_NS);
  const points = (rows.points ?? []).filter((point: PointRow) => point.timeNs >= SMALL_SINCE_NS);
  return { ...(spans.length > 0 ? { spans } : {}), ...(points.length > 0 ? { points } : {}) };
}

/** The record of one child in `records.jsonl` */
export interface ChildRecord {
  readonly record: "child";
  readonly job: string;
  /** The id of the arm. The A/A copy of the base arm is `AA_ARM`. */
  readonly arm: string;
  readonly case: string;
  readonly round: number;
  /** The place of the child in the order of its round, from 0 */
  readonly position: number;
  /** The median time of one query, in milliseconds */
  readonly ms: number;
  /** The rows of the answer */
  readonly rows: number;
  /** The SHA-256 of the canonical JSON of the answer */
  readonly answer: string;
}

/** This function tells if a parsed line is the record of a child. */
export function isChildRecord(line: unknown): line is ChildRecord {
  if (typeof line !== "object" || line === null) return false;
  const record = line as Readonly<Record<string, unknown>>;
  const numbers = ["round", "position", "ms", "rows"];
  const texts = ["job", "arm", "case", "answer"];
  return record["record"] === "child" && texts.every((key) => typeof record[key] === "string") && numbers.every((key) => typeof record[key] === "number");
}

/** A case that an arm skipped in one job, as `freshRun` gives it */
export interface SkipRecord {
  readonly job: string;
  readonly arm: string;
  readonly case: string;
  readonly reason: string;
  /** `time` for a child over the limit of its time, or the other kinds of `freshRun` */
  readonly kind: string;
}

/** The time of the large arm in one case and one job, against the budget */
export interface CaseBudget {
  readonly job: string;
  readonly case: string;
  /** The median over the rounds, or `undefined` when the job has no time of the large arm for the case */
  readonly ms: number | undefined;
  readonly outcome: "within" | "beyond" | "no read";
  /** The reason of a skip of the case, when the job skipped it */
  readonly skipped?: string | undefined;
}

/** The answers of one case over the arms, the rounds and the jobs */
export interface CaseAnswer {
  readonly case: string;
  /** The count of different answers. One answer tells that the two stores give the same answer. */
  readonly answers: number;
  /** The rows of the answers, from the least to the most */
  readonly rows: readonly number[];
}

/** The ratio of the large arm to the small arm in one case and one job */
export interface JobRatio {
  readonly job: string;
  readonly case: string;
  readonly ratio: number;
  /** The ratio of the A/A pair of the base arm in the same case and job */
  readonly aaRatio: number | undefined;
  readonly rounds: number;
}

/** The read of the gate over the jobs */
export interface QueriesRead {
  readonly ratios: readonly JobRatio[];
  readonly budgets: readonly CaseBudget[];
  /** `beyond` when a case of a job is over the budget, `no read` when a case of a job has no time */
  readonly budget: "within" | "beyond" | "no read";
  readonly answers: readonly CaseAnswer[];
  /** `beyond` when a case has two answers, `no read` when a case has no answer */
  readonly answer: "within" | "beyond" | "no read";
  /** The verdict of the growth claim. It is `undefined` when no job has a pair of the two arms. */
  readonly gate: NotSlowerVerdict | undefined;
}

/**
 * This function gives the cases of the gate with a time, for the check line and for the gate record. The budget has the
 * slowest median of the large store. The growth has the ratio of its worst job.
 */
export function queriesCases(read: Pick<QueriesRead, "budget" | "budgets" | "answer" | "ratios" | "gate">, growthMargin: number = GROWTH_MARGIN): GateRecordCase[] {
  const times = read.budgets.flatMap((item) => (item.ms === undefined ? [] : [item.ms]));
  const ratios = read.ratios.map((item) => item.ratio);
  const growth = read.gate?.outcome;
  return [
    { case: "budget", outcome: read.budget, ...(times.length === 0 ? {} : { value: Math.max(...times) }), limit: BUDGET_MS, unit: "ms" },
    { case: "same answer", outcome: read.answer },
    { case: "growth", outcome: growth === "pass" ? "within" : growth === "block" ? "beyond" : "cannot decide", ...(ratios.length === 0 ? {} : { value: Math.max(...ratios) }), limit: growthMargin, unit: "ratio" },
  ];
}

/** The children of one job, by case, round and arm */
type JobRounds = Map<string, Map<number, Map<string, ChildRecord>>>;

const roundsOf = (children: readonly ChildRecord[]): Map<string, JobRounds> => {
  const jobs = new Map<string, JobRounds>();
  for (const child of children) {
    const job = jobs.get(child.job) ?? new Map<string, Map<number, Map<string, ChildRecord>>>();
    const rounds = job.get(child.case) ?? new Map<number, Map<string, ChildRecord>>();
    const arms = rounds.get(child.round) ?? new Map<string, ChildRecord>();
    if (arms.has(child.arm)) throw new RangeError(`job ${child.job} has two children of the arm ${child.arm} in the round ${child.round} of ${child.case}`);
    arms.set(child.arm, child);
    rounds.set(child.round, arms);
    job.set(child.case, rounds);
    jobs.set(child.job, job);
  }
  return jobs;
};

/** This function gives the paired times of two arms as records of rigor-bench: `a` is the first arm, `b` the second. */
const pairedTimes = (job: JobRounds, a: string, b: string): PairedTime[] => {
  const records: PairedTime[] = [];
  for (const [name, rounds] of job)
    for (const [round, arms] of rounds) {
      const first = arms.get(a);
      const second = arms.get(b);
      if (first !== undefined && second !== undefined) records.push({ case: name, round, first: first.position < second.position ? "a" : "b", a: first.ms, b: second.ms });
    }
  return records;
};

/** This function gives the outcome of a list of outcomes: a block first, then a no read. */
const worstOf = (outcomes: readonly ("within" | "beyond" | "no read")[]): "within" | "beyond" | "no read" =>
  outcomes.length === 0 ? "no read" : outcomes.includes("beyond") ? "beyond" : outcomes.includes("no read") ? "no read" : "within";

/**
 * This function gives the read of the gate over the children and the skips of all jobs.
 *
 * @param growthMargin - the margin of the growth claim, as a ratio of 1 or more
 */
export function queriesRead(children: readonly ChildRecord[], skips: readonly SkipRecord[] = [], growthMargin: number = GROWTH_MARGIN): QueriesRead {
  const jobs = roundsOf(children);
  const jobIds = [...new Set([...children.map((child) => child.job), ...skips.map((skip) => skip.job)])];

  const budgets: CaseBudget[] = [];
  for (const job of jobIds)
    for (const name of QUERY_CASES) {
      const times = [...(jobs.get(job)?.get(name)?.values() ?? [])].flatMap((arms) => {
        const large = arms.get(LARGE_ARM);
        return large === undefined ? [] : [large.ms];
      });
      const skip = skips.find((item) => item.job === job && item.case === name);
      if (times.length > 0 && skip === undefined) {
        const ms = median(times);
        budgets.push({ job, case: name, ms, outcome: ms <= BUDGET_MS ? "within" : "beyond" });
      } else if (skip !== undefined) {
        // A child over the limit of its time took far more than the budget. Another skip is no read.
        budgets.push({ job, case: name, ms: times.length > 0 ? median(times) : undefined, outcome: skip.kind === "time" ? "beyond" : "no read", skipped: skip.reason });
      } else budgets.push({ job, case: name, ms: undefined, outcome: "no read" });
    }

  const answers: CaseAnswer[] = QUERY_CASES.map((name) => {
    const ofCase = children.filter((child) => child.case === name);
    return { case: name, answers: new Set(ofCase.map((child) => child.answer)).size, rows: [...new Set(ofCase.map((child) => child.rows))].sort((a, b) => a - b) };
  });
  const answer = worstOf(answers.map((item) => (item.answers === 0 ? "no read" : item.answers === 1 ? "within" : "beyond")));

  const ratios: JobRatio[] = [];
  const records: JobRecords[] = [];
  for (const [job, rounds] of jobs) {
    const aa = pairedTimes(rounds, BASE_ARM, AA_ARM);
    const aaRatios = new Map(aa.length === 0 ? [] : caseRatios(aa).map((item) => [item.case, item.ratio] as const));
    const candidate = pairedTimes(rounds, BASE_ARM, LARGE_ARM);
    if (candidate.length === 0) continue;
    for (const item of caseRatios(candidate)) ratios.push({ job, case: item.case, ratio: item.ratio, aaRatio: aaRatios.get(item.case), rounds: item.rounds });
    records.push({ job, candidate, aa, skipped: skips.filter((skip) => skip.job === job) });
  }
  const gate = records.length === 0 ? undefined : notSlowerVerdict(records, { margin: Math.log(growthMargin) });
  return { ratios, budgets, budget: worstOf(budgets.map((item) => item.outcome)), answers, answer, gate };
}

/**
 * This function gives the margin of the growth claim on a log scale, from the children of many runs. It takes the worst
 * log ratio of each job of each run. The margin is the worst of these values plus their range. It refuses fewer runs than
 * `MIN_MARGIN_RUNS`.
 */
export function growthLimit(runs: readonly (readonly ChildRecord[])[]): RunLimit {
  if (runs.length < MIN_MARGIN_RUNS) throw new RangeError(`growthLimit: a margin needs ${MIN_MARGIN_RUNS} runs or more, not ${runs.length}.`);
  const worst = runs.flatMap((children) => {
    const byJob = new Map<string, number>();
    for (const { job, ratio } of queriesRead(children).ratios) byJob.set(job, Math.max(byJob.get(job) ?? Number.NEGATIVE_INFINITY, Math.log(ratio)));
    return [...byJob.values()];
  });
  return runLimit(worst, { digits: 4 });
}
