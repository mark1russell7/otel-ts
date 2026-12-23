import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  binsOf,
  callGraphOf,
  cellsOf,
  extentOf,
  inlineOf,
  markdownBlocks,
  NODES_MAX,
  panelSeriesName,
  reduceSeries,
  runsOf,
  scaleShare,
  slicesOf,
  SLICES_MAX,
  stateOf,
  stepOf,
  thresholdLevel,
  thresholdsOf,
  valueNamesOf,
  xySeries,
} from "./panel-data.ts";
import { safeUrl } from "./data-links.ts";
import type { SeriesPoint } from "./model.ts";

/** Points in the order of time, with distinct times */
const pointsArb = fc
  .uniqueArray(fc.integer({ min: 0, max: 100_000 }), { maxLength: 40 })
  .chain((times) => fc.tuple(...times.sort((a, b) => a - b).map((timeMs) => fc.double({ min: -1e6, max: 1e6, noNaN: true }).map((value): SeriesPoint => ({ timeMs, value })))));

const LEVELS = thresholdsOf({
  thresholds: [
    { value: 10, level: "bad" },
    { value: 0, level: "ok" },
    { value: 5, level: "warn" },
    { value: "x", level: "warn" },
    { value: 3, level: "nope" },
  ],
});

describe("the data of the panel types", () => {
  it("reads the thresholds in order and skips a bad step", () => {
    expect(LEVELS).toEqual([
      { value: 0, level: "ok" },
      { value: 5, level: "warn" },
      { value: 10, level: "bad" },
    ]);
    expect([-1, 0, 4.9, 5, 9, 10, 1e9].map((v) => thresholdLevel(v, LEVELS))).toEqual(["ok", "ok", "ok", "warn", "warn", "bad", "bad"]);
    expect(thresholdLevel(3, [])).toBeUndefined();
  });

  it("gives a value name before the level of the thresholds", () => {
    const names = valueNamesOf({ mappings: [{ value: 0, text: "Down", level: "bad" }, { value: 1, text: "Up" }, { text: "no value" }] });
    expect(stateOf(0, names, LEVELS)).toEqual({ name: "Down", level: "bad" });
    expect(stateOf(1, names, LEVELS)).toEqual({ name: "Up", level: "ok" });
    expect(stateOf(7, names, LEVELS)).toEqual({ name: undefined, level: "warn" });
  });

  it("reduces a series to its last, mean, largest, smallest value or its sum", () => {
    const points = [3, 1, 2].map((value, i) => ({ timeMs: i, value }));
    expect(["last", "mean", "max", "min", "sum"].map((r) => reduceSeries(points, r as "last"))).toEqual([2, 2, 3, 1, 6]);
    expect(reduceSeries([], "max")).toBeUndefined();
  });

  it("counts each finite value in one bin", () => {
    fc.assert(
      fc.property(fc.array(fc.oneof(fc.double({ min: -1e9, max: 1e9, noNaN: true }), fc.constant(Number.NaN))), fc.integer({ min: 1, max: 50 }), (values, count) => {
        const bins = binsOf(values, count);
        const finite = values.filter(Number.isFinite);
        expect(bins.reduce((sum, b) => sum + b.count, 0)).toBe(finite.length);
        expect(bins.length).toBeLessThanOrEqual(count);
        for (const [i, bin] of bins.entries()) {
          expect(bin.to).toBeGreaterThanOrEqual(bin.from);
          if (i > 0) expect(bin.from).toBeCloseTo(bins[i - 1]?.to ?? 0, 6);
        }
      }),
      { seed: seedOf("otel-sink-ui panel bins"), numRuns: 300 },
    );
  });

  it("gives pie slices whose shares sum to 1, the largest first, with Other after the most slices", () => {
    fc.assert(
      fc.property(fc.array(fc.record({ name: fc.string({ maxLength: 4 }), value: fc.double({ min: -10, max: 1e6, noNaN: true }) }), { maxLength: 30 }), (parts) => {
        const slices = slicesOf(parts);
        const positive = parts.filter((p) => p.value > 0);
        if (positive.length === 0) {
          expect(slices).toEqual([]);
          return;
        }
        expect(slices.reduce((sum, s) => sum + s.share, 0)).toBeCloseTo(1, 9);
        expect(slices.length).toBeLessThanOrEqual(SLICES_MAX + 1);
        const own = slices.filter((s) => !s.other);
        for (let i = 1; i < own.length; i += 1) expect(own[i - 1]?.value ?? 0).toBeGreaterThanOrEqual(own[i]?.value ?? 0);
        expect(slices.filter((s) => s.other).length).toBe(positive.length > SLICES_MAX + 1 ? 1 : 0);
      }),
      { seed: seedOf("otel-sink-ui panel slices"), numRuns: 300 },
    );
  });

  it("gives state spans in the order of time with no overlap, one span start for each change of state", () => {
    fc.assert(
      fc.property(pointsArb, (points) => {
        const state = (value: number): { name: undefined; level: "ok" | "warn" | "bad" | undefined } => ({ name: undefined, level: thresholdLevel(value, LEVELS) });
        const runs = runsOf(points, state);
        for (let i = 1; i < runs.length; i += 1) expect(runs[i]?.fromMs ?? 0).toBeGreaterThanOrEqual(runs[i - 1]?.toMs ?? 0);
        for (const run of runs) expect(run.toMs).toBeGreaterThan(run.fromMs);
        // Each point is in a span with its own state.
        for (const point of points) {
          const run = runs.find((r) => r.fromMs <= point.timeMs && point.timeMs < r.toMs);
          expect(run?.level).toBe(state(point.value).level);
        }
      }),
      { seed: seedOf("otel-sink-ui panel runs"), numRuns: 300 },
    );
  });

  it("puts each point of the range into one of at most the given count of cells", () => {
    fc.assert(
      fc.property(pointsArb, fc.integer({ min: 1, max: 60 }), (points, columns) => {
        const cells = cellsOf(points, 0, 100_000, columns);
        expect(cells.length).toBeLessThanOrEqual(Math.min(columns, points.length));
        for (let i = 1; i < cells.length; i += 1) expect(cells[i]?.fromMs ?? 0).toBeGreaterThanOrEqual(cells[i - 1]?.toMs ?? 0);
        // The value of a cell is the value of the last point in it.
        for (const cell of cells) {
          const inside = points.filter((p) => p.timeMs >= cell.fromMs && (p.timeMs < cell.toMs || (p.timeMs === 100_000 && cell.toMs >= 100_000)));
          expect(inside.at(-1)?.value).toBe(cell.value);
        }
      }),
      { seed: seedOf("otel-sink-ui panel cells"), numRuns: 300 },
    );
  });

  it("keeps a share of the scale from 0 to 1", () => {
    fc.assert(
      fc.property(fc.double({ noNaN: true }), fc.double({ noNaN: true }), fc.double({ noNaN: true }), (v, a, b) => {
        const share = scaleShare(v, Math.min(a, b), Math.max(a, b));
        expect(share).toBeGreaterThanOrEqual(0);
        expect(share).toBeLessThanOrEqual(1);
      }),
      { seed: seedOf("otel-sink-ui panel scale"), numRuns: 300 },
    );
  });

  it("names a series by the values of its labels, with no metric name", () => {
    expect(panelSeriesName({ __name__: "up", service: "api" })).toBe("api");
    expect(panelSeriesName({ __name__: "up" })).toBe("up");
    expect(panelSeriesName({})).toBe("value");
    expect(panelSeriesName({ b: "2", a: "1", __name__: "up" })).toBe("1, 2");
  });

  it("pairs each series with the first series at the same times", () => {
    const at = (values: readonly number[]): SeriesPoint[] => values.map((value, i) => ({ timeMs: i * 10, value }));
    const xy = xySeries([
      { labels: { s: "x" }, points: at([1, 2, 3]) },
      { labels: { s: "y" }, points: [...at([5, 6]), { timeMs: 99, value: 7 }] },
    ]);
    expect(xy).toEqual([{ name: "y", pairs: [[1, 5], [2, 6]] }]);
  });

  it("joins the series with the same caller and called service into one edge, and keeps the busiest nodes", () => {
    const edge = (client: string, server: string, value: number) => ({ labels: { client, server }, points: [{ timeMs: 0, value }] });
    const graph = callGraphOf([edge("a", "b", 1), edge("a", "b", 2), edge("b", "c", 4), { labels: { other: "x" }, points: [{ timeMs: 0, value: 9 }] }], "client", "server", "last");
    expect(graph.edges).toEqual([{ from: "a", to: "b", value: 3 }, { from: "b", to: "c", value: 4 }]);
    expect(graph.nodes).toEqual([{ id: "b", total: 7 }, { id: "c", total: 4 }, { id: "a", total: 3 }]);
    const many = Array.from({ length: 40 }, (_, i) => edge(`n${i}`, "hub", i + 1));
    const big = callGraphOf(many, "client", "server", "last");
    expect(big.nodes.length).toBe(NODES_MAX);
    for (const e of big.edges) expect(big.nodes.some((n) => n.id === e.from) && big.nodes.some((n) => n.id === e.to)).toBe(true);
  });

  it("reads a small part of Markdown, and keeps only a safe link", () => {
    const blocks = markdownBlocks("# Title\n\nSome **bold** and `code` with [a link](https://x.org) and [bad](javascript:alert(1)).\n\n- one\n- two\n\n```\nraw <b>\n```");
    expect(blocks).toEqual([
      { type: "heading", level: 1, parts: [{ text: "Title" }] },
      {
        type: "paragraph",
        parts: [
          { text: "Some " },
          { text: "bold", strong: true },
          { text: " and " },
          { text: "code", code: true },
          { text: " with " },
          { text: "a link", href: "https://x.org/" },
          { text: " and " },
          { text: "bad" },
          { text: ")." },
        ],
      },
      { type: "list", ordered: false, items: [[{ text: "one" }], [{ text: "two" }]] },
      { type: "code", text: "raw <b>" },
    ]);
  });

  it("reads a long line with many open links in a time that grows with the length, not with its square", () => {
    // Each `[` starts a link that never closes. A rule with no bound reads to the end of the line from each of them, so
    // its time grows with the square of the length: about 0.7 s for 20000 repeats and 7 s for 60000. With the bounds,
    // 60000 repeats take about 0.2 s.
    for (const repeats of [20_000, 60_000]) {
      const line = "[\\](" + "[!](!".repeat(repeats);
      const start = performance.now();
      const parts = inlineOf(line);
      expect(performance.now() - start, `${repeats} repeats`).toBeLessThan(2_000);
      expect(parts.map((p) => p.text).join("")).toBe(line);
    }
  }, 30_000);

  it("takes the address of a link from `safeUrl`, the one check of the package", () => {
    const addresses = ["https://x.org/a?b=1", "HTTP://X.org", "/d/api?x=1", "#top", "?tab=logs", "mailto:ops@example.test", "javascript:alert", "JavaScript:alert", "\u0001javascript:x", "data:text/html,x", "vbscript:x", "https://"];
    for (const address of addresses) {
      const href = safeUrl(address);
      expect(inlineOf(`[text](${address})`), JSON.stringify(address)).toEqual([href === undefined ? { text: "text" } : { text: "text", href }]);
    }
    expect(inlineOf("[mail](mailto:ops@example.test) [bad](javascript:x)")).toEqual([{ text: "mail", href: "mailto:ops@example.test" }, { text: " " }, { text: "bad" }]);
  });

  it("keeps a link, a bold text and a code text at the longest length that the rule reads", () => {
    const text = "a".repeat(500);
    const href = `https://x.org/${"p".repeat(2048 - 14)}`;
    expect(inlineOf(`**${text}** [${text}](${href}) \`${text}\``)).toEqual([
      { text, strong: true },
      { text: " " },
      { text, href },
      { text: " " },
      { text, code: true },
    ]);
  });
});

describe("the data of a large series", () => {
  // A spread of 200000 values into Math.min or Math.max passes the limit of the stack of some engines.
  const COUNT = 200_000;
  const big: SeriesPoint[] = Array.from({ length: COUNT }, (_, i) => ({ timeMs: i * 1_000, value: (i * 7919) % COUNT }));
  const values = big.map((p) => p.value);

  it("reduces 200000 points to their largest and smallest value", () => {
    expect(reduceSeries(big, "max")).toBe(COUNT - 1);
    expect(reduceSeries(big, "min")).toBe(0);
  });

  it("puts 200000 values into bins", () => {
    const bins = binsOf(values, 10);
    expect(bins.reduce((sum, b) => sum + b.count, 0)).toBe(COUNT);
    expect(bins[0]?.from).toBe(0);
    expect(bins.at(-1)?.to).toBe(COUNT - 1);
  });

  it("gives the smallest and the largest of 200000 values, and undefined with no value", () => {
    expect(extentOf(values)).toEqual({ low: 0, high: COUNT - 1 });
    expect(extentOf([])).toBeUndefined();
  });

  it("agrees with Math.min and Math.max on short lists", () => {
    fc.assert(
      fc.property(fc.array(fc.double({ noNaN: true }), { minLength: 1, maxLength: 50 }), (list) => {
        expect(extentOf(list)).toEqual({ low: Math.min(...list), high: Math.max(...list) });
      }),
      { seed: seedOf("otel-sink-ui panel extent"), numRuns: 300 },
    );
  });
});

describe("the step of a series", () => {
  const at = (times: readonly number[]): SeriesPoint[] => times.map((timeMs) => ({ timeMs, value: 0 }));

  it("is the median gap between two points", () => {
    expect(stepOf(at([0, 10, 20, 50]))).toBe(10);
    // Two middle gaps (10 and 30) give their midpoint.
    expect(stepOf(at([0, 10, 20, 50, 100]))).toBe(20);
    expect(stepOf(at([0]))).toBe(0);
    expect(stepOf(at([5, 5]))).toBe(0);
  });
});
