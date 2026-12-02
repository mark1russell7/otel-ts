import { random } from "@mark1russell7/rigor-generators";
import { localDev } from "@mark1russell7/service";
import { describe, expect, it } from "vitest";
import { logs, traces, type LogSpec } from "./fixtures.test-util.ts";
import { declare } from "./index.ts";
import { logRows, spanRows } from "./otlp.ts";
import { DEFAULT_RETENTION, type RetentionRules } from "./retention.ts";
import { budget, downTime, FAST_BURN, sloProblems, sloOf, type Flip, type Slo } from "./slo.ts";
import { openStore } from "./store.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 2, 16);
const FLIP = "alerts.uptime.flip";

/** The alerts SLO of O-slo: some copy can send 0.999 over each 7 days, from the flips of the joint check */
const JOINT: Slo = {
  id: "alerts-joint",
  service: "api",
  objective: 0.999,
  windowMs: 7 * DAY,
  indicator: { kind: "flips", event: FLIP, subject: { key: "alerts.check", value: "joint" }, state: { key: "alerts.uptime.state", up: "up" } },
};
const KEEP_FLIPS: RetentionRules = { ...DEFAULT_RETENTION, events: [{ pattern: "alerts.uptime.*", maxAgeMs: 8 * DAY, maxBytes: 1_000_000 }] };

const flip = (timeMs: number, state: "up" | "down", check = "joint"): LogSpec => ({
  timeMs,
  severity: state === "up" ? 9 : 13,
  body: `${check} ${state}`,
  eventName: FLIP,
  attributes: { "alerts.check": check, "alerts.uptime.state": state },
});
const storeWith = (specs: readonly LogSpec[], rules: RetentionRules = KEEP_FLIPS) => {
  const store = openStore(":memory:", { rules });
  store.insert({ logs: logRows(logs(specs)) });
  return store;
};

describe("the down time of a check", () => {
  const up = (timeMs: number): Flip => ({ timeMs, up: true });
  const down = (timeMs: number): Flip => ({ timeMs, up: false });

  it("counts the time in the down state, from a known state at the start", () => {
    expect(downTime(true, [down(10), up(20)], 0, 60)).toEqual({ bad: 10, total: 60 });
    expect(downTime(false, [up(15)], 0, 60)).toEqual({ bad: 15, total: 60 });
  });

  it("counts an open down state up to the end", () => {
    expect(downTime(true, [down(50)], 0, 60)).toEqual({ bad: 10, total: 60 });
  });

  it("starts the measure at the first flip when the state at the start is not known", () => {
    expect(downTime(undefined, [down(30), up(40)], 0, 60)).toEqual({ bad: 10, total: 30 });
    expect(downTime(undefined, [], 0, 60)).toEqual({ bad: 0, total: 0 });
  });

  it("counts the same flip from two copies once", () => {
    expect(downTime(true, [down(10), down(10), up(20), up(20)], 0, 60)).toEqual(downTime(true, [down(10), up(20)], 0, 60));
  });

  it("ignores the flips outside the window", () => {
    expect(downTime(true, [down(-5), down(10), up(20), down(60)], 0, 60)).toEqual({ bad: 10, total: 60 });
  });

  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    it(`keeps 0 <= bad <= total <= window, and the up time plus the down time is the measure (seed ${seed})`, () => {
      const r = random(seed);
      const flips = Array.from({ length: r.int(0, 30) }, () => ({ timeMs: r.int(-100, 1100), up: r.below(2) === 0 })).sort((a, b) => a.timeMs - b.timeMs);
      const before = [true, false, undefined][r.below(3)];
      const measured = downTime(before, flips, 0, 1000);
      const inverted = downTime(before === undefined ? undefined : !before, flips.map((f) => ({ ...f, up: !f.up })), 0, 1000);
      expect(measured.bad).toBeGreaterThanOrEqual(0);
      expect(measured.bad).toBeLessThanOrEqual(measured.total);
      expect(measured.total).toBeLessThanOrEqual(1000);
      expect(inverted.total).toBe(measured.total);
      expect(measured.bad + inverted.bad).toBe(measured.total);
    });
  }
});

describe("the error budget of the flips of a check", () => {
  it("gives the down time of the window, the spent share and a fast burn while the check is down", () => {
    const store = storeWith([flip(NOW - 8 * DAY + HOUR, "up"), flip(NOW - 2 * DAY, "down"), flip(NOW - 2 * DAY + 2 * MINUTE, "up"), flip(NOW - 4 * MINUTE, "down"), flip(NOW - 3 * MINUTE, "down", "home")]);
    try {
      const view = budget(store.db, JOINT, NOW);
      expect([view.unit, view.bad, view.total, view.complete]).toEqual(["ms", 6 * MINUTE, 7 * DAY, true]);
      expect(view.spent).toBeCloseTo((6 * MINUTE) / (7 * DAY) / 0.001, 9);
      expect(view.good).toBeCloseTo(1 - (6 * MINUTE) / (7 * DAY), 12);
      expect(view.burn["5m"]).toBeCloseTo((4 / 5) / 0.001, 6);
      expect(view.burn["1h"]).toBeCloseTo((4 / 60) / 0.001, 6);
      expect(view.burn["1h"]).toBeGreaterThan(FAST_BURN);
      expect([view.fastBurn, view.slowBurn]).toEqual([true, true]);
    } finally {
      store.close();
    }
  });

  it("is not complete, and has no burn, when the store has no flip of the check", () => {
    const store = storeWith([flip(NOW - HOUR, "down", "home")]);
    try {
      const view = budget(store.db, JOINT, NOW);
      expect([view.bad, view.total, view.complete, view.good, view.spent, view.fastBurn]).toEqual([0, 0, false, null, null, false]);
      expect(Object.values(view.burn)).toEqual([null, null, null, null]);
    } finally {
      store.close();
    }
  });

  it("reads only the records of its service", () => {
    const store = openStore(":memory:", { rules: KEEP_FLIPS });
    try {
      store.insert({ logs: logRows(logs([flip(NOW - DAY, "down")])) });
      const view = budget(store.db, { ...JOINT, service: "other" }, NOW);
      expect(view.total).toBe(0);
    } finally {
      store.close();
    }
  });
});

describe("the error budget of the spans of a service", () => {
  it("counts the spans with the status error against all spans of the window", () => {
    const store = openStore(":memory:");
    try {
      const spans = Array.from({ length: 1000 }, (_, i) => ({ trace: i + 1, span: 1, startMs: NOW - 2 * HOUR + i * 1000, durationMs: 5, error: i < 2 }));
      store.insert({ spans: spanRows(traces([...spans, { trace: 5000, span: 1, startMs: NOW - HOUR, durationMs: 5, error: true, service: "other" }])) });
      const view = budget(store.db, { id: "api-spans", service: "api", objective: 0.999, windowMs: DAY, indicator: { kind: "spans" } }, NOW);
      expect([view.unit, view.bad, view.total, view.complete]).toEqual(["spans", 2, 1000, true]);
      expect(view.spent).toBeCloseTo(2, 9);
      expect(view.burn["1h"]).toBeNull();
    } finally {
      store.close();
    }
  });
});

describe("the problems of a list of SLOs", () => {
  it("accepts the alerts SLO when an event rule keeps the flips for the window", () => {
    expect(sloProblems([JOINT], KEEP_FLIPS)).toEqual([]);
  });

  it("refuses a window longer than the age of its records in the store", () => {
    expect(sloProblems([JOINT], DEFAULT_RETENTION)).toEqual([
      `slo 0 (alerts-joint): the store keeps its records ${String(3 * DAY)} ms, less than the window of ${String(7 * DAY)} ms. Add an event rule or a longer rule.`,
    ]);
    expect(sloProblems([{ id: "s", service: "api", objective: 0.99, windowMs: 4 * DAY, indicator: { kind: "spans" } }], DEFAULT_RETENTION)).toHaveLength(1);
  });

  it("refuses a duplicate id, a bad objective, a bad window and a bad indicator", () => {
    const bad = [
      JOINT,
      JOINT,
      { ...JOINT, id: "b", objective: 1 },
      { ...JOINT, id: "c", windowMs: 0 },
      { ...JOINT, id: "d", indicator: { ...JOINT.indicator, event: "alerts.*" } },
      { ...JOINT, id: "e", indicator: { kind: "ratio" } },
    ] as unknown as Slo[];
    expect(sloProblems(bad, KEEP_FLIPS)).toEqual([
      'slo 1 (alerts-joint): id "alerts-joint" is in two SLOs',
      "slo 2 (b): objective must be larger than 0 and smaller than 1",
      "slo 3 (c): windowMs must be a positive finite number",
      "slo 4 (d): indicator.event must be one event name, with no *",
      'slo 5 (e): indicator.kind must be "flips" or "spans"',
    ]);
  });

  it("stops the declaration of a service with problems", () => {
    expect(() => declare({ port: 0, probePort: 0, profile: localDev, path: ":memory:", slos: [JOINT] })).toThrow(/the SLOs have problems/);
    expect(() => declare({ port: 0, probePort: 0, profile: localDev, path: ":memory:", rules: KEEP_FLIPS, slos: [JOINT] })).not.toThrow();
  });

  it("reads a JSON list, and refuses another JSON value", () => {
    expect(sloOf(JSON.stringify([JOINT]))).toEqual([JOINT]);
    expect(() => sloOf("{}")).toThrow(RangeError);
  });
});
