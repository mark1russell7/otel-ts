/**
 * The read of the text search of logs (`GET /api/logs?text=`) at three rungs of rows in the window: 10^4, 10^5 and 10^6.
 * The search has no index: it reads each body of the window. This bench tells when the logs need an index.
 *
 * Each job of the query gate (`bench/queries.ts`) builds one store for each rung. The rows of a rung spread over the
 * `TEXT_WINDOW_MS` (one week) before `QUERY_NOW_MS`. Then `freshRun` of rigor-bench starts a fresh child
 * (`bench/queries-text-child.ts`) for each rung and case in each round. A child gives the time of each search.
 *
 * The time of a rung is the p95 over the searches of all jobs, in the slowest case. The trigger is `TEXT_BUDGET_MS`: the
 * logs get an index when the rung of the rows of one week is over it (`weekRead`). `GET /api/stats` of a sink gives the
 * rows of its logs. The rungs do not decide the check of a pull request. A rung with no time does: it gives no read.
 */
import { quantile } from "@mark1russell7/rigor-statistics";
import type { DatabaseSync } from "node:sqlite";
import { DEFAULT_RETENTION, HARD_LIMIT_BYTES, type RetentionRules } from "../src/retention.ts";
import { logs, type LogView } from "../src/query.ts";
import type { Rows } from "../src/store.ts";
import { COMMON_TEXT, RARE_TEXT, seededLogs } from "./fixture.ts";
import { QUERY_LIMIT, QUERY_NOW_MS } from "./queries-gate.ts";

/** The window of each search: one week */
export const TEXT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** The rungs, by the id of their arm: the log records in the window */
export const TEXT_RUNGS = { "logs-1e4": 10_000, "logs-1e5": 100_000, "logs-1e6": 1_000_000 } as const;

/** The id of a rung */
export type TextRung = keyof typeof TEXT_RUNGS;

/** The ids of the rungs, from the fewest rows to the most */
export const TEXT_RUNG_IDS = Object.keys(TEXT_RUNGS) as readonly TextRung[];

/**
 * The searches, by the id of their case. The common text is in 1 body of 10, so the search stops after some rows. The
 * rare text is in 1 body of 10,000, so the search reads each body of the window at the first two rungs.
 */
export const TEXT_CASES = { "text-common": COMMON_TEXT, "text-rare": RARE_TEXT, "text-absent": "no body has this text" } as const;

/** The id of a search */
export type TextCase = keyof typeof TEXT_CASES;

/** The ids of the searches */
export const TEXT_CASE_IDS = Object.keys(TEXT_CASES) as readonly TextCase[];

/** This function tells if a text is the id of a search. */
export const isTextCase = (id: string): id is TextCase => Object.hasOwn(TEXT_CASES, id);

/** The longest p95 of a search with no index, in milliseconds. The rung of one week over it is the trigger of the index. */
export const TEXT_BUDGET_MS = 200;

/**
 * The rules of the store of a rung. The default rules keep 256 MiB of logs, and the store of 10^6 records is larger. An
 * insert deletes the oldest rows past the size, so the logs get the space that the other signals do not use.
 */
export const TEXT_RULES: RetentionRules = {
  ...DEFAULT_RETENTION,
  spans: { ...DEFAULT_RETENTION.spans, maxBytes: 1024 * 1024 },
  points: { ...DEFAULT_RETENTION.points, maxBytes: 1024 * 1024 },
  logs: { maxAgeMs: 2 * TEXT_WINDOW_MS, maxBytes: HARD_LIMIT_BYTES - 8 * 1024 * 1024 },
};

/** This function gives the rows of the store of a rung in chunks, in the order of their time. */
export function* textRows(rung: TextRung, scale = 1): Generator<Rows> {
  const count = Math.max(1, Math.round(TEXT_RUNGS[rung] * scale));
  for (const chunk of seededLogs({ seed: `otel-sink text search ${rung}`, count, timeMs: (index) => QUERY_NOW_MS - TEXT_WINDOW_MS + (index / count) * TEXT_WINDOW_MS })) yield { logs: chunk };
}

/** This function does the search of a case, as the route `GET /api/logs?text=` does it. */
export const textSearch = (db: DatabaseSync, id: TextCase): LogView[] => logs(db, { sinceMs: QUERY_NOW_MS - TEXT_WINDOW_MS, limit: QUERY_LIMIT, text: TEXT_CASES[id] });

/** The record of one child of a rung in `records.jsonl` */
export interface TextRecord {
  readonly record: "text";
  readonly job: string;
  /** The id of the rung */
  readonly arm: string;
  /** The id of the search */
  readonly case: string;
  readonly round: number;
  /** The rows of the answer */
  readonly rows: number;
  /** The time of each search, in milliseconds */
  readonly samples: readonly number[];
}

/** This function tells if a parsed line is the record of a child of a rung. */
export function isTextRecord(line: unknown): line is TextRecord {
  if (typeof line !== "object" || line === null) return false;
  const record = line as Readonly<Record<string, unknown>>;
  const samples = record["samples"];
  return (
    record["record"] === "text" &&
    ["job", "arm", "case"].every((key) => typeof record[key] === "string") &&
    ["round", "rows"].every((key) => typeof record[key] === "number") &&
    Array.isArray(samples) &&
    samples.length > 0 &&
    samples.every((sample) => typeof sample === "number" && Number.isFinite(sample))
  );
}

/** The time of one rung over all jobs */
export interface RungRead {
  readonly rung: TextRung;
  /** The log records in the window */
  readonly rows: number;
  /** The p95 of each search, in milliseconds. A search with no time is `undefined`. */
  readonly cases: { readonly [id in TextCase]: number | undefined };
  /** The p95 of the slowest search, or `undefined` when a search has no time */
  readonly p95Ms: number | undefined;
  /** The count of the searches with a time */
  readonly samples: number;
  readonly outcome: "within" | "beyond" | "no read";
}

/** This function gives the read of each rung over the records of all jobs, from the fewest rows to the most. */
export const textRead = (records: readonly TextRecord[]): RungRead[] =>
  TEXT_RUNG_IDS.map((rung) => {
    const samplesOf = (id: TextCase): number[] => records.filter((record) => record.arm === rung && record.case === id).flatMap((record) => record.samples);
    const p95 = (id: TextCase): number | undefined => {
      const samples = samplesOf(id);
      return samples.length === 0 ? undefined : quantile(samples, 0.95);
    };
    const cases = { "text-common": p95("text-common"), "text-rare": p95("text-rare"), "text-absent": p95("text-absent") };
    const times = Object.values(cases);
    const p95Ms = times.some((time) => time === undefined) ? undefined : Math.max(...times.map((time) => time ?? 0));
    const samples = TEXT_CASE_IDS.reduce((sum, id) => sum + samplesOf(id).length, 0);
    return { rung, rows: TEXT_RUNGS[rung], cases, p95Ms, samples, outcome: p95Ms === undefined ? "no read" : p95Ms <= TEXT_BUDGET_MS ? "within" : "beyond" };
  });

/** The read of the trigger for a sink */
export interface WeekRead {
  /** The rung of the rows of one week: the first rung with these rows or more. More rows than each rung have no rung. */
  readonly rung: TextRung | undefined;
  readonly outcome: "index" | "no index" | "no read";
}

/**
 * This function tells if the logs of a sink need an index. It takes the first rung with the rows of the week or more, so a
 * count between two rungs takes the slower one. A count over the last rung takes the last rung when that rung is over the
 * budget. If not, there is no read.
 *
 * @param weekRows - the log records of one week, from `GET /api/stats` of the sink
 */
export function weekRead(weekRows: number, rungs: readonly RungRead[]): WeekRead {
  if (!Number.isFinite(weekRows) || weekRows < 0) throw new RangeError(`the rows of a week must be a number from 0: ${weekRows}`);
  const read = rungs.find((item) => item.rows >= weekRows);
  if (read === undefined) return { rung: undefined, outcome: rungs.at(-1)?.outcome === "beyond" ? "index" : "no read" };
  return { rung: read.rung, outcome: read.outcome === "beyond" ? "index" : read.outcome === "within" ? "no index" : "no read" };
}
