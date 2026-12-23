import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { exemplarCountText, exemplarMarks, exemplarParams, exemplarText, markPlace, readExemplars, thinMarks, type ExemplarMark } from "./exemplars.ts";
import { rangeOf } from "./model.ts";
import { sampleQuery } from "./sample.ts";
import { readTrace } from "./traces.ts";
import { unitValueText } from "./units.ts";

const NOW = Date.UTC(2026, 11, 21, 12);
const T1 = "0af7651916cd43dd8448eb211c80319c";
const T2 = "4bf92f3577b34da6a3ce929d0e0e4736";

describe("the exemplars of a chart", () => {
  it("asks for the exemplars of the query of the chart, with no step", () => {
    expect(exemplarParams({ range: rangeOf("1h", NOW), query: " up ", service: "api", stepMs: 60_000 })).toEqual({ query: "up", since: NOW - 3_600_000, until: NOW, limit: 100, service: "api" });
  });

  it("decodes the answer of the sink, and skips an exemplar with no place or no trace", () => {
    const answer = {
      kind: "exemplars",
      truncated: true,
      series: [
        {
          labels: { __name__: "duration_bucket", le: "1", service: "api", level: 3 },
          exemplars: [
            { timeMs: NOW - 1000, value: 0.9, traceId: T2.toUpperCase(), spanId: "00f067aa0ba902b7", attributes: {} },
            { timeMs: NOW - 2000, value: 0.5, traceId: T1, spanId: null, attributes: {} },
            { timeMs: NOW, value: null, traceId: T1 },
            { timeMs: NOW, value: 1, traceId: "not hex" },
            { value: 1, traceId: T1 },
          ],
        },
        { exemplars: [] },
      ],
    };
    expect(readExemplars(answer)).toEqual({
      truncated: true,
      series: [
        {
          labels: { __name__: "duration_bucket", le: "1", service: "api" },
          exemplars: [
            { timeMs: NOW - 2000, value: 0.5, traceId: T1 },
            { timeMs: NOW - 1000, value: 0.9, traceId: T2, spanId: "00f067aa0ba902b7" },
          ],
        },
      ],
    });
    expect(readExemplars([])).toEqual({ series: [], truncated: false });
    expect(readExemplars({ problems: ["x"] })).toEqual({ series: [], truncated: false });
  });

  it("gives each mark the chart series whose labels the exemplar has, and one mark for one exemplar of two series", () => {
    const chart = [
      { labels: { service: "web" }, points: [] },
      { labels: { service: "api" }, points: [] },
    ];
    const one = { timeMs: NOW - 1000, value: 2, traceId: T1 };
    const marks = exemplarMarks(chart, {
      truncated: false,
      series: [
        { labels: { __name__: "q", service: "api" }, exemplars: [{ timeMs: NOW - 500, value: 1, traceId: T2 }, one] },
        { labels: { __name__: "q", service: "db" }, exemplars: [{ timeMs: NOW - 3000, value: 3, traceId: T2 }] },
        // The `_count` and the `_sum` of a histogram can give the same exemplar.
        { labels: { __name__: "q_sum", service: "api" }, exemplars: [one] },
      ],
    });
    expect(marks.map((m) => [m.timeMs, m.series])).toEqual([
      [NOW - 3000, -1],
      [NOW - 1000, 1],
      [NOW - 500, 1],
    ]);
    // A series with no labels, for example `sum(q)`, takes each exemplar.
    expect(exemplarMarks([{ labels: {}, points: [] }], { truncated: false, series: [{ labels: { service: "db" }, exemplars: [one] }] })[0]?.series).toBe(0);
  });

  it("tells a mark and the count in words", () => {
    const mark: ExemplarMark = { timeMs: NOW, value: 0.25, traceId: T1, spanId: "00f067aa0ba902b7", series: 0, labels: {} };
    expect(exemplarText(mark, "s", undefined)).toMatch(/^Exemplar at [\d:.]+: 0\.25 s\. trace /);
    expect(exemplarText(mark, "s", '{service="api"}', undefined, unitValueText)).toMatch(new RegExp(`^Exemplar at \\d\\d:\\d\\d:\\d\\d\\.000: 250 ms\\. series \\{service="api"\\}\\. trace ${T1}, span 00f067aa0ba902b7\\. Click to open the trace\\.$`));
    expect(exemplarText({ ...mark, spanId: undefined as never, series: -1 }, undefined, undefined)).toMatch(/: 0\.25\. trace [0-9a-f]{32}\. Click/);
    expect([exemplarCountText(1, false), exemplarCountText(3, true)]).toEqual(["1 exemplar", "3 exemplars (the sink cut the list)"]);
  });

  it("places a mark only in the plot box", () => {
    expect(markPlace(10, 20, 100, 50)).toEqual({ x: 10, y: 20 });
    expect([markPlace(-1, 20, 100, 50), markPlace(10, 51, 100, 50), markPlace(Number.NEGATIVE_INFINITY, 0, 100, 50), markPlace(Number.NaN, 0, 100, 50)]).toEqual([undefined, undefined, undefined, undefined]);
  });

  const markArb = fc
    .record({ timeMs: fc.integer({ min: 0, max: 1000 }), value: fc.double({ min: -1e6, max: 1e6, noNaN: true }) })
    .map((m): ExemplarMark => ({ ...m, traceId: T1, series: 0, labels: {} }));

  for (const seed of seedsFrom(process.env["SEED"], [seedOf("sink-ui-thin-marks")]))
    it(`thins the marks to at most the cap, in their order, with the largest value kept (seed ${seed})`, () => {
      fc.assert(
        fc.property(fc.array(markArb, { maxLength: 300 }).map((all) => all.toSorted((a, b) => a.timeMs - b.timeMs)), fc.integer({ min: 0, max: 80 }), (all, max) => {
          const kept = thinMarks(all, max);
          const index = kept.map((m) => all.indexOf(m));
          const top = Math.max(...all.map((m) => m.value));
          return (
            (all.length <= max ? kept.length === all.length : kept.length <= max) &&
            index.every((i, k) => i >= 0 && (k === 0 || i > (index[k - 1] ?? -1))) &&
            (all.length === 0 || max === 0 || kept.some((m) => m.value === top))
          );
        }),
        { seed, numRuns: 200 },
      );
    });
});

describe("the sample route of the exemplars", () => {
  it("gives exemplars of the sample metrics that open sample traces, and refuses what the sample PromQL refuses", async () => {
    const sample = sampleQuery(NOW);
    const answer = readExemplars(await sample("exemplars", exemplarParams({ range: rangeOf("1h", NOW), query: 'nodejs_eventloop_delay_max{service="checkout"}' })));
    expect(answer.series.map((s) => s.labels)).toEqual([{ __name__: "nodejs.eventloop.delay.max", service: "checkout" }]);
    expect(answer.series[0]?.exemplars).toHaveLength(15);
    const first = answer.series[0]?.exemplars[0];
    const trace = readTrace(await sample("trace", { id: first?.traceId ?? "" }));
    expect(trace.spans.find((s) => s.spanId === first?.spanId)?.parentId).toBeNull();
    await expect(sample("exemplars", { query: "topk(1, up)" })).rejects.toMatchObject({ problems: [expect.stringContaining("The demo has no sink")] });
  });
});
