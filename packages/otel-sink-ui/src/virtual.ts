/**
 * The model of a virtual list: a list that renders only the rows near its scroll place. A list of 50,000 log records
 * thus has approximately 50 rows in the page, and the browser stays fast. The model is plain functions with no DOM.
 *
 * - Each row has a height: its measured height, or an estimate before its first render.
 * - The offsets are the sums of the heights: `offsets[i]` is the top of row `i`, and `offsets[count]` is the height of all the rows.
 * - The window is the rows that the list renders: the rows in the viewport, and `overscan` rows above and below.
 *   The space of the rows above and below the window is a padding, so the scroll bar has the height of all the rows.
 */

/** The estimate of the height of one log line before its first render, in px: one line of text, its padding and its border */
export const ROW_ESTIMATE = 29;

/** The rows above and below the viewport that the list also renders, so a short scroll shows no empty space */
export const OVERSCAN = 10;

/** The height of the viewport when the list cannot measure it, in px. A test DOM has no layout, so it uses this height. */
export const FALLBACK_VIEWPORT = 800;

/** The count of rows before the end of the list at which the list asks for the next page */
export const LOAD_MARGIN = 50;

/** The rows that a virtual list renders, and the space above and below them */
export interface VirtualWindow {
  /** The index of the first rendered row */
  readonly start: number;
  /** The index after the last rendered row. The window has the rows from `start` up to `end - 1`. */
  readonly end: number;
  /** The height of the rows above the window, in px */
  readonly before: number;
  /** The height of the rows below the window, in px */
  readonly after: number;
  /** The height of all the rows, in px */
  readonly total: number;
}

/** This function gives the offsets of the rows: the top of each row, and at the end the height of all the rows. A height that is not a positive number counts as 0. */
export const rowOffsets = (count: number, heightOf: (index: number) => number): Float64Array => {
  const offsets = new Float64Array(Math.max(0, count) + 1);
  for (let i = 0; i < count; i++) {
    const height = heightOf(i);
    offsets[i + 1] = (offsets[i] ?? 0) + (Number.isFinite(height) && height > 0 ? height : 0);
  }
  return offsets;
};

/** This function gives the index of the row at the place `y`: the last row whose top is at or above `y`. The offsets have at least one row. */
const rowAt = (offsets: Float64Array, y: number): number => {
  let low = 0;
  let high = offsets.length - 2;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if ((offsets[middle] ?? 0) <= y) low = middle;
    else high = middle - 1;
  }
  return low;
};

/**
 * This function gives the window of a list for its scroll place and the height of its viewport. A scroll place after
 * the end of the rows counts as the end, because the browser moves the scroll place when the rows get shorter.
 */
export const virtualWindow = (offsets: Float64Array, scrollTop: number, viewport: number, overscan: number = OVERSCAN): VirtualWindow => {
  const count = offsets.length - 1;
  const total = offsets[count] ?? 0;
  if (count <= 0) return { start: 0, end: 0, before: 0, after: 0, total: 0 };
  const height = Number.isFinite(viewport) && viewport > 0 ? viewport : 0;
  const top = Math.min(Math.max(0, Number.isFinite(scrollTop) ? scrollTop : 0), Math.max(0, total - height));
  const first = rowAt(offsets, top);
  const last = rowAt(offsets, top + height);
  const start = Math.max(0, first - Math.max(0, overscan));
  const end = Math.min(count, last + 1 + Math.max(0, overscan));
  return { start, end, before: offsets[start] ?? 0, after: total - (offsets[end] ?? total), total };
};

/** This function tells if a window is near the end of a list of `count` rows, so the list asks for the next page. */
export const nearEnd = (window: VirtualWindow, count: number, margin: number = LOAD_MARGIN): boolean => count > 0 && window.end >= count - margin;
