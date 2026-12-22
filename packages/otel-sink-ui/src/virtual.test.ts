import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LOAD_MARGIN, nearEnd, OVERSCAN, rowOffsets, virtualWindow } from "./virtual.ts";

const runs = (name: string): { readonly seed: number; readonly numRuns: number } => ({ seed: seedOf(`otel-sink-ui: ${name}`), numRuns: 300 });

/** Rows with their heights, a scroll place and a viewport */
const anyList = fc.record({
  heights: fc.array(fc.integer({ min: 1, max: 400 }), { maxLength: 300 }),
  scroll: fc.double({ min: -1000, max: 200_000, noNaN: true }),
  viewport: fc.integer({ min: 0, max: 2000 }),
  overscan: fc.integer({ min: 0, max: 20 }),
});

describe("the window of a virtual list", () => {
  it("gives the offsets of the rows: the top of each row and the height of all the rows", () => {
    expect([...rowOffsets(3, (i) => [10, 20, 5][i] ?? 0)]).toEqual([0, 10, 30, 35]);
    expect([...rowOffsets(2, (i) => (i === 0 ? Number.NaN : -4))]).toEqual([0, 0, 0]);
    expect([...rowOffsets(0, () => 10)]).toEqual([0]);
  });

  it("renders the rows of the viewport and the overscan, and gives the space above and below them as padding", () => {
    const offsets = rowOffsets(50_000, () => 29);
    expect(virtualWindow(offsets, 0, 800)).toEqual({ start: 0, end: 28 + OVERSCAN, before: 0, after: 29 * (50_000 - 28 - OVERSCAN), total: 29 * 50_000 });
    const middle = virtualWindow(offsets, 29 * 25_000, 290);
    expect(middle.start).toBe(25_000 - OVERSCAN);
    expect(middle.end).toBe(25_011 + OVERSCAN);
    // A scroll place after the end shows the last rows.
    const last = virtualWindow(offsets, 1e12, 290);
    expect(last.end).toBe(50_000);
    expect(last.after).toBe(0);
    expect(virtualWindow(rowOffsets(0, () => 29), 100, 800)).toEqual({ start: 0, end: 0, before: 0, after: 0, total: 0 });
  });

  it("asks for the next page only near the end of the rows", () => {
    const offsets = rowOffsets(1000, () => 29);
    expect(nearEnd(virtualWindow(offsets, 0, 800), 1000)).toBe(false);
    expect(nearEnd(virtualWindow(offsets, 29 * 1000, 800), 1000)).toBe(true);
    // The window ends at the row 949 here, one row before the margin of the end.
    expect(nearEnd(virtualWindow(offsets, 29 * (1000 - LOAD_MARGIN - 28 - OVERSCAN - 1), 800), 1000)).toBe(false);
    expect(nearEnd(virtualWindow(offsets, 29 * (1000 - LOAD_MARGIN - 27), 800), 1000)).toBe(true);
    expect(nearEnd(virtualWindow(rowOffsets(0, () => 29), 0, 800), 0)).toBe(false);
  });

  it("covers the viewport with rendered rows, and the padding and the rows give the height of all the rows", () => {
    fc.assert(
      fc.property(anyList, ({ heights, scroll, viewport, overscan }) => {
        const offsets = rowOffsets(heights.length, (i) => heights[i] ?? 0);
        const shown = virtualWindow(offsets, scroll, viewport, overscan);
        const rendered = heights.slice(shown.start, shown.end).reduce((sum, height) => sum + height, 0);
        expect(shown.before + rendered + shown.after).toBe(shown.total);
        expect(shown.total).toBe(heights.reduce((sum, height) => sum + height, 0));
        if (heights.length === 0) return;
        expect(shown.start).toBeLessThan(shown.end);
        // The rendered rows reach from the top of the viewport to its bottom, or to the end of the rows.
        const top = Math.min(Math.max(0, scroll), Math.max(0, shown.total - viewport));
        expect(shown.before).toBeLessThanOrEqual(top);
        expect(shown.total - shown.after).toBeGreaterThanOrEqual(Math.min(shown.total, top + viewport));
        // The window has at most the rows of the viewport, one row more at each edge, and the overscan.
        const fit = heights.filter((_, i) => (offsets[i + 1] ?? 0) > top && (offsets[i] ?? 0) <= top + viewport).length;
        expect(shown.end - shown.start).toBeLessThanOrEqual(fit + 1 + 2 * overscan);
      }),
      runs("the window of a virtual list covers the viewport"),
    );
  });
});
