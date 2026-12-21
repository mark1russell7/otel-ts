import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { traces } from "./fixtures.test-util.ts";
import { spanRows } from "./otlp.ts";
import { budget, FAST_BURN, SLOW_BURN, type BudgetView, type Slo } from "./slo.ts";
import { crossingKey, sloCrossings, type CrossingState } from "./slo-crossing.ts";
import { openStore } from "./store.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const NOW = Date.UTC(2026, 11, 2, 16);

/** An SLO of the spans of the service `api`: 99 percent of the spans have no error over one day */
const API: Slo = { id: "api-spans", service: "api", objective: 0.99, windowMs: 24 * HOUR, indicator: { kind: "spans" } };

/**
 * The fixture: one span each 10 s from `fromMs` to `toMs`. In the range of `bad`, each fifth span has an error.
 * Thus the bad share in that range is 0.2, a burn rate of 20 for the objective 0.99.
 */
const spansOf = (fromMs: number, toMs: number, bad?: { fromMs: number; toMs: number }) =>
  Array.from({ length: Math.floor((toMs - fromMs) / (10 * SECOND)) }, (_, i) => {
    const startMs = fromMs + i * 10 * SECOND;
    const inBad = bad !== undefined && startMs >= bad.fromMs && startMs < bad.toMs;
    return { trace: Math.floor(startMs / SECOND), span: 1, startMs, durationMs: 5, error: inBad && i % 5 === 0 };
  });

/** A budget answer with the given burn rates, for the unit tests of the rule */
const viewOf = (burn: { readonly [window: string]: number | null }, id = "slo"): BudgetView => ({
  id,
  service: "api",
  objective: 0.999,
  windowMs: 7 * 24 * HOUR,
  unit: "spans",
  bad: 0,
  total: 1,
  complete: true,
  good: 1,
  spent: 0.5,
  burn,
  fastBurn: false,
  slowBurn: false,
});

/** The burn rates of the fast alert only: the slow windows have no measure */
const fast = (long: number | null, short: number | null): BudgetView => viewOf({ "1h": long, "5m": short, "6h": null, "30m": null });

describe("one SLO event from a fixture query", () => {
  it("gives one fast-burn crossing with its evidence, no second one, and a stop when the errors end", () => {
    const store = openStore(":memory:");
    try {
      // Six hours of spans. The last hour has errors: a fast burn, but not a slow burn on the 6 h window.
      store.insert({ spans: spanRows(traces(spansOf(NOW - 6 * HOUR, NOW, { fromMs: NOW - HOUR, toMs: NOW }))) });
      const view = budget(store.db, API, NOW);
      expect(view.fastBurn).toBe(true);
      expect(view.slowBurn).toBe(false);

      const first = sloCrossings({}, [view], NOW);
      expect(first.crossings).toHaveLength(1);
      const [crossing] = first.crossings;
      expect(crossing).toMatchObject({
        query: { kind: "slo", slo: "api-spans", service: "api", alert: "fast" },
        direction: "up",
        timeMs: NOW,
        threshold: FAST_BURN,
        long: { name: "1h", ms: HOUR },
        short: { name: "5m", ms: 5 * MINUTE },
        sample: { objective: 0.99, windowMs: 24 * HOUR, burn: view.burn },
      });
      expect(crossing?.value).toBeCloseTo(20, 6);
      expect(crossing?.clearBelow).toBeCloseTo(FAST_BURN * 0.9, 9);
      expect(first.state).toEqual({ [crossingKey("api-spans", "fast")]: true });
      // The evidence is JSON data, so an event can carry it
      expect(JSON.parse(JSON.stringify(crossing))).toEqual(crossing);

      // The same answer at the next tick gives no second event
      expect(sloCrossings(first.state, [budget(store.db, API, NOW)], NOW + MINUTE).crossings).toEqual([]);

      // Ten minutes with no errors: the 5 min window has no bad span, and the alert stops
      store.insert({ spans: spanRows(traces(spansOf(NOW, NOW + 10 * MINUTE))) });
      const later = sloCrossings(first.state, [budget(store.db, API, NOW + 10 * MINUTE)], NOW + 10 * MINUTE);
      expect(later.crossings.map((one) => [one.query.alert, one.direction, one.value])).toEqual([["fast", "down", 0]]);
      expect(later.state).toEqual({ [crossingKey("api-spans", "fast")]: false });
    } finally {
      store.close();
    }
  });
});

describe("the rule of a crossing", () => {
  it("starts an alert only when both windows are at the threshold", () => {
    expect(sloCrossings({}, [fast(FAST_BURN, FAST_BURN - 0.01)], NOW).crossings).toEqual([]);
    expect(sloCrossings({}, [fast(FAST_BURN - 0.01, 100)], NOW).crossings).toEqual([]);
    expect(sloCrossings({}, [fast(FAST_BURN, FAST_BURN)], NOW).crossings.map((one) => one.direction)).toEqual(["up"]);
  });

  it("keeps an alert on in the band of the hysteresis, and stops it below the band", () => {
    const on: CrossingState = { [crossingKey("slo", "fast")]: true };
    expect(sloCrossings(on, [fast(FAST_BURN * 0.95, FAST_BURN * 0.91)], NOW).crossings).toEqual([]);
    expect(sloCrossings(on, [fast(FAST_BURN * 0.95, FAST_BURN * 0.89)], NOW).crossings.map((one) => one.direction)).toEqual(["down"]);
    // With no hysteresis, the alert stops at once below the threshold
    expect(sloCrossings(on, [fast(FAST_BURN * 0.95, FAST_BURN)], NOW, { hysteresis: 0 }).crossings.map((one) => one.direction)).toEqual(["down"]);
  });

  it("changes no state for a window with no measure", () => {
    const on: CrossingState = { [crossingKey("slo", "fast")]: true };
    expect(sloCrossings(on, [fast(null, 0)], NOW)).toEqual({ state: on, crossings: [] });
    expect(sloCrossings({}, [fast(100, null)], NOW)).toEqual({ state: {}, crossings: [] });
  });

  it("reads the slow alert on its own windows, and keeps the state of an SLO that is not in the answer", () => {
    const other: CrossingState = { [crossingKey("gone", "fast")]: true };
    const tick = sloCrossings(other, [viewOf({ "1h": 0, "5m": 0, "6h": SLOW_BURN, "30m": SLOW_BURN * 2 })], NOW);
    expect(tick.crossings.map((one) => [one.query.alert, one.direction, one.long.name, one.short.name])).toEqual([["slow", "up", "6h", "30m"]]);
    expect(tick.state).toEqual({ ...other, [crossingKey("slo", "slow")]: true });
  });

  it.each([-0.1, 1, Number.NaN])("refuses the hysteresis %s", (hysteresis) => {
    expect(() => sloCrossings({}, [], NOW, { hysteresis })).toThrow(RangeError);
  });

  it("gives crossings that alternate up and down, that end in the state, and none for a repeat (property)", () => {
    const burn = fc.oneof(fc.constant(null), fc.double({ min: 0, max: 40, noNaN: true }));
    fc.assert(
      fc.property(fc.array(fc.tuple(burn, burn), { maxLength: 40 }), fc.double({ min: 0, max: 0.5, noNaN: true }), (ticks, hysteresis) => {
        let state: CrossingState = {};
        const directions: string[] = [];
        for (const [index, [long, short]] of ticks.entries()) {
          const view = fast(long, short);
          const tick = sloCrossings(state, [view], NOW + index * MINUTE, { hysteresis });
          directions.push(...tick.crossings.map((one) => one.direction));
          // A repeat of the same answer gives no crossing
          if (sloCrossings(tick.state, [view], NOW + index * MINUTE, { hysteresis }).crossings.length !== 0) return false;
          state = tick.state;
        }
        const alternates = directions.every((direction, i) => direction === (i % 2 === 0 ? "up" : "down"));
        return alternates && (state[crossingKey("slo", "fast")] === true) === (directions.length % 2 === 1);
      }),
      { seed: seedOf("otel-sink sloCrossings: alternate crossings"), numRuns: 300 },
    );
  });
});
