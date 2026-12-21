/**
 * The changes of the time range of the page: zoom out, a shift back or forward, the range of a drag on a chart and an
 * absolute range from two typed times. It has no React and no browser API, so the tests run it in Node.js.
 */
import { err, ok, type Result } from "@mark1russell7/optional";
import type { TimeRange } from "./model.ts";
import { BROWSER_ZONE, dayStart, parseZoned, weekdayOf, zonedText, type ZoneChoice } from "./time-zone.ts";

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

const ZONED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * This function reads a typed time. It accepts the time `YYYY-MM-DD HH:mm` or `YYYY-MM-DD HH:mm:ss` on the wall clock of
 * `zone` (see `parseZoned`), and an ISO 8601 time with `Z` or an offset. The zone is `browser`, `utc` or an IANA name, and
 * the default is `browser`. A time with `Z` or an offset does not use the zone. The function gives null for each other
 * text and for a date that does not exist.
 */
export const parseInstant = (text: string, zone: ZoneChoice = BROWSER_ZONE): number | null => {
  const t = text.trim();
  if (ZONED.test(t)) {
    const ms = Date.parse(t);
    return Number.isNaN(ms) ? null : ms;
  }
  return parseZoned(t, zone);
};

/** This function writes a time as `YYYY-MM-DD HH:mm:ss` in `zone`. The function `parseInstant` reads it back. */
export const instantText = (ms: number, zone: ZoneChoice = BROWSER_ZONE): string => zonedText(ms, zone);

/** The error of an absolute range: the field with the problem and a message for the reader */
export interface RangeProblem {
  readonly field: "from" | "to";
  readonly message: string;
}

/**
 * This function reads an absolute range from two typed times (see `parseInstant`). The start must be at least
 * `MIN_RANGE_MS` before the end. A time after `nowMs` is not an error, because the sink can get late records.
 */
export const absoluteRange = (fromText: string, toText: string, zone: ZoneChoice = BROWSER_ZONE): Result<TimeRange, RangeProblem> => {
  const fromMs = parseInstant(fromText, zone);
  if (fromMs === null) return err({ field: "from", message: "Type the start as YYYY-MM-DD HH:mm:ss" });
  const toMs = parseInstant(toText, zone);
  if (toMs === null) return err({ field: "to", message: "Type the end as YYYY-MM-DD HH:mm:ss" });
  if (toMs - fromMs < MIN_RANGE_MS) return err({ field: "to", message: "The end must be after the start" });
  return ok({ fromMs, toMs });
};

/** This function writes a range for the reader in `zone`, for example `2026-12-05 14:00:00 to 2026-12-05 15:00:00`. */
export const rangeText = (range: TimeRange, zone: ZoneChoice = BROWSER_ZONE): string => `${instantText(range.fromMs, zone)} to ${instantText(range.toMs, zone)}`;

/** A calendar range of the quick ranges: a span that follows the days of a zone */
export interface CalendarRange {
  readonly id: "today" | "yesterday" | "day-before" | "week" | "last-week";
  readonly label: string;
}

/** The calendar ranges of the picker. A week starts on Monday. */
export const CALENDAR_RANGES: readonly CalendarRange[] = [
  { id: "today", label: "Today so far" },
  { id: "yesterday", label: "Yesterday" },
  { id: "day-before", label: "Day before yesterday" },
  { id: "week", label: "This week so far" },
  { id: "last-week", label: "Previous week" },
];

/** The calendar ranges that end at the time of the last load. The other ranges end at a day start, in the past. */
export const OPEN_CALENDAR: readonly string[] = ["today", "week"];

/**
 * This function gives a calendar range at `nowMs` in a zone. The start is the first instant of a day on the wall clock
 * of the zone, and a day with a change of the clock keeps its real length. A range of a whole day or week ends one
 * millisecond before the next start. The ranges "so far" end at `nowMs`. An unknown id gives null.
 */
export const calendarRange = (id: string, nowMs: number, zone: ZoneChoice = BROWSER_ZONE): TimeRange | null => {
  const day = (back: number): number => dayStart(nowMs, zone, back);
  const sinceMonday = (weekdayOf(nowMs, zone) + 6) % 7;
  switch (id) {
    case "today":
      return { fromMs: day(0), toMs: nowMs };
    case "yesterday":
      return { fromMs: day(1), toMs: day(0) - 1 };
    case "day-before":
      return { fromMs: day(2), toMs: day(1) - 1 };
    case "week":
      return { fromMs: day(sinceMonday), toMs: nowMs };
    case "last-week":
      return { fromMs: day(sinceMonday + 7), toMs: day(sinceMonday) - 1 };
    default:
      return null;
  }
};
