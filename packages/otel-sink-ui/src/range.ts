/**
 * The changes of the time range of the page: zoom out, a shift back or forward, the range of a drag on a chart and an
 * absolute range from two typed times. It has no React and no browser API, so the tests run it in Node.js.
 */
import { err, ok, type Result } from "@mark1russell7/optional";
import type { TimeRange } from "./model.ts";

/** The shortest range that a change gives, in milliseconds. A drag that is shorter than this gives no range. */
export const MIN_RANGE_MS = 1000;

/**
 * This function moves a range back so that it does not end after `nowMs`. It keeps the width. A range that ends at or
 * before `nowMs` does not change.
 */
export const notAfter = (range: TimeRange, nowMs: number): TimeRange =>
  range.toMs <= nowMs ? range : { fromMs: range.fromMs - (range.toMs - nowMs), toMs: nowMs };

/**
 * This function zooms out: the new range has the same center and `factor` times the width. A range that then ends
 * after `nowMs` moves back to end at `nowMs`.
 */
export const zoomOut = (range: TimeRange, nowMs: number, factor = 2): TimeRange => {
  const width = range.toMs - range.fromMs;
  const center = range.fromMs + width / 2;
  const half = (width * factor) / 2;
  return notAfter({ fromMs: Math.round(center - half), toMs: Math.round(center + half) }, nowMs);
};

/**
 * This function moves a range by half of its width: back for `-1`, forward for `1`. A move forward stops at `nowMs`, so
 * the range ends at `nowMs` or before it.
 */
export const shiftRange = (range: TimeRange, direction: -1 | 1, nowMs: number): TimeRange => {
  const step = direction * Math.round((range.toMs - range.fromMs) / 2);
  return notAfter({ fromMs: range.fromMs + step, toMs: range.toMs + step }, nowMs);
};

/**
 * This function gives the range of a drag on a chart from the time `aMs` to the time `bMs`, in each direction. The range
 * ends at `nowMs` or before it. A drag that is shorter than `MIN_RANGE_MS`, or a time that is not finite, gives null.
 */
export const dragRange = (aMs: number, bMs: number, nowMs: number): TimeRange | null => {
  if (!Number.isFinite(aMs) || !Number.isFinite(bMs)) return null;
  const fromMs = Math.round(Math.min(aMs, bMs));
  const toMs = Math.round(Math.min(Math.max(aMs, bMs), nowMs));
  return toMs - fromMs < MIN_RANGE_MS ? null : { fromMs, toMs };
};

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;
const ZONED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * This function reads a typed time. It accepts the local time `YYYY-MM-DD HH:mm` or `YYYY-MM-DD HH:mm:ss`, and an ISO
 * 8601 time with `Z` or an offset. It gives null for each other text and for a date that does not exist.
 */
export const parseInstant = (text: string): number | null => {
  const t = text.trim();
  const local = LOCAL.exec(t);
  if (local !== null) {
    const [y, mo, d, h, mi, s] = local.slice(1).map((part) => Number(part ?? "0")) as [number, number, number, number, number, number];
    const date = new Date(y, mo - 1, d, h, mi, s);
    const same = date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d && date.getHours() === h && date.getMinutes() === mi;
    return same ? date.getTime() : null;
  }
  if (!ZONED.test(t)) return null;
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? null : ms;
};

/** This function writes a time as the local time `YYYY-MM-DD HH:mm:ss`. The function `parseInstant` reads it back. */
export const instantText = (ms: number): string => {
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

/** The error of an absolute range: the field with the problem and a message for the reader */
export interface RangeProblem {
  readonly field: "from" | "to";
  readonly message: string;
}

/**
 * This function reads an absolute range from two typed times (see `parseInstant`). The start must be at least
 * `MIN_RANGE_MS` before the end. A time after `nowMs` is not an error, because the sink can get late records.
 */
export const absoluteRange = (fromText: string, toText: string): Result<TimeRange, RangeProblem> => {
  const fromMs = parseInstant(fromText);
  if (fromMs === null) return err({ field: "from", message: "Type the start as YYYY-MM-DD HH:mm:ss" });
  const toMs = parseInstant(toText);
  if (toMs === null) return err({ field: "to", message: "Type the end as YYYY-MM-DD HH:mm:ss" });
  if (toMs - fromMs < MIN_RANGE_MS) return err({ field: "to", message: "The end must be after the start" });
  return ok({ fromMs, toMs });
};

/** This function writes a range for the reader, for example `2026-12-05 14:00:00 to 2026-12-05 15:00:00`. */
export const rangeText = (range: TimeRange): string => `${instantText(range.fromMs)} to ${instantText(range.toMs)}`;
