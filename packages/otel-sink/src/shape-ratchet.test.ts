import { describe, expect, it } from "vitest";
import { type TraceShapeRun, traceShapeLosses, traceShapeRatchet } from "./shape-ratchet.ts";
import { TRACE_SHAPE_MEASURES, type TraceShapeReading } from "./shape.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 1);

/** The runs of one reading each day, from the oldest: the values of one measure of one service. */
const daily = (service: string, measure: string, values: readonly number[], first = 0): TraceShapeRun[] =>
  values.map((value, i) => ({ at: new Date(T0 + (first + i) * DAY).toISOString(), readings: [{ service, measure, value }] }));

/** The runs of the same days, with the readings of each run together. */
const merged = (...records: readonly TraceShapeRun[][]): TraceShapeRun[] => {
  const byAt = new Map<string, TraceShapeReading[]>();
  for (const run of records.flat()) byAt.set(run.at, [...(byAt.get(run.at) ?? []), ...run.readings]);
  return [...byAt].map(([at, readings]) => ({ at, readings }));
};

const stateOf = (runs: readonly TraceShapeRun[], service: string, measure: string) =>
  traceShapeRatchet(runs).find((verdict) => verdict.service === service && verdict.measure === measure)?.ratchet.state;

describe("traceShapeRatchet: the gain side", () => {
  it("moves the level of a share up after a fix, and holds the new share", () => {
    // The share of deep traces of a service: 0 for five days, then the child spans ship.
    const runs = daily("api", "deep.share", [0, 0, 0, 0, 0, 0.6, 0.61, 0.6, 0.62, 0.6]);
    const [verdict] = traceShapeRatchet(runs);
    expect(verdict).toMatchObject({ service: "api", measure: "deep.share", unit: "1", better: "higher", at: runs[9]!.at });
    expect(verdict!.ratchet.steps.map((step) => step.level)).toEqual([0, 0.6]);
    expect(verdict!.ratchet).toMatchObject({ state: "hold", level: 0.6 });
    expect(traceShapeLosses(traceShapeRatchet(runs))).toEqual([]);
  });

  it("moves the level of a share down when lower is better", () => {
    const runs = daily("site", "orphans.share", [0.85, 0.86, 0.84, 0.85, 0.85, 0.05, 0.05, 0.04, 0.05, 0.05]);
    const [verdict] = traceShapeRatchet(runs);
    expect(verdict!.better).toBe("lower");
    expect(verdict!.ratchet.level).toBeLessThan(0.1);
    expect(verdict!.ratchet.state).toBe("hold");
  });
});

describe("traceShapeRatchet: the loss side", () => {
  it("fails a share that falls back after a fix", () => {
    const runs = daily("api", "deep.share", [0, 0, 0, 0, 0, 0.6, 0.61, 0.6, 0.62, 0.6, 0.3]);
    const losses = traceShapeLosses(traceShapeRatchet(runs));
    expect(losses.map((verdict) => [verdict.service, verdict.measure, verdict.ratchet.value])).toEqual([["api", "deep.share", 0.3]]);
    expect(losses[0]!.ratchet.limit).toBeLessThan(0.6);
  });

  it("fails one token shape in the attributes, and the return of the orphans", () => {
    expect(stateOf(daily("api", "secrets.count", [0, 0, 0, 0, 0, 0]), "api", "secrets.count")).toBe("hold");
    expect(stateOf(daily("api", "secrets.count", [0, 0, 0, 0, 0, 1]), "api", "secrets.count")).toBe("loss");
    const back = daily("site", "orphans.share", [0.85, 0.86, 0.84, 0.85, 0.85, 0.05, 0.05, 0.04, 0.05, 0.05, 0.85]);
    expect(stateOf(back, "site", "orphans.share")).toBe("loss");
  });

  it("does not fail a change in the margin of a measure", () => {
    // The margin of a share is 0.01: a change of half a point is not a loss.
    const runs = daily("api", "conventions.share", [0.5, 0.5, 0.5, 0.5, 0.5, 0.495]);
    expect(stateOf(runs, "api", "conventions.share")).toBe("hold");
  });
});

describe("traceShapeRatchet: a service that stops its traces", () => {
  const steady = (count: number): number[] => Array.from({ length: count }, () => 0.6);
  // web sends traces each day for 10 days. api sends traces for 7 days, and then its exporter breaks.
  const web = daily("web", "deep.share", steady(10));
  const api = daily("api", "deep.share", steady(7));

  it("fails a service with no reading in the newest runs", () => {
    const verdicts = traceShapeRatchet(merged(api, web));
    const losses = traceShapeLosses(verdicts);
    expect(losses.map((verdict) => [verdict.service, verdict.measure])).toEqual([["api", "deep.share"]]);
    // The ratchet of api holds its level: only the silence fails it
    expect(losses[0]).toMatchObject({ at: api[6]!.at, silentRuns: 3, longestGap: 0, quiet: true, ratchet: { state: "hold", n: 7 } });
    expect(verdicts[1]).toMatchObject({ service: "web", silentRuns: 0, longestGap: 0, quiet: false });
    // The other side: the record to day 6, when api still sends traces
    expect(traceShapeLosses(traceShapeRatchet(merged(api, web.slice(0, 7))))).toEqual([]);
  });

  it("counts each run in the silence, also a run with no readings", () => {
    const empty: TraceShapeRun = { at: new Date(T0 + 7 * DAY).toISOString(), readings: [] };
    const verdicts = traceShapeRatchet([...merged(api, web.slice(0, 7)), empty]);
    expect(verdicts.map((verdict) => [verdict.service, verdict.silentRuns, verdict.quiet])).toEqual([
      ["api", 1, true],
      ["web", 1, true],
    ]);
    // Two runs with one time count as one run
    const twice = traceShapeRatchet([...merged(api, web.slice(0, 7)), { at: api[6]!.at, readings: [] }]);
    expect(twice.map((verdict) => verdict.silentRuns)).toEqual([0, 0]);
  });

  it("does not fail a silence that is not longer than a gap of the record", () => {
    // batch sends no traces on 2 days of each week, as a service with no load at the weekend
    const batch = [...daily("batch", "deep.share", steady(5)), ...daily("batch", "deep.share", steady(5), 7)];
    const all = daily("web", "deep.share", steady(15));
    expect(traceShapeLosses(traceShapeRatchet(merged(batch, all.slice(0, 14))))).toEqual([]);
    expect(traceShapeRatchet(merged(batch, all.slice(0, 14)))[0]).toMatchObject({ service: "batch", silentRuns: 2, longestGap: 2, quiet: false });
    // The third day with no reading is longer than each gap of the record
    const losses = traceShapeLosses(traceShapeRatchet(merged(batch, all)));
    expect(losses.map((verdict) => [verdict.service, verdict.measure])).toEqual([["batch", "deep.share"]]);
    expect(losses[0]).toMatchObject({ silentRuns: 3, longestGap: 2, quiet: true });
  });

  it("does not fail the silence of a series with too few readings for a level", () => {
    const short = daily("short", "deep.share", steady(3));
    expect(traceShapeLosses(traceShapeRatchet(merged(short, web)))).toEqual([]);
    expect(traceShapeRatchet(merged(short, web))[0]).toMatchObject({ service: "short", silentRuns: 7, quiet: false, ratchet: { state: "too-few" } });
  });
});

describe("traceShapeRatchet: the record", () => {
  it("gives too-few for a short record, and no loss for it", () => {
    const runs = daily("new", "deep.share", [0.5, 0.1, 0]);
    expect(stateOf(runs, "new", "deep.share")).toBe("too-few");
    expect(traceShapeLosses(traceShapeRatchet(runs))).toEqual([]);
  });

  it("reads the runs in the order of their times, and skips a run with no reading of a service", () => {
    const api = daily("api", "deep.share", [0, 0, 0, 0, 0, 0.6, 0.6, 0.6]);
    const web = daily("web", "deep.share", [0.2, 0.2, 0.2, 0.2, 0.2], 3);
    const runs = merged(api, web).reverse();
    const verdicts = traceShapeRatchet(runs);
    expect(verdicts.map((verdict) => [verdict.service, verdict.ratchet.n, verdict.ratchet.state])).toEqual([
      ["api", 8, "hold"],
      ["web", 5, "hold"],
    ]);
    expect(verdicts[0]!.ratchet.level).toBe(0.6);
    expect(verdicts[1]!.at).toBe(web[4]!.at);
  });

  it("gives the services in the order of their names and the measures in the order of the catalog", () => {
    const measures = TRACE_SHAPE_MEASURES.map((measure) => measure.id);
    const runs = merged(...[...measures].reverse().flatMap((measure) => [daily("b", measure, [1, 1, 1, 1, 1]), daily("a", measure, [1, 1, 1, 1, 1])]));
    const order = traceShapeRatchet(runs).map((verdict) => [verdict.service, verdict.measure]);
    expect(order).toEqual([...measures.map((measure) => ["a", measure]), ...measures.map((measure) => ["b", measure])]);
  });

  it("takes the options of the ratchet, and gives no ratchet to a measure out of the catalog", () => {
    const runs = daily("api", "deep.share", [0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 0.3]);
    expect(stateOf(runs, "api", "deep.share")).toBe("loss");
    expect(traceShapeRatchet(runs, TRACE_SHAPE_MEASURES, { recent: 3 })[0]!.ratchet.state).toBe("hold");
    expect(traceShapeRatchet(daily("api", "old.measure", [1, 1, 1, 1, 1]))).toEqual([]);
  });

  it("refuses a time that does not parse and two readings of one measure in a run", () => {
    expect(() => traceShapeRatchet([{ at: "yesterday", readings: [] }])).toThrow(/run 0 has the time "yesterday"/);
    const twice: TraceShapeRun = {
      at: new Date(T0).toISOString(),
      readings: [
        { service: "api", measure: "deep.share", value: 0.1 },
        { service: "api", measure: "deep.share", value: 0.2 },
      ],
    };
    expect(() => traceShapeRatchet([twice])).toThrow(/two readings of deep.share for api/);
  });
});
