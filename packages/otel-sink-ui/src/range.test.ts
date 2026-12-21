import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { TimeRange } from "./model.ts";
import { absoluteRange, dragRange, instantText, MIN_RANGE_MS, notAfter, parseInstant, shiftRange, zoomOut } from "./range.ts";

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
const HOUR = 3_600_000;
const LAST_HOUR: TimeRange = { fromMs: NOW - HOUR, toMs: NOW };
const width = (r: TimeRange): number => r.toMs - r.fromMs;

/** Any range of at least one second that ends at most one day after `NOW` */
const anyRange: fc.Arbitrary<TimeRange> = fc
  .tuple(fc.integer({ min: NOW - 30 * 24 * HOUR, max: NOW + 24 * HOUR }), fc.integer({ min: MIN_RANGE_MS, max: 7 * 24 * HOUR }))
  .map(([toMs, w]) => ({ fromMs: toMs - w, toMs }));

describe("zoom out", () => {
  it("gives two times the width of the last hour, and ends at now", () => {
    expect(zoomOut(LAST_HOUR, NOW)).toStrictEqual({ fromMs: NOW - 2 * HOUR, toMs: NOW });
  });

  it("keeps the center of a range in the past", () => {
    const past = { fromMs: NOW - 5 * HOUR, toMs: NOW - 3 * HOUR };
    expect(zoomOut(past, NOW)).toStrictEqual({ fromMs: NOW - 6 * HOUR, toMs: NOW - 2 * HOUR });
  });

  it("doubles the width and never ends after now", () => {
    fc.assert(
      fc.property(anyRange, (range) => {
        const out = zoomOut(range, NOW);
        expect(Math.abs(width(out) - 2 * width(range))).toBeLessThanOrEqual(1);
        expect(out.toMs).toBeLessThanOrEqual(Math.max(NOW, range.toMs));
        expect(out.toMs <= NOW || range.toMs > NOW).toBe(true);
        expect(out.fromMs).toBeLessThanOrEqual(range.fromMs);
      }),
      { seed: seedOf("otel-sink-ui range zoom out"), numRuns: 300 },
    );
  });
});

describe("shift back and forward", () => {
  it("moves back by half the range", () => {
    expect(shiftRange(LAST_HOUR, -1, NOW)).toStrictEqual({ fromMs: NOW - 1.5 * HOUR, toMs: NOW - 0.5 * HOUR });
  });

  it("moves forward by half the range", () => {
    const past = { fromMs: NOW - 4 * HOUR, toMs: NOW - 2 * HOUR };
    expect(shiftRange(past, 1, NOW)).toStrictEqual({ fromMs: NOW - 3 * HOUR, toMs: NOW - HOUR });
  });

  it("stops a move forward at now", () => {
    const near = { fromMs: NOW - 70 * 60_000, toMs: NOW - 10 * 60_000 };
    expect(shiftRange(near, 1, NOW)).toStrictEqual({ fromMs: NOW - HOUR, toMs: NOW });
    expect(shiftRange(LAST_HOUR, 1, NOW)).toStrictEqual(LAST_HOUR);
  });

  it("keeps the width, and a move back then forward gives the range again", () => {
    fc.assert(
      fc.property(anyRange, (range) => {
        const start = notAfter(range, NOW);
        const back = shiftRange(start, -1, NOW);
        expect(width(back)).toBe(width(start));
        expect(back.toMs).toBeLessThan(start.toMs);
        expect(shiftRange(back, 1, NOW)).toStrictEqual(start);
      }),
      { seed: seedOf("otel-sink-ui range shift"), numRuns: 300 },
    );
  });
});

describe("the range of a drag on a chart", () => {
  it("gives the dragged times in each direction", () => {
    expect(dragRange(NOW - 40 * 60_000, NOW - 10 * 60_000, NOW)).toStrictEqual({ fromMs: NOW - 40 * 60_000, toMs: NOW - 10 * 60_000 });
    expect(dragRange(NOW - 10 * 60_000, NOW - 40 * 60_000, NOW)).toStrictEqual({ fromMs: NOW - 40 * 60_000, toMs: NOW - 10 * 60_000 });
  });

  it("rounds the times to whole milliseconds and ends at now", () => {
    expect(dragRange(NOW - 5000.4, NOW + 9000, NOW)).toStrictEqual({ fromMs: NOW - 5000, toMs: NOW });
  });

  it("gives no range for a short drag or a time that is not a number", () => {
    expect(dragRange(NOW - 500, NOW - 100, NOW)).toBeNull();
    expect(dragRange(Number.NaN, NOW, NOW)).toBeNull();
    expect(dragRange(NOW - HOUR, Number.POSITIVE_INFINITY, NOW)).toBeNull();
  });

  it("gives a range inside the drag, of at least the shortest width", () => {
    fc.assert(
      fc.property(fc.double({ min: NOW - 30 * 24 * HOUR, max: NOW + HOUR, noNaN: true }), fc.double({ min: NOW - 30 * 24 * HOUR, max: NOW + HOUR, noNaN: true }), (a, b) => {
        const r = dragRange(a, b, NOW);
        if (r === null) return;
        expect(width(r)).toBeGreaterThanOrEqual(MIN_RANGE_MS);
        expect(r.toMs).toBeLessThanOrEqual(NOW);
        expect(r.fromMs).toBeGreaterThanOrEqual(Math.round(Math.min(a, b)));
      }),
      { seed: seedOf("otel-sink-ui range drag"), numRuns: 300 },
    );
  });
});

describe("an absolute range", () => {
  it("reads two ISO times with a zone", () => {
    expect(absoluteRange("2026-12-05T14:00:00Z", "2026-12-05T15:00:00+00:00")).toStrictEqual({ tag: "ok", value: { fromMs: NOW - HOUR, toMs: NOW } });
  });

  it("reads the local time that it writes", () => {
    fc.assert(
      fc.property(fc.integer({ min: NOW - 365 * 24 * HOUR, max: NOW }), (ms) => {
        const second = Math.floor(ms / 1000) * 1000;
        expect(parseInstant(instantText(ms))).toBe(second);
      }),
      { seed: seedOf("otel-sink-ui range instant text"), numRuns: 300 },
    );
    expect(parseInstant("2026-12-05 14:30")).toBe(new Date(2026, 11, 5, 14, 30).getTime());
  });

  it("refuses a bad time and an end that is not after the start", () => {
    expect(absoluteRange("yesterday", "2026-12-05T15:00:00Z")).toStrictEqual({ tag: "err", error: { field: "from", message: "Type the start as YYYY-MM-DD HH:mm:ss" } });
    expect(absoluteRange("2026-12-05T14:00:00Z", "2026-02-30 10:00")).toMatchObject({ tag: "err", error: { field: "to" } });
    expect(absoluteRange("2026-12-05T15:00:00Z", "2026-12-05T14:00:00Z")).toStrictEqual({ tag: "err", error: { field: "to", message: "The end must be after the start" } });
    expect(parseInstant("1764946800000")).toBeNull();
  });
});
