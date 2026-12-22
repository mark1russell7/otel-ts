/**
 * The time that a span shares with a set of time ranges. The query of the spans of a function uses it. This module is
 * not part of the public API. The range set of `@mark1russell7/collections` can replace it, when a release has one.
 */

/** A range of time, in microseconds since the epoch. The end is not in it. */
export interface TimeSpan {
  readonly from: number;
  readonly to: number;
}

/** This function merges the ranges that overlap or touch. The result is in the order of the time. */
export const mergeRanges = (ranges: readonly TimeSpan[]): TimeSpan[] => {
  const merged: { from: number; to: number }[] = [];
  for (const range of [...ranges].sort((a, b) => a.from - b.from)) {
    const last = merged[merged.length - 1];
    if (last !== undefined && range.from <= last.to) last.to = Math.max(last.to, range.to);
    else merged.push({ ...range });
  }
  return merged;
};

/**
 * This function gives the time that a span shares with the merged ranges, or undefined when it overlaps none. A span
 * with no length that starts in a range shares 0.
 */
export const overlapOf = (span: TimeSpan, merged: readonly TimeSpan[]): number | undefined => {
  let shared: number | undefined;
  for (const range of merged) {
    if (range.from > span.to) break;
    const inside = span.from >= range.from && span.from < range.to;
    if (inside || (span.from < range.to && span.to > range.from)) shared = (shared ?? 0) + Math.min(span.to, range.to) - Math.max(span.from, range.from);
  }
  return shared;
};
