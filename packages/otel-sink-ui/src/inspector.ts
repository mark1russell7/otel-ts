/**
 * The model of the query inspector, with no React. It wraps the query function of a page, and records each query with
 * its route, its params, its time and its answer.
 */
import { realClock, wallClock, type Clock, type WallClock } from "@mark1russell7/algebra/clock";
import { arrayOf, readArray } from "@mark1russell7/optional/read";
import { problemOf, type SinkParams, type SinkQuery, type SinkRoute } from "./model.ts";

/** The most queries that the inspector keeps. A new query drops the oldest one. */
export const INSPECTOR_CAP = 20;

/** The most characters of the raw JSON that the panel shows */
export const INSPECTOR_JSON_SHOWN = 100_000;

/** One query of the views and its answer */
export interface QueryRecord {
  /** The number of the query, from 1, in the order of the answers */
  readonly id: number;
  readonly route: SinkRoute;
  /** The params that the views gave to the query function */
  readonly params: SinkParams;
  /** The time of the answer, in milliseconds since the epoch */
  readonly answeredMs: number;
  /** The time from the query to its answer, in milliseconds */
  readonly tookMs: number;
  /** The problem of a failed query, or undefined */
  readonly problem: string | undefined;
  /** The body of the answer, or the error of a failed query */
  readonly answer: unknown;
}

/**
 * The fields of an answer that hold its rows, in the order of the search. A trace has spans and logs, and its rows are
 * the spans.
 */
const ROW_FIELDS = ["rows", "records", "spans", "series", "traces", "logs", "names", "verdicts"] as const;

/** This function gives the count of the rows of an answer, or undefined when the answer has no list of rows. */
export const answerRows = (answer: unknown): number | undefined => {
  const whole = readArray(answer, (value) => value);
  if (whole !== undefined) return whole.length;
  for (const field of ROW_FIELDS) {
    const list = arrayOf(answer, field, (value) => value);
    if (list !== undefined) return list.length;
  }
  return undefined;
};

/** This function gives the JSON text of an answer. An Error has no own JSON fields, so it gives its name and message. */
export const answerJson = (answer: unknown): string => {
  const value = answer instanceof Error ? { name: answer.name, message: answer.message } : answer;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
};

/** A query function that records its queries, and the list of the records */
export interface QueryLog {
  /** The query function for the views. It gives the answers and the errors of the page as they are. */
  readonly query: SinkQuery;
  /** The records, the newest answer first. It is the same array until the next answer. */
  readonly records: () => readonly QueryRecord[];
  /** This function calls `listener` after each new record. It gives the function that stops the calls. */
  readonly subscribe: (listener: () => void) => () => void;
}

/**
 * The clocks of a query log, from `@mark1russell7/algebra/clock`. The wall clock gives the time of each answer. The
 * monotonic clock gives the time from the query to its answer, and a step of the wall clock does not change it.
 */
export interface InspectorClocks {
  readonly wall: WallClock;
  readonly monotonic: Clock;
}

/**
 * This function makes a query log over the query function of a page. The default clocks are the clocks of the
 * platform. A test gives the fake clocks of `@mark1russell7/algebra/clock`.
 */
export const queryLog = (query: SinkQuery, clocks: InspectorClocks = { wall: wallClock(), monotonic: realClock }): QueryLog => {
  const { wall, monotonic } = clocks;
  let records: readonly QueryRecord[] = [];
  let count = 0;
  const listeners = new Set<() => void>();
  const add = (route: SinkRoute, params: SinkParams, start: number, answer: unknown, problem: string | undefined): void => {
    count += 1;
    const record: QueryRecord = { id: count, route, params, answeredMs: wall.now(), tookMs: monotonic.now() - start, problem, answer };
    records = [record, ...records].slice(0, INSPECTOR_CAP);
    for (const listener of listeners) listener();
  };
  return {
    query: async (route, params) => {
      const start = monotonic.now();
      let answer: unknown;
      try {
        answer = await query(route, params);
      } catch (error) {
        add(route, params, start, error, problemOf(error));
        throw error;
      }
      add(route, params, start, answer, undefined);
      return answer;
    },
    records: () => records,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
};
