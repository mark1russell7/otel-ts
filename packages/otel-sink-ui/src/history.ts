/**
 * The history of the queries that the reader ran: the last 50 of all query boxes, with the newest first. A query that
 * runs again moves to the first place, so each query is in the history one time. The history is in the storage of the
 * browser. It has no React, and the storage is a parameter, so the tests run it in Node.js.
 */
import { arrayOf, textOf } from "@mark1russell7/optional/read";

/** The largest number of queries in the history */
export const HISTORY_LIMIT = 50;

/** The key of the history in the storage of the browser */
export const HISTORY_KEY = "otel-sink-ui.query-history";

/** The query languages of the query boxes */
export type QueryLanguage = "LogQL" | "PromQL" | "TraceQL";

/** One query that the reader ran */
export interface PastQuery {
  readonly language: QueryLanguage;
  readonly query: string;
}

/** This function gives the history after a run of `past`. A blank query does not change the history. */
export const withQuery = (history: readonly PastQuery[], past: PastQuery): readonly PastQuery[] =>
  past.query.trim() === "" ? history : [past, ...history.filter((h) => h.language !== past.language || h.query !== past.query)].slice(0, HISTORY_LIMIT);

const readPast = (value: unknown): PastQuery | undefined => {
  const language = textOf(value, "language");
  const query = textOf(value, "query");
  return (language === "LogQL" || language === "PromQL" || language === "TraceQL") && query !== undefined ? { language, query } : undefined;
};

/** This function reads the text of the storage. A text that is not a history gives an empty history. */
export const readHistory = (text: string | null): readonly PastQuery[] => {
  if (text === null) return [];
  try {
    return (arrayOf({ queries: JSON.parse(text) as unknown }, "queries", readPast) ?? []).slice(0, HISTORY_LIMIT);
  } catch {
    return [];
  }
};

/** The parts of the storage of the browser that the history uses */
export type HistoryStorage = Pick<Storage, "getItem" | "setItem">;

/** The history of one browser */
export interface QueryHistory {
  /** This function gives the queries of one language, with the newest first. */
  readonly list: (language: QueryLanguage) => readonly string[];
  /** This function adds a query that runs now. */
  readonly add: (past: PastQuery) => void;
}

/**
 * This function makes the history on a storage. Each call reads the storage again, so the history has the queries of
 * the other tabs of the browser. `storage` can throw, because a browser can refuse its storage to a page. Then the
 * history stays in memory until the page closes.
 */
export const queryHistory = (storage: () => HistoryStorage): QueryHistory => {
  // The history that the storage did not take.
  let held: readonly PastQuery[] | undefined;
  const read = (): readonly PastQuery[] => {
    if (held !== undefined) return held;
    try {
      return readHistory(storage().getItem(HISTORY_KEY));
    } catch {
      return [];
    }
  };
  return {
    list: (language) => read().filter((h) => h.language === language).map((h) => h.query),
    add: (past) => {
      const next = withQuery(read(), past);
      try {
        storage().setItem(HISTORY_KEY, JSON.stringify(next));
        held = undefined;
      } catch {
        held = next;
      }
    },
  };
};

/** The history in the local storage of this browser. The query boxes of the page share it. */
export const browserHistory: QueryHistory = queryHistory(() => globalThis.localStorage);
