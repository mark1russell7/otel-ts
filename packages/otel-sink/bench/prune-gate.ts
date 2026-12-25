/**
 * The read of the prune gate of the store. It gives the time of a prune of 100k spans and the cost of each part of the
 * delete of one span row. It also gives the longest stop of the event loop in a prune with a time budget.
 *
 * Each job of CI runs the arms of `freshRun` of rigor-bench (`bench/prune.ts`) in the order `arms`. Each arm of each
 * round is a fresh child (`bench/prune-child.ts`) on a fresh copy of a fixture file. The base arm `bare` has no delete
 * trigger and no index of the spans but the index on the time. Each other arm takes away one part of the delete of a
 * span row, changes the form of the ids (`text-ids`), or keeps all of them. Thus the difference of the times of two
 * arms in one round is the cost of one part.
 *
 * - The cost of a part is the median over the rounds of a job of (time of `store` - time of the arm) / rows. The
 *   times are of the deletes, without the free of the pages. The read gives it for each job and the median of the jobs.
 * - The stop gate is a limit of the product: no prune of the arm `budget` stops the event loop for more than
 *   `STOP_LIMIT_MS`. It decides the check from the first run.
 * - The gate of the log: no child of the arm `budget` leaves a write-ahead log larger than `WAL_LIMIT_BYTES`. Thus a
 *   prune that does not wait for the copies of the worker fails the check.
 * - The time gates (`store` against `bare`, and `budget` against `store`) only report until they have a margin. With
 *   5 jobs or more, the read gives the margin of each: `runLimit()` over the log ratio of each job. The workflow
 *   `measure-prune.yml` sets the two margins.
 */
import type { DatabaseSync } from "node:sqlite";
import { caseRatios, notSlowerVerdict, runLimit, type GateRecordCase, type JobRecords, type NotSlowerVerdict, type PairedTime, type RunLimit } from "@mark1russell7/rigor-bench";
import { median } from "@mark1russell7/rigor-statistics";
import type { SpanRow } from "../src/otlp.ts";
import type { PruneSteps } from "../src/store.ts";
import { seededSpans, statementPlan, type StatementPlan } from "./fixture.ts";

/** The case of the bench: a prune of the spans past their age, in a file that also holds spans in their age */
export const PRUNE_CASES = ["spans-100k"] as const;

/** The spans past their age in the fixture: each prune of a child deletes all of them */
export const AGED_SPANS = 100_000;

/** The spans in their age in the fixture: the prune keeps them */
export const KEPT_SPANS = 20_000;

/** The time of each prune of the bench: 2026-01-01 at 00:00 UTC. The spans of the fixture come before it. */
export const PRUNE_NOW_MS = Date.UTC(2026, 0, 1);

/** The seed of the fixture. Each job has the same fixture, so the jobs differ only in their computers. */
export const FIXTURE_SEED = "otel-sink prune gate";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * This function gives the spans of the fixture in chunks, in the order of their start, as a sink gets them. The first
 * `AGED_SPANS` spans start 10 to 4 days before `PRUNE_NOW_MS`: they are past the default age of 3 days. The last
 * `KEPT_SPANS` spans start in the last day. The rows come from `seededSpans` of `fixture.ts`.
 */
export function* fixtureSpans(seed: string = FIXTURE_SEED, chunk = 1000): Generator<SpanRow[]> {
  yield* seededSpans({
    seed,
    count: AGED_SPANS + KEPT_SPANS,
    chunk,
    timeMs: (index) => (index < AGED_SPANS ? PRUNE_NOW_MS - 10 * DAY_MS + (index / AGED_SPANS) * 6 * DAY_MS : PRUNE_NOW_MS - DAY_MS + ((index - AGED_SPANS) / KEPT_SPANS) * DAY_MS),
  });
}

/**
 * The statements of the delete of one span row: the delete of the prune and the statements of its triggers. The
 * parameters are the values of a row. `EXPLAIN QUERY PLAN` of each gives its reads.
 */
export const DELETE_STATEMENTS = {
  "the delete of the spans past their age": "DELETE FROM spans WHERE rowid IN (SELECT rowid FROM spans WHERE start_ns < ? ORDER BY start_ns LIMIT ?)",
  "the trigger of the size": "UPDATE sizes SET rows = rows - 1, bytes = bytes - ? WHERE signal = 'spans'",
  "the probe of the trigger of the links": "SELECT 1 FROM span_links WHERE trace_id = ? AND span_id = ?",
  "the delete of the trigger of the links": "DELETE FROM span_links WHERE trace_id = ? AND span_id = ? AND NOT EXISTS (SELECT 1 FROM spans WHERE trace_id = ? AND span_id = ?)",
  "the trigger of the resource": "UPDATE resources SET refs = refs - 1 WHERE id = ?",
  "the trigger of the scope": "UPDATE scopes SET refs = refs - 1 WHERE id = ?",
} as const;

/** This function gives the plan of each statement of the delete of a span row on a connection to a store. */
export function deletePlans(db: DatabaseSync): StatementPlan[] {
  return Object.entries(DELETE_STATEMENTS).map(([statement, sql]) => statementPlan(db, statement, sql));
}

/** The fewest jobs that give a margin: the limit of a gate comes from 5 or more runs. */
export const MIN_PRUNE_JOBS = 5;

/** The longest stop of the event loop by a prune of the arm `budget`, in milliseconds: the limit of the product */
export const STOP_LIMIT_MS = 100;

/**
 * The largest write-ahead log after the prunes of the arm `budget`, in bytes. With the hold, run 48930119126 gave 8.8 to
 * 14.3 MiB in 5 jobs: the worst plus the spread is 19.8 MiB. With no hold, the log grew to 126 to 145 MiB.
 */
export const WAL_LIMIT_BYTES = 20 * 2 ** 20;

/** The time budget of each prune of the arm `budget`: the default of the retention worker, `PRUNE_BUDGET_MS` */
export const BUDGET_MS = 50;

/** The most deletes of each prune of the arm `budget`: the default of the retention worker, `PRUNE_BATCHES` */
export const BUDGET_BATCHES = 20;

/** One arm of the bench: the triggers and the indexes that its fixture drops, its page cache and its prune */
export interface PruneArm {
  readonly triggers: readonly string[];
  readonly indexes: readonly string[];
  /** The form of the trace ids and the span ids in its fixture: `bytes` (as the store writes them) by default, or `text` */
  readonly ids?: "bytes" | "text";
  /** The page cache of the connection in KiB, or the default of SQLite (2 MiB) */
  readonly cacheKib?: number;
  /** The place of the checkpoints of the write-ahead log (the option `checkpoints` of `openStore`): `commit` by default */
  readonly checkpoints?: "commit" | "worker";
  /** The time between two rounds of the timer of the worker of checkpoints, in milliseconds: the default of the store by default */
  readonly checkpointEveryMs?: number;
  /**
   * The loop of an arm with a time budget:
   * - `step`: each prune is a `pruneStep` of the store, as the retention worker does. The prune runs in a pause of the
   *   worker of checkpoints, and a prune with work left holds until the worker copied the log.
   * - `hold`: each prune with work left holds until the worker copied the log, with no pause. Thus a round of the timer
   *   can copy the log and sync the file during a prune.
   * - no loop: each prune only prunes.
   */
  readonly loop?: "step" | "hold";
  /** `full` is one prune with no limit. `budget` is the loop of the retention worker: prunes with a time budget. */
  readonly mode: "full" | "budget";
  /** The part of the delete of a row that the arm takes away, against the arm `against` */
  readonly part?: string;
  /** The arm that has the part: the arm `store` by default */
  readonly against?: string;
  /** The value is true when the arm adds the part, and the arm `against` does not have it. The cost is then the gain of the store. */
  readonly adds?: boolean;
}

/** The triggers of a delete of a span: the size of the signal, the links, and the references of the resource and the scope */
const SPAN_DELETE_TRIGGERS = ["spans_delete", "spans_links", "spans_resource_delete", "spans_scope_delete"] as const;
/** The indexes of the spans other than the index on the time, which the delete reads */
const SPAN_INDEXES = ["spans_service_start", "spans_trace", "spans_errors"] as const;

/** The arms of the bench, by id. The first is the base arm. */
export const PRUNE_ARMS = {
  bare: { triggers: SPAN_DELETE_TRIGGERS, indexes: SPAN_INDEXES, mode: "full" },
  store: { triggers: [], indexes: [], mode: "full" },
  "no-size": { triggers: ["spans_delete"], indexes: [], mode: "full", part: "the trigger of the size" },
  "no-links": { triggers: ["spans_links"], indexes: [], mode: "full", part: "the trigger of the links" },
  // The part is mostly the delete of the links of 10 % of the spans, not the search for links of the other spans. Run
  // 51029900922 also had a column that marks the spans with links, so the trigger ran only for them. Its gain was 0.20 us
  // for a row, and 0.00 and 0.01 us in 2 of the 5 jobs. The A/A noise was 0.06 us, so the store has no such column.
  // The ids as texts of 32 and 16 characters, not as 16 and 8 bytes: the rows and the index spans_trace are larger. The
  // store wrote this form before the schema step to the bytes. In run 51029900922, the ids as text cost 3.11 us of the
  // 13.73 us of a row, and 2.26 to 7.24 us in the 5 jobs.
  "text-ids": { triggers: [], indexes: [], ids: "text", mode: "full", part: "the ids as text, not as bytes", adds: true },
  "no-refs": { triggers: ["spans_resource_delete", "spans_scope_delete"], indexes: [], mode: "full", part: "the triggers of the references" },
  // The trigger of the links finds the other copies of a span by the index spans_trace. Without the index, each span
  // with links scans the table. Thus this arm also drops the trigger of the links, and its pair is the arm `no-links`.
  "no-trace-index": { triggers: ["spans_links"], indexes: ["spans_trace"], mode: "full", part: "the index spans_trace", against: "no-links" },
  "no-service-index": { triggers: [], indexes: ["spans_service_start"], mode: "full", part: "the index spans_service_start" },
  "no-errors-index": { triggers: [], indexes: ["spans_errors"], mode: "full", part: "the index spans_errors" },
  "cache-64m": { triggers: [], indexes: [], cacheKib: 65_536, mode: "full", part: "the misses of the default page cache" },
  // The loop of the retention worker of the service: the checkpoints of the log run in a worker thread, each prune runs
  // in a pause of the worker, and each prune with work left holds until a round of the worker copied its log.
  budget: { triggers: [], indexes: [], checkpoints: "worker", loop: "step", mode: "budget" },
  // The same loop with no pause and a round of the timer each 100 ms, as the store did before the pause. A round of the
  // timer can copy the log and sync the file during a prune. Its stop only reports: it is the flip of the pause.
  "budget-no-pause": { triggers: [], indexes: [], checkpoints: "worker", checkpointEveryMs: 100, loop: "hold", mode: "budget" },
  // The same loop with the checkpoint at a commit, as the store did before the worker. Its stop only reports.
  "budget-commit": { triggers: [], indexes: [], checkpoints: "commit", mode: "budget" },
} as const satisfies Readonly<Record<string, PruneArm>>;

/** The id of an arm */
export type PruneArmId = keyof typeof PRUNE_ARMS;

/** The base arm of each pair */
export const BASE_ARM: PruneArmId = "bare";

/** The id of the A/A copy of the base arm, as `freshRun` names it */
export const AA_ARM = `${BASE_ARM}~aa`;

/** This function tells if a text is the id of an arm. */
export const isPruneArm = (id: string): id is PruneArmId => Object.hasOwn(PRUNE_ARMS, id);

/** This function gives the name of the fixture file of an arm. The arms that drop nothing share the fixture `store`. */
export const fixtureOf = (id: PruneArmId): string => {
  const arm: PruneArm = PRUNE_ARMS[id];
  return arm.triggers.length + arm.indexes.length === 0 && arm.ids !== "text" ? "store" : id;
};

/** The letters of a text id: one for each hex digit, and no letter is a hex digit */
const LETTERS = "ghijklmnopqrstuv";
const lettersOf = (hex: string): string => hex.replaceAll(/[0-9a-f]/g, (digit) => LETTERS.charAt(Number.parseInt(digit, 16)));

/**
 * This function gives a span with its ids as texts of the same length with no hex digit, for the fixture of the arm
 * `text-ids`. The store keeps an id that is not hex as text. Thus the insert writes the rows and the indexes as the
 * store did before the ids were bytes.
 */
export const textIds = (span: SpanRow): SpanRow => ({
  ...span,
  traceId: lettersOf(span.traceId),
  spanId: lettersOf(span.spanId),
  parentId: span.parentId === null ? null : lettersOf(span.parentId),
  links: span.links?.map((link) => ({ ...link, traceId: lettersOf(link.traceId), spanId: lettersOf(link.spanId) })),
});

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
  /** The time of the prunes, in milliseconds: the sum of the times of the prune calls */
  readonly ms: number;
  /** The span rows that the prunes deleted */
  readonly rows: number;
  /** The part of `ms` that the free of the empty pages took */
  readonly vacuumMs: number;
  /** The longest prune call */
  readonly longestMs: number;
  /** The count of the prune calls */
  readonly calls: number;
  /** The longest delay of the event loop during the prunes, from `monitorEventLoopDelay` */
  readonly loopMaxMs: number;
  /** The longest step of each kind over the prunes */
  readonly steps?: PruneSteps | undefined;
  /** The longest write that started the log before a prune. Only the loop `step` gives it. A thread of its own does it, so `loopMaxMs` holds it only when that thread fails. */
  readonly logStartMs?: number | undefined;
  /** The time of the first prune */
  readonly firstMs?: number | undefined;
  /** The size of the write-ahead log after the prunes, in bytes */
  readonly walBytes?: number | undefined;
}

/** This function tells if a parsed line is the record of a child. */
export function isChildRecord(line: unknown): line is ChildRecord {
  if (typeof line !== "object" || line === null) return false;
  const record = line as Readonly<Record<string, unknown>>;
  const numbers = ["round", "position", "ms", "rows", "vacuumMs", "longestMs", "calls", "loopMaxMs"];
  return record["record"] === "child" && typeof record["job"] === "string" && typeof record["arm"] === "string" && typeof record["case"] === "string" && numbers.every((key) => typeof record[key] === "number");
}

/** The cost of one part of the delete of one span row, in microseconds */
export interface PartCost {
  readonly part: string;
  /** The median of the jobs */
  readonly us: number;
  /** The median over the rounds of each job, in the order of the jobs */
  readonly jobs: readonly number[];
}

/** The ratio of one time claim in one job */
export interface ClaimRatio {
  readonly job: string;
  readonly claim: "store" | "budget";
  readonly ratio: number;
  /** The ratio of the A/A pair of the base arm in the same job */
  readonly aaRatio: number | undefined;
  readonly rounds: number;
}

/** The longest stop of the event loop in one arm with a time budget in one job */
export interface JobStop {
  readonly job: string;
  /** The arm. The stop gate reads only the arm `budget`. */
  readonly arm: string;
  /** The longest prune call */
  readonly longestMs: number;
  /** The longest delay of the event loop */
  readonly loopMaxMs: number;
  /** The most prune calls of one child */
  readonly calls: number;
  /** The longest step of each kind over the children, when the children give it */
  readonly steps: PruneSteps | undefined;
  /** The longest write that started the log before a prune, when the children give it */
  readonly logStartMs: number | undefined;
  /** The longest first prune of a child, when the children give it */
  readonly firstMs: number | undefined;
  /** The largest write-ahead log after the prunes of a child in bytes, when the children give it */
  readonly walBytes: number | undefined;
}

/** The read of the gate over the jobs */
export interface PruneRead {
  /** The cost of each part of the delete of a span row, also of the parts of the base arm and of the page free */
  readonly costs: readonly PartCost[];
  /** The A/A noise of a cost: the median over the rounds of |time of `bare` - time of its copy| / rows, in microseconds */
  readonly noise: PartCost;
  readonly ratios: readonly ClaimRatio[];
  readonly stops: readonly JobStop[];
  /** The outcome of the stop gate: `within`, `beyond`, or `no read` with no child of the arm `budget` */
  readonly stop: "within" | "beyond" | "no read";
  /** The outcome of the gate of the size of the log (`WAL_LIMIT_BYTES`): `no read` when a child of the arm `budget` gives no size */
  readonly wal: "within" | "beyond" | "no read";
  /** The margin of each time claim that the jobs give, on a log scale. It is `undefined` with fewer than 5 jobs. */
  readonly derived: { readonly store: RunLimit | undefined; readonly budget: RunLimit | undefined };
  /** The verdict of each time claim with a margin */
  readonly gates: { readonly store: NotSlowerVerdict | undefined; readonly budget: NotSlowerVerdict | undefined };
}

/** The margins of the time claims on a log scale. A claim with no margin only reports. */
export interface PruneMargins {
  readonly store?: number | undefined;
  readonly budget?: number | undefined;
}

/**
 * This function gives the cases of the gate, for the check line and for the gate record. The stop and the log have the
 * worst child of the arm `budget`. A time claim has the ratio of its worst job. A claim with no margin has no case.
 */
export function pruneCases(read: PruneRead, margins: PruneMargins = {}): GateRecordCase[] {
  const gated = read.stops.filter((stop) => stop.arm === "budget");
  const stops = gated.map((stop) => Math.max(stop.longestMs, stop.loopMaxMs));
  const wal = largest(gated.map((stop) => stop.walBytes));
  const cases: GateRecordCase[] = [
    { case: "longest stop", outcome: read.stop, ...(stops.length === 0 ? {} : { value: Math.max(...stops) }), limit: STOP_LIMIT_MS, unit: "ms" },
    { case: "log size", outcome: read.wal, ...(wal === undefined || gated.length === 0 ? {} : { value: wal }), limit: WAL_LIMIT_BYTES, unit: "bytes" },
  ];
  for (const claim of ["store", "budget"] as const) {
    const gate = read.gates[claim];
    const margin = margins[claim];
    if (gate === undefined || margin === undefined) continue;
    const ratios = read.ratios.filter((item) => item.claim === claim).map((item) => item.ratio);
    cases.push({ case: `${claim} time`, outcome: gate.outcome === "pass" ? "within" : gate.outcome === "block" ? "beyond" : "cannot decide", value: Math.max(...ratios), limit: Math.exp(margin), unit: "ratio" });
  }
  return cases;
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

/** The time of the deletes of a child: its time without the free of the pages */
const deleteMs = (child: ChildRecord): number => child.ms - child.vacuumMs;

/** This function gives a paired value of each round of a job that has the two arms, over all cases. */
const perRound = (job: JobRounds, a: string, b: string, value: (a: ChildRecord, b: ChildRecord) => number): number[] => {
  const values: number[] = [];
  for (const rounds of job.values())
    for (const arms of rounds.values()) {
      const first = arms.get(a);
      const second = arms.get(b);
      if (first !== undefined && second !== undefined) values.push(value(first, second));
    }
  return values;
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

/** This function gives the cost of a part over the jobs: the median of each job, then the median of the jobs. */
const partCost = (part: string, jobs: Map<string, JobRounds>, a: string, b: string, value: (a: ChildRecord, b: ChildRecord) => number): PartCost | undefined => {
  const each: number[] = [];
  for (const job of jobs.values()) {
    const values = perRound(job, a, b, value);
    if (values.length > 0) each.push(median(values));
  }
  return each.length === 0 ? undefined : { part, us: median(each), jobs: each };
};

/** This function gives the largest value of a field of the children, or `undefined` when a child does not give it. */
const largest = (values: readonly (number | undefined)[]): number | undefined => (values.some((value) => value === undefined) ? undefined : Math.max(...(values as number[])));

/** This function gives the stop of one arm with a time budget in one job. */
const jobStop = (job: string, arm: string, children: readonly ChildRecord[]): JobStop => {
  const kinds = ["statement", "commit", "sweep", "vacuum"] as const;
  const steps = children.every((child) => child.steps !== undefined)
    ? (Object.fromEntries(kinds.map((kind) => [kind, Math.max(...children.map((child) => child.steps?.[kind] ?? 0))])) as unknown as PruneSteps)
    : undefined;
  return {
    job,
    arm,
    longestMs: Math.max(...children.map((child) => child.longestMs)),
    loopMaxMs: Math.max(...children.map((child) => child.loopMaxMs)),
    calls: Math.max(...children.map((child) => child.calls)),
    steps,
    logStartMs: largest(children.map((child) => child.logStartMs)),
    firstMs: largest(children.map((child) => child.firstMs)),
    walBytes: largest(children.map((child) => child.walBytes)),
  };
};

/** This function gives the microseconds of one row of a time in milliseconds. */
const usPerRow = (ms: number, rows: number): number => (ms * 1000) / rows;

/**
 * This function gives the read of the gate over the children of all jobs.
 *
 * @param margins - the margins of the time claims on a log scale, for example `Math.log(1.2)`. A claim with no margin only reports.
 */
export function pruneRead(children: readonly ChildRecord[], margins: PruneMargins = {}): PruneRead {
  const jobs = roundsOf(children);
  const costs: PartCost[] = [];
  const add = (cost: PartCost | undefined): void => {
    if (cost !== undefined) costs.push(cost);
  };
  add(partCost("all the delete of a row (store)", jobs, "store", "store", (store) => usPerRow(deleteMs(store), store.rows)));
  add(partCost("the table, the index on the time and the transactions (bare)", jobs, BASE_ARM, BASE_ARM, (bare) => usPerRow(deleteMs(bare), bare.rows)));
  for (const [id, arm] of Object.entries(PRUNE_ARMS) as [PruneArmId, PruneArm][]) {
    if (arm.part === undefined) continue;
    const pair: readonly [string, string] = arm.adds === true ? [id, arm.against ?? "store"] : [arm.against ?? "store", id];
    add(partCost(arm.part, jobs, ...pair, (has, without) => usPerRow(deleteMs(has) - deleteMs(without), has.rows)));
  }
  add(partCost("the free of the pages (store)", jobs, "store", "store", (store) => usPerRow(store.vacuumMs, store.rows)));
  add(partCost("the time budget: budget - store", jobs, "store", "budget", (store, budget) => usPerRow(budget.ms - store.ms, store.rows)));
  const noise = partCost("A/A: |bare - its copy|", jobs, BASE_ARM, AA_ARM, (bare, copy) => usPerRow(Math.abs(deleteMs(bare) - deleteMs(copy)), bare.rows)) ?? { part: "A/A", us: Number.NaN, jobs: [] };

  const ratios: ClaimRatio[] = [];
  const records: { readonly store: JobRecords[]; readonly budget: JobRecords[] } = { store: [], budget: [] };
  const stops: JobStop[] = [];
  for (const [job, rounds] of jobs) {
    const aa = pairedTimes(rounds, BASE_ARM, AA_ARM);
    const aaRatio = aa.length === 0 ? undefined : caseRatios(aa)[0]?.ratio;
    for (const [claim, a, b] of [
      ["store", BASE_ARM, "store"],
      ["budget", "store", "budget"],
    ] as const) {
      const candidate = pairedTimes(rounds, a, b);
      if (candidate.length === 0) continue;
      for (const item of caseRatios(candidate)) ratios.push({ job, claim, ratio: item.ratio, aaRatio, rounds: item.rounds });
      records[claim].push({ job, candidate, aa });
    }
    for (const [arm, spec] of Object.entries(PRUNE_ARMS) as [PruneArmId, PruneArm][]) {
      if (spec.mode !== "budget") continue;
      const budgets = [...rounds.values()].flatMap((byRound) => [...byRound.values()].flatMap((arms) => [...arms.values()].filter((child) => child.arm === arm)));
      if (budgets.length > 0) stops.push(jobStop(job, arm, budgets));
    }
  }
  const gated = stops.filter((item) => item.arm === "budget");
  const worst = gated.length === 0 ? undefined : Math.max(...gated.map((item) => Math.max(item.longestMs, item.loopMaxMs)));
  const stop = worst === undefined ? "no read" : worst <= STOP_LIMIT_MS ? "within" : "beyond";
  const walWorst = gated.length === 0 ? undefined : largest(gated.map((item) => item.walBytes));
  const wal = walWorst === undefined ? "no read" : walWorst <= WAL_LIMIT_BYTES ? "within" : "beyond";

  const derive = (claim: "store" | "budget"): RunLimit | undefined => {
    const byJob = new Map<string, number>();
    for (const item of ratios) if (item.claim === claim) byJob.set(item.job, Math.max(byJob.get(item.job) ?? Number.NEGATIVE_INFINITY, Math.log(item.ratio)));
    return byJob.size >= MIN_PRUNE_JOBS ? runLimit([...byJob.values()], { digits: 4 }) : undefined;
  };
  const verdict = (claim: "store" | "budget"): NotSlowerVerdict | undefined => {
    const margin = margins[claim];
    return margin === undefined || records[claim].length === 0 ? undefined : notSlowerVerdict(records[claim], { margin });
  };
  return { costs, noise, ratios, stops, stop, wal, derived: { store: derive("store"), budget: derive("budget") }, gates: { store: verdict("store"), budget: verdict("budget") } };
}
