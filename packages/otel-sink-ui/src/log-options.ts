/**
 * The display options of the logs view: the line wrap, the time, the order and the dedup of equal bodies. It has no
 * React and no browser API, so the tests run it in Node.js.
 */
import type { LogRow } from "./model.ts";

/** The order of the log records by their times */
export type LogOrder = "newest" | "oldest";

/** The display options of the logs view */
export interface LogOptions {
  /** True when a long body continues on the next row. False keeps one row, which scrolls. */
  readonly wrap: boolean;
  /** True when each line shows the time of its record */
  readonly time: boolean;
  readonly order: LogOrder;
  /** True when the records with one body show as one line with their count */
  readonly dedup: boolean;
}

/** The options at first */
export const DEFAULT_LOG_OPTIONS: LogOptions = { wrap: true, time: true, order: "newest", dedup: false };

/** One line of the list: a record, and the count of the records that it stands for */
export interface LogEntry {
  readonly row: LogRow;
  readonly count: number;
}

/**
 * This function gives the lines of the list. It sorts the records by time. Records of one time keep the order of the
 * sink, and `oldest` reverses the full list. With `dedup`, the records with an equal body become one line: the first
 * of them in the order, with their count. The records do not need to be neighbors.
 */
export const logEntries = (rows: readonly LogRow[], { order, dedup }: Pick<LogOptions, "order" | "dedup">): LogEntry[] => {
  const sorted = [...rows].sort((a, b) => b.timeMs - a.timeMs);
  if (order === "oldest") sorted.reverse();
  if (!dedup) return sorted.map((row) => ({ row, count: 1 }));
  const byBody = new Map<string, { readonly row: LogRow; count: number }>();
  for (const row of sorted) {
    const entry = byBody.get(row.body);
    if (entry === undefined) byBody.set(row.body, { row, count: 1 });
    else entry.count += 1;
  }
  return [...byBody.values()];
};
