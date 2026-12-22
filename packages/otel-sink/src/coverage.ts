/**
 * The coverage of the context keys: for each service and each signal, the share of the records that carry each key.
 * The context keys are the keys of `@mark1russell7/otel-ts/context`. A gate on a live store reads this measure.
 */
import type { DatabaseSync } from "node:sqlite";
import { COMMON_CONTEXT_KEYS } from "@mark1russell7/otel-ts/context";
import { readTransaction } from "@mark1russell7/sqlite";
import { windowProblems, type Window } from "./query.ts";
import { ALL_LOGS, jsonPathOf, serviceFilter, serviceParam, sinceNs } from "./tables.ts";

/** The signals of a coverage query, in the order of the answer */
export const COVERAGE_SIGNALS = ["spans", "logs", "metrics"] as const;
/** A signal of a coverage query */
export type CoverageSignal = (typeof COVERAGE_SIGNALS)[number];

/**
 * The key of the trace id of a record. It is a field of the record, not an attribute. Each span has a trace id. A log
 * record has one when its sender made it in a span. A metric point has no trace id of its own: the measure does not
 * count the trace ids of its exemplars.
 */
export const TRACE_ID_KEY = "trace_id";

/** The default keys of a coverage query: the common context keys of otel-ts, and the trace id */
export const DEFAULT_COVERAGE_KEYS: readonly string[] = [...COMMON_CONTEXT_KEYS.rules.keys(), TRACE_ID_KEY];

/** The most keys of one coverage query */
export const MAX_COVERAGE_KEYS = 20;
/** The most characters of one key of a coverage query */
export const MAX_COVERAGE_KEY_LENGTH = 200;

/** The window and the keys of a coverage query. `limit` is the most services of each signal. */
export interface CoverageWindow extends Window {
  /** The keys of the measure: attribute keys, and `trace_id` for the trace id of a record. The default is `DEFAULT_COVERAGE_KEYS`. */
  readonly keys?: readonly string[] | undefined;
}

/** The coverage of one key in the records of one service and one signal */
export interface KeyCoverage {
  /** The count of the records that carry the key */
  readonly count: number;
  /** The count divided by the count of the records, from 0 to 1 */
  readonly share: number;
}

/** The coverage of the keys in the records of one service and one signal */
export interface CoverageView {
  readonly service: string;
  readonly signal: CoverageSignal;
  /** The count of the records of the service and the signal in the window. It is 1 or more. */
  readonly records: number;
  /** The coverage of each key, in the order of the keys of the query. A row of the metrics has no entry for `trace_id`. */
  readonly keys: { readonly [key: string]: KeyCoverage };
}

/** A key goes into a JSON path between two double quotes. Thus it has no double quote, backslash or control character. */
const KEY = /^[^"\\\u0000-\u001f]+$/;

/** This function gives the problems of a coverage query. The receiver answers a query with problems with 400. */
export const coverageWindowProblems = (window: CoverageWindow): string[] => {
  const problems = windowProblems(window);
  const keys = window.keys;
  if (keys === undefined) return problems;
  if (keys.length < 1 || keys.length > MAX_COVERAGE_KEYS) problems.push(`keys must have from 1 to ${MAX_COVERAGE_KEYS} keys`);
  if (keys.some((key) => key.length > MAX_COVERAGE_KEY_LENGTH || !KEY.test(key)))
    problems.push(`each key of keys must have from 1 to ${MAX_COVERAGE_KEY_LENGTH} characters, with no double quote, backslash or control character`);
  return problems;
};

/** The table, the time column and the trace id of each signal. The points have no trace id. */
const SOURCES: Readonly<Record<CoverageSignal, { readonly from: string; readonly time: string; readonly traceId: boolean }>> = {
  spans: { from: "spans", time: "start_ns", traceId: true },
  logs: { from: ALL_LOGS, time: "time_ns", traceId: true },
  metrics: { from: "points", time: "time_ns", traceId: false },
};

/**
 * This function gives the rows of one signal, with one query. The inner part reads the rows of the window and gives
 * the service and one flag (1 or 0) for each key. SQLite keeps only these small rows, then it counts them for each
 * service. Thus the text of the attributes does not go into the sort of the groups.
 */
const coverageOf = (db: DatabaseSync, signal: CoverageSignal, keys: readonly string[], window: Window): CoverageView[] => {
  const source = SOURCES[signal];
  const measured = keys.filter((key) => key !== TRACE_ID_KEY || source.traceId);
  const flags = measured.map((key, index) => `${key === TRACE_ID_KEY ? "trace_id" : "json_extract(attributes, ?)"} IS NOT NULL AS k${index}`);
  const sums = measured.map((_key, index) => `SUM(k${index}) AS k${index}`);
  const paths = measured.filter((key) => key !== TRACE_ID_KEY).map(jsonPathOf);
  return db
    .prepare(
      `WITH carried AS MATERIALIZED (
         SELECT ${["service", ...flags].join(", ")} FROM ${source.from} WHERE ${source.time} >= ?${serviceFilter(window, source.time)})
       SELECT ${["service", "COUNT(*) AS records", ...sums].join(", ")} FROM carried GROUP BY service ORDER BY service LIMIT ?`,
    )
    .all(...paths, sinceNs(window), ...serviceParam(window), window.limit)
    .map((row) => {
      const records = Number(row["records"]);
      const counts = measured.map((key, index): [string, KeyCoverage] => {
        const count = Number(row[`k${index}`]);
        return [key, { count, share: count / records }];
      });
      return { service: String(row["service"]), signal, records, keys: Object.fromEntries(counts) };
    });
};

/**
 * This function gives the coverage of the keys in the window: one row for each service and each signal with records.
 * The rows are in the order of the services, then of the signals: spans, logs and metrics. The logs include the
 * events of the event rules. `limit` is the most services of each signal, in the order of their names.
 *
 * A record carries a key when its own attributes have the key with a value that is not null. The attributes of the
 * resource do not count. The starts of otel-ts copy the context keys to each span and each log record, not to the
 * resource (docs/CONTEXT-DESIGN.md, section 4). A context key of high cardinality must not be an attribute of a
 * metric point. Thus its correct share on the metrics is 0.
 *
 * The key `trace_id` is the trace id of the record, not an attribute. The metrics have no entry for it, because a
 * metric point has no trace id of its own.
 *
 * SQLite counts the records, with one query for each signal on one snapshot. Each query reads the rows of the window
 * through an index on the time. The events have no such index, thus the query of the logs reads each event.
 */
export const coverage = (db: DatabaseSync, window: CoverageWindow): CoverageView[] => {
  const keys = [...new Set(window.keys ?? DEFAULT_COVERAGE_KEYS)];
  const rows = readTransaction(db, () => COVERAGE_SIGNALS.flatMap((signal) => coverageOf(db, signal, keys, window)));
  // The sort is stable, thus the rows of one service stay in the order of the signals.
  return rows.sort((a, b) => (a.service < b.service ? -1 : a.service > b.service ? 1 : 0));
};
