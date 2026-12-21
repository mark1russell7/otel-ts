/**
 * The time zone of the page: the choice of the reader (the zone of the browser, UTC or a name of the IANA database),
 * the text of a time in that zone and the time of a text in that zone. The zone arithmetic comes from
 * `@mark1russell7/algebra/clock`. This module has no React and no DOM, so the tests run it in Node.js.
 */
import { addDays, dateOf, dayNumber, firstInstantOf, localTime, weekdayOfDate } from "@mark1russell7/algebra/clock";

/** The choice of a time zone: `browser`, `utc` or an IANA name such as `Europe/Berlin` */
export type ZoneChoice = string;

/** The choice that follows the zone of the browser. It is the default of the page. */
export const BROWSER_ZONE = "browser";

/** The choice for UTC */
export const UTC_ZONE = "utc";

const FALLBACK_ZONE = "UTC";

/** This function gives the IANA name of the zone of the browser, or `UTC` when the host does not tell it. */
export const browserZone = (): string => {
  const name = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  return typeof name === "string" && name !== "" && localTime(0, name) !== undefined ? name : FALLBACK_ZONE;
};

/** This function tells if a text is a time zone that the host knows: `browser`, `utc` or an IANA name. */
export const isZoneChoice = (choice: string): boolean => choice === BROWSER_ZONE || choice === UTC_ZONE || (choice !== "" && localTime(0, choice) !== undefined);

/**
 * This function gives the IANA name of a choice. `browser` gives the zone of the browser, and `utc` gives `UTC`. A text
 * that is not a zone, and no choice, give the zone of the browser.
 */
export const resolveZone = (choice: ZoneChoice | undefined): string => {
  if (choice === undefined || choice === BROWSER_ZONE || !isZoneChoice(choice)) return browserZone();
  return choice === UTC_ZONE ? "UTC" : choice;
};

/** An option of the time zone picker */
export interface ZoneOption {
  readonly label: string;
  readonly value: ZoneChoice;
}

/**
 * This function gives the options of the time zone picker: the browser zone, UTC and each IANA zone that the host
 * lists, in order. A host that cannot list its zones gives only a short list of common zones.
 */
export const zoneOptions = (): readonly ZoneOption[] => {
  const supported = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
  const names = supported === undefined ? COMMON_ZONES : supported("timeZone");
  return [
    { label: `Browser time (${browserZone()})`, value: BROWSER_ZONE },
    { label: "UTC", value: UTC_ZONE },
    ...names.filter((name) => name !== "UTC").map((name) => ({ label: name, value: name })),
  ];
};

const COMMON_ZONES: readonly string[] = [
  "America/Chicago",
  "America/Los_Angeles",
  "America/New_York",
  "Asia/Kolkata",
  "Asia/Tokyo",
  "Australia/Sydney",
  "Europe/Berlin",
  "Europe/London",
];

const pad = (n: number, width = 2): string => String(n).padStart(width, "0");

/** The offset of a zone at an instant as `UTC+02:00`, for the label of the picker */
export const offsetText = (ms: number, choice: ZoneChoice): string => {
  const offset = localTime(ms, resolveZone(choice))?.offset ?? 0;
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  return `UTC${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
};

/** This function writes a time as `YYYY-MM-DD HH:mm:ss` in a zone. `parseZoned` reads it back. */
export const zonedText = (ms: number, choice: ZoneChoice = BROWSER_ZONE): string => {
  const t = localTime(ms, resolveZone(choice));
  return t === undefined ? "" : `${pad(t.year, 4)}-${pad(t.month)}-${pad(t.day)} ${pad(t.hour)}:${pad(t.minute)}:${pad(t.second)}`;
};

/** This function writes the time of day as `HH:mm:ss.SSS` in a zone. */
export const zonedClock = (ms: number, choice: ZoneChoice = BROWSER_ZONE): string => {
  const t = localTime(ms, resolveZone(choice));
  return t === undefined ? "" : `${pad(t.hour)}:${pad(t.minute)}:${pad(t.second)}.${pad(((Math.floor(ms) % 1000) + 1000) % 1000, 3)}`;
};

const WALL = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;

const DAY_MS = 86_400_000;

/**
 * This function reads the text `YYYY-MM-DD HH:mm` or `YYYY-MM-DD HH:mm:ss` as a time on the wall clock of a zone. It
 * gives null for another text and for a date that does not exist. A time that the wall shows two times (a clock that
 * goes back) gives the first instant. A time in the gap of a clock that goes forward gives the end of the gap. The
 * check of the date and the zone arithmetic come from `@mark1russell7/algebra/clock`. The clock has no reader of this
 * text yet, so the reader stays here.
 */
export const parseZoned = (text: string, choice: ZoneChoice = BROWSER_ZONE): number | null => {
  const match = WALL.exec(text.trim());
  if (match === null) return null;
  const [date, h, mi, s] = [match[1] as string, Number(match[2]), Number(match[3]), Number(match[4] ?? "0")];
  const day = dayNumber(date);
  if (day === undefined || h > 23 || mi > 59 || s > 59) return null;
  return firstInstantOf(day * DAY_MS + ((h * 60 + mi) * 60 + s) * 1000, resolveZone(choice)) ?? null;
};

/**
 * This function gives the first instant of the day that is `daysBack` days before the day of `ms` in a zone. A
 * `daysBack` of 0 gives the start of that day. The start of a day is on the wall clock, so a day with a change of the
 * clock has 23 or 25 hours.
 */
export const dayStart = (ms: number, choice: ZoneChoice, daysBack = 0): number => {
  const zone = resolveZone(choice);
  const date = dateOf(ms, zone);
  const day = date === undefined ? undefined : addDays(date, -daysBack);
  const wall = day === undefined ? undefined : dayNumber(day);
  return (wall === undefined ? undefined : firstInstantOf(wall * DAY_MS, zone)) ?? ms;
};

/** This function gives the day of the week of an instant in a zone, from 0 (Sunday) to 6 (Saturday). */
export const weekdayOf = (ms: number, choice: ZoneChoice = BROWSER_ZONE): number => {
  const date = dateOf(ms, resolveZone(choice));
  return (date === undefined ? undefined : weekdayOfDate(date)) ?? 0;
};
