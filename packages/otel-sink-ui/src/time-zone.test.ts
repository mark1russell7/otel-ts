import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { absoluteRange, calendarRange, CALENDAR_RANGES, instantText, parseInstant, rangeText } from "./range.ts";
import { BROWSER_ZONE, browserZone, dayStart, isZoneChoice, offsetText, parseZoned, resolveZone, weekdayOf, zonedClock, zonedText, zoneOptions } from "./time-zone.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** 2026-12-05 15:00:00 UTC, a Saturday */
const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
const ZONES = ["UTC", "Europe/Berlin", "America/New_York", "Asia/Kolkata", "Australia/Sydney", "Pacific/Auckland"];

describe("the time zone choice", () => {
  it("knows the browser, UTC and the names of the IANA database", () => {
    expect(isZoneChoice("browser")).toBe(true);
    expect(isZoneChoice("utc")).toBe(true);
    expect(isZoneChoice("Europe/Berlin")).toBe(true);
    expect(isZoneChoice("Mars/Olympus")).toBe(false);
    expect(isZoneChoice("")).toBe(false);
  });

  it("resolves each choice to an IANA name, and a bad choice to the zone of the browser", () => {
    expect(resolveZone("utc")).toBe("UTC");
    expect(resolveZone("Asia/Tokyo")).toBe("Asia/Tokyo");
    expect(resolveZone("browser")).toBe(browserZone());
    expect(resolveZone(undefined)).toBe(browserZone());
    expect(resolveZone("Mars/Olympus")).toBe(browserZone());
  });

  it("lists the browser zone and UTC first, then the zones of the host", () => {
    const options = zoneOptions();
    expect(options[0]).toMatchObject({ value: BROWSER_ZONE });
    expect(options[1]).toStrictEqual({ label: "UTC", value: "utc" });
    expect(options.some((o) => o.value === "Europe/Berlin")).toBe(true);
    expect(new Set(options.map((o) => o.value)).size).toBe(options.length);
  });

  it("writes the offset of a zone at an instant", () => {
    expect(offsetText(NOW, "utc")).toBe("UTC+00:00");
    expect(offsetText(NOW, "Europe/Berlin")).toBe("UTC+01:00");
    expect(offsetText(Date.UTC(2026, 6, 5), "Europe/Berlin")).toBe("UTC+02:00");
    expect(offsetText(NOW, "America/New_York")).toBe("UTC-05:00");
    expect(offsetText(NOW, "Asia/Kolkata")).toBe("UTC+05:30");
  });
});

describe("the text of a time in a zone", () => {
  it("writes the same instant on the wall clock of each zone", () => {
    expect(zonedText(NOW, "utc")).toBe("2026-12-05 15:00:00");
    expect(zonedText(NOW, "Europe/Berlin")).toBe("2026-12-05 16:00:00");
    expect(zonedText(NOW, "America/New_York")).toBe("2026-12-05 10:00:00");
    expect(zonedText(NOW, "Asia/Kolkata")).toBe("2026-12-05 20:30:00");
    expect(zonedClock(NOW + 7, "Europe/Berlin")).toBe("16:00:00.007");
    expect(zonedClock(-1, "utc")).toBe("23:59:59.999");
  });

  it("reads the text that it writes, in each zone", () => {
    fc.assert(
      fc.property(fc.integer({ min: NOW - 3 * 365 * DAY, max: NOW + 365 * DAY }), fc.constantFrom(...ZONES), (ms, zone) => {
        const second = Math.floor(ms / 1000) * 1000;
        const text = zonedText(ms, zone);
        const read = parseZoned(text, zone);
        // A time on the wall that occurs twice (the clock goes back) reads as the first of its two instants.
        expect(read === second || read === second - HOUR || read === second - 1_800_000 || read === second - 2 * HOUR).toBe(true);
        expect(zonedText(read ?? 0, zone)).toBe(text);
      }),
      { seed: seedOf("otel-sink-ui time zone text"), numRuns: 400 },
    );
  });

  it("reads a typed time on the wall clock of the zone that the page shows", () => {
    expect(parseZoned("2026-12-05 16:00", "Europe/Berlin")).toBe(NOW);
    expect(parseZoned("2026-12-05T10:00:00", "America/New_York")).toBe(NOW);
    expect(parseZoned("2026-12-05 15:00:00", "utc")).toBe(NOW);
  });

  it("refuses a date that does not exist and a text of another form", () => {
    expect(parseZoned("2026-02-30 10:00", "utc")).toBeNull();
    expect(parseZoned("2026-12-05 25:00", "utc")).toBeNull();
    expect(parseZoned("yesterday", "utc")).toBeNull();
    expect(parseZoned("2026-12-05", "utc")).toBeNull();
  });

  it("takes the first instant of a time that the wall shows twice, and the end of a gap", () => {
    // Europe/Berlin: the clock goes back on 2026-10-25 at 03:00 CEST to 02:00 CET. 02:30 occurs twice.
    expect(parseZoned("2026-10-25 02:30", "Europe/Berlin")).toBe(Date.UTC(2026, 9, 25, 0, 30));
    // The clock goes forward on 2026-03-29 at 02:00 CET to 03:00 CEST. 02:30 does not occur: the gap ends at 03:00.
    expect(parseZoned("2026-03-29 02:30", "Europe/Berlin")).toBe(Date.UTC(2026, 2, 29, 1, 0));
  });

  it("starts a day on the wall clock of the zone", () => {
    expect(dayStart(NOW, "Europe/Berlin")).toBe(Date.UTC(2026, 11, 4, 23, 0));
    expect(dayStart(NOW, "utc")).toBe(Date.UTC(2026, 11, 5));
    expect(dayStart(NOW, "utc", 2)).toBe(Date.UTC(2026, 11, 3));
    expect(weekdayOf(NOW, "utc")).toBe(6);
    // A day with the change of the clock has 23 hours in Berlin.
    const springDay = Date.UTC(2026, 2, 29, 12);
    expect(dayStart(springDay, "Europe/Berlin", -1) - dayStart(springDay, "Europe/Berlin")).toBe(23 * HOUR);
  });
});

describe("an absolute range in a zone", () => {
  it("reads and writes the typed times in the zone", () => {
    const read = absoluteRange("2026-12-05 15:00", "2026-12-05 16:00", "Europe/Berlin");
    expect(read).toStrictEqual({ tag: "ok", value: { fromMs: NOW - HOUR, toMs: NOW } });
    expect(rangeText({ fromMs: NOW - HOUR, toMs: NOW }, "Europe/Berlin")).toBe("2026-12-05 15:00:00 to 2026-12-05 16:00:00");
    expect(rangeText({ fromMs: NOW - HOUR, toMs: NOW }, "utc")).toBe("2026-12-05 14:00:00 to 2026-12-05 15:00:00");
    expect(instantText(NOW, "Asia/Kolkata")).toBe("2026-12-05 20:30:00");
  });

  it("does not use the zone for a time with Z or an offset", () => {
    expect(parseInstant("2026-12-05T15:00:00Z", "Asia/Tokyo")).toBe(NOW);
    expect(parseInstant("2026-12-05T16:00:00+01:00", "America/New_York")).toBe(NOW);
  });

  it("keeps the zone of the browser as the default", () => {
    expect(parseInstant("2026-12-05 14:30")).toBe(new Date(2026, 11, 5, 14, 30).getTime());
  });
});

describe("the calendar ranges", () => {
  it("gives today so far, and a whole day for yesterday and the day before", () => {
    expect(calendarRange("today", NOW, "utc")).toStrictEqual({ fromMs: Date.UTC(2026, 11, 5), toMs: NOW });
    expect(calendarRange("yesterday", NOW, "utc")).toStrictEqual({ fromMs: Date.UTC(2026, 11, 4), toMs: Date.UTC(2026, 11, 5) - 1 });
    expect(calendarRange("day-before", NOW, "utc")).toStrictEqual({ fromMs: Date.UTC(2026, 11, 3), toMs: Date.UTC(2026, 11, 4) - 1 });
  });

  it("follows the zone: the same instant is on another day", () => {
    // 2026-12-05 23:30 in New York is 2026-12-06 04:30 UTC.
    const late = Date.UTC(2026, 11, 6, 4, 30);
    expect(calendarRange("today", late, "America/New_York")?.fromMs).toBe(Date.UTC(2026, 11, 5, 5, 0));
    expect(calendarRange("today", late, "utc")?.fromMs).toBe(Date.UTC(2026, 11, 6));
  });

  it("starts a week on Monday", () => {
    // 2026-12-05 is a Saturday. This week started on Monday 2026-11-30.
    expect(calendarRange("week", NOW, "utc")).toStrictEqual({ fromMs: Date.UTC(2026, 10, 30), toMs: NOW });
    expect(calendarRange("last-week", NOW, "utc")).toStrictEqual({ fromMs: Date.UTC(2026, 10, 23), toMs: Date.UTC(2026, 10, 30) - 1 });
    // On a Monday the week so far starts on that day, and on a Sunday it is six days old.
    expect(calendarRange("week", Date.UTC(2026, 11, 7, 1), "utc")?.fromMs).toBe(Date.UTC(2026, 11, 7));
    expect(calendarRange("week", Date.UTC(2026, 11, 6, 1), "utc")?.fromMs).toBe(Date.UTC(2026, 10, 30));
  });

  it("keeps the real length of a day with a change of the clock", () => {
    const after = Date.UTC(2026, 2, 30, 12);
    const day = calendarRange("yesterday", after, "Europe/Berlin");
    expect(day === null ? 0 : day.toMs - day.fromMs + 1).toBe(23 * HOUR);
  });

  it("gives null for an unknown id, and each listed id has a range", () => {
    expect(calendarRange("next-year", NOW, "utc")).toBeNull();
    for (const { id } of CALENDAR_RANGES) {
      const range = calendarRange(id, NOW, "Europe/Berlin");
      expect(range).not.toBeNull();
      expect(range === null ? 0 : range.toMs).toBeGreaterThan(range === null ? 0 : range.fromMs);
    }
  });
});
