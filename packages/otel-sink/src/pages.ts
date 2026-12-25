/**
 * The pages of the logs and of the trace search: the count of all the matches in the window, and one page of records
 * at a time. A page starts after a cursor, and its answer gives the cursor of the next page (keyset, not offset). Thus
 * a new record does not move the records of the next page, and each record of the window comes on one page only.
 */
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { readTransaction } from "@mark1russell7/sqlite";
import { idText, idValue } from "./ids.ts";
import { LOG_COLUMNS, logsOf, tracesOf } from "./tables.ts";
import { logFilter, logWindowProblems, traceFilter, traceWindowProblems, type LogView, type LogWindow, type TraceView, type TraceWindow } from "./query.ts";

/** The window of a page: a cursor from the answer of the page before, or no cursor for the first page */
export interface PageWindow {
  /** The cursor of the page: the field `next` of the answer of the page before. No cursor gives the newest page. */
  readonly cursor?: string | undefined;
}

/** The window of a page of logs */
export interface LogPageWindow extends LogWindow, PageWindow {}

/** The window of a page of the trace search */
export interface TracePageWindow extends TraceWindow, PageWindow {}

/** A page of log records */
export interface LogPage {
  /** The records of the page, the newest first */
  readonly logs: LogView[];
  /** The count of all the records of the window that match the filters, on all the pages */
  readonly total: number;
  /** The cursor of the next page, or null when this page is the last */
  readonly next: string | null;
}

/** A page of the trace search */
export interface TracePage {
  /** The traces of the page. The trace search gives them in the order of their start, the newest first. */
  readonly traces: TraceView[];
  /** The count of all the traces of the window with a span that matches the filters, on all the pages */
  readonly total: number;
  /** The cursor of the next page, or null when this page is the last */
  readonly next: string | null;
}

/** The key of a log record: its time in nanoseconds, its table (0 for logs, 1 for events) and its row id */
interface LogKey {
  readonly timeNs: bigint;
  readonly table: bigint;
  readonly row: bigint;
}

/** The key of a span: its start in nanoseconds and its row id */
interface SpanKey {
  readonly startNs: bigint;
  readonly row: bigint;
}

const LOG_CURSOR = /^(\d{1,19})-([01])-(\d{1,19})$/;
const SPAN_CURSOR = /^(\d{1,19})-(\d{1,19})$/;

const logKeyOf = (cursor: string): LogKey | undefined => {
  const match = LOG_CURSOR.exec(cursor);
  return match === null ? undefined : { timeNs: BigInt(match[1]!), table: BigInt(match[2]!), row: BigInt(match[3]!) };
};

const spanKeyOf = (cursor: string): SpanKey | undefined => {
  const match = SPAN_CURSOR.exec(cursor);
  return match === null ? undefined : { startNs: BigInt(match[1]!), row: BigInt(match[2]!) };
};

/** This function gives the problems of a window of a page of logs. The receiver answers a window with problems with 400. */
export const logPageWindowProblems = (window: LogPageWindow): string[] => [
  ...logWindowProblems(window),
  ...logCursorProblems(window),
];

/** This function gives the problems of a window of a page of traces. The receiver answers a window with problems with 400. */
export const tracePageWindowProblems = (window: TracePageWindow): string[] => [
  ...traceWindowProblems(window),
  ...(window.cursor === undefined || spanKeyOf(window.cursor) !== undefined ? [] : ["cursor must be the field next of a page of traces"]),
];

/** The log records of the two tables with the key of each record: the table (0 for logs, 1 for events) and the row id */
const KEYED_LOGS =
  "(SELECT time_ns, service, severity, body, trace_id, span_id, attributes, event_name, resource_id, scope_id, 0 AS tbl, rowid AS row FROM logs UNION ALL SELECT time_ns, service, severity, body, trace_id, span_id, attributes, event_name, resource_id, scope_id, 1 AS tbl, rowid AS row FROM events)";

/**
 * This function gives one page of the log records of the window, the newest first, and the count of all the matches.
 * The filters are the filters of `logs`. The order is the time, then the table, then the row id, so two records with
 * the same time have an order too.
 */
export const logPage = (db: DatabaseSync, window: LogPageWindow): LogPage => logPageOf(db, logFilter(window), window);

/** This function gives the problems of a cursor of a page of log records. */
export const logCursorProblems = (window: PageWindow): string[] =>
  window.cursor === undefined || logKeyOf(window.cursor) !== undefined ? [] : ["cursor must be the field next of a page of logs"];

/**
 * This function gives one page of the log records that a condition on the columns of `ALL_LOGS` keeps, and the count of
 * all the matches. `logPage` uses it for the filters of a window, and `logql` uses it for a log query.
 */
export const logPageOf = (db: DatabaseSync, filter: { readonly sql: string; readonly params: readonly SQLInputValue[] }, window: PageWindow & { readonly limit: number }): LogPage => {
  const key = window.cursor === undefined ? undefined : logKeyOf(window.cursor);
  // The bound on time_ns lets SQLite start the index walk at the cursor. The row value gives the exact start.
  const after = key === undefined ? { sql: "", params: [] } : { sql: " AND time_ns <= ? AND (time_ns, tbl, row) < (?, ?, ?)", params: [key.timeNs, key.timeNs, key.table, key.row] };
  return readTransaction(db, () => {
    const total = Number(db.prepare(`SELECT count(*) AS n FROM ${KEYED_LOGS} WHERE ${filter.sql}`).get(...filter.params)?.["n"] ?? 0);
    const rows = db
      .prepare(
        `SELECT ${LOG_COLUMNS}, CAST(time_ns AS TEXT) AS keyTime, tbl AS keyTable, row AS keyRow FROM ${KEYED_LOGS}
         WHERE ${filter.sql}${after.sql} ORDER BY time_ns DESC, tbl DESC, row DESC LIMIT ?`,
      )
      .all(...filter.params, ...after.params, window.limit + 1);
    const page = rows.slice(0, window.limit);
    const last = page.at(-1);
    const next = rows.length > window.limit && last !== undefined ? `${String(last["keyTime"])}-${String(last["keyTable"])}-${String(last["keyRow"])}` : null;
    return { logs: logsOf(db, page), total, next };
  });
};

/**
 * This function gives one page of the trace search, and the count of all the matching traces. The place of a trace is
 * its newest matching span: the start, then the row id. A page walks the matching spans from the cursor, the newest
 * first. It skips each trace with a matching span at or before the cursor, because an earlier page has that trace.
 */
export const tracePage = (db: DatabaseSync, window: TracePageWindow): TracePage => {
  const filter = traceFilter(window);
  const key = window.cursor === undefined ? undefined : spanKeyOf(window.cursor);
  const after = key === undefined ? { sql: "", params: [] } : { sql: " AND start_ns <= ? AND (start_ns, rowid) < (?, ?)", params: [key.startNs, key.startNs, key.row] };
  return readTransaction(db, () => {
    const total = Number(db.prepare(`SELECT count(DISTINCT trace_id) AS n FROM spans WHERE ${filter.sql}`).get(...filter.params)?.["n"] ?? 0);
    const earlier = db.prepare(`SELECT 1 FROM spans WHERE trace_id = ? AND ${filter.sql} AND (start_ns, rowid) >= (?, ?) LIMIT 1`);
    const walk = db.prepare(
      `SELECT ${idText("trace_id")} AS traceId, CAST(start_ns AS TEXT) AS keyStart, rowid AS keyRow FROM spans WHERE ${filter.sql}${after.sql} ORDER BY start_ns DESC, rowid DESC`,
    );
    const seen = new Set<string>();
    const found: { readonly id: string; readonly cursor: string }[] = [];
    for (const row of walk.iterate(...filter.params, ...after.params)) {
      const id = String(row["traceId"]);
      if (seen.has(id)) continue;
      seen.add(id);
      if (key !== undefined && earlier.get(idValue(id), ...filter.params, key.startNs, key.row) !== undefined) continue;
      found.push({ id, cursor: `${String(row["keyStart"])}-${String(row["keyRow"])}` });
      if (found.length > window.limit) break;
    }
    const page = found.slice(0, window.limit);
    const next = found.length > window.limit ? (page.at(-1)?.cursor ?? null) : null;
    return { traces: tracesOf(db, page.map((trace) => trace.id)), total, next };
  });
};
