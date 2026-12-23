import { random } from "@mark1russell7/rigor-generators";
import { localDev } from "@mark1russell7/service";
import { describe, expect, it } from "vitest";
import { logs, traces, type LogSpec } from "./fixtures.test-util.ts";
import { declare } from "./index.ts";
import { logRows, spanRows } from "./otlp.ts";
import { DEFAULT_RETENTION, type RetentionRules } from "./retention.ts";
import { budget, downTime, FAST_BURN, measureStates, sloProblems, sloOf, type Flip, type Slo } from "./slo.ts";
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

describe("the time limit of a state record (maxGapMs)", () => {
  const START = NOW - 7 * DAY;
  const LIMITED: Slo = { ...JOINT, indicator: { ...JOINT.indicator, maxGapMs: 2 * HOUR } as Slo["indicator"] };
  // Each case: the records in the store, then the bad time and the measured time of the 7 d window, with a limit of 2 h.
  const cases: readonly { name: string; records: readonly LogSpec[]; bad: number; total: number }[] = [
    { name: "no record", records: [], bad: 0, total: 0 },
    { name: "a down record 1 h before the window: it holds 1 h into the window", records: [flip(START - HOUR, "down")], bad: HOUR, total: HOUR },
    { name: "a down record 3 h before the window: it is stale at the start", records: [flip(START - 3 * HOUR, "down")], bad: 0, total: 0 },
    { name: "a down flip and an up flip inside the window", records: [flip(NOW - 2 * HOUR, "down"), flip(NOW - HOUR, "up")], bad: HOUR, total: 2 * HOUR },
    {
      name: "an up record at each read keeps the state for the whole window",
      records: Array.from({ length: 7 * 24 + 1 }, (_, hour) => flip(START - 30 * MINUTE + hour * HOUR, "up")),
      bad: 0,
      total: 7 * DAY,
    },
    {
      name: "a lost up flip: the stale down record counts 2 h, not the whole window",
      records: [flip(START - 30 * MINUTE, "down"), flip(NOW - HOUR, "up")],
      bad: 90 * MINUTE,
      total: 90 * MINUTE + HOUR,
    },
  ];
  for (const { name, records, bad, total } of cases) {
    it(name, () => {
      const view = budget(storeWith(records).db, LIMITED, NOW);
      expect({ bad: view.bad, total: view.total }).toEqual({ bad, total });
      expect(view.good).toBe(total === 0 ? null : 1 - bad / total);
      expect(view.complete).toBe(total >= 7 * DAY);
    });
  }

  it("with no limit, a down record before the window holds for the whole window", () => {
    const view = budget(storeWith([flip(START - 30 * MINUTE, "down"), flip(START - 30 * MINUTE, "down", "home")]).db, JOINT, NOW);
    expect({ bad: view.bad, total: view.total, complete: view.complete }).toEqual({ bad: 7 * DAY, total: 7 * DAY, complete: true });
  });

  it("gives the same measure as downTime when the state at the start is known and there is no limit", () => {
    const flips: Flip[] = [{ timeMs: 10, up: false }, { timeMs: 20, up: true }, { timeMs: 40, up: false }];
    expect(measureStates([{ timeMs: -5, up: true }, ...flips], 0, 60)).toEqual(downTime(true, flips, 0, 60));
    expect(measureStates(flips, 0, 60, 15)).toEqual({ bad: 10 + 15, total: 10 + 15 + 15 });
  });

  it("refuses a limit that is not a positive finite number", () => {
    for (const maxGapMs of [0, -1, Number.POSITIVE_INFINITY, "2h"]) {
      const slo = { ...JOINT, indicator: { ...JOINT.indicator, maxGapMs } } as unknown as Slo;
      expect(sloProblems([slo], KEEP_FLIPS)).toEqual(["slo 0 (alerts-joint): indicator.maxGapMs must be a positive finite number"]);
    }
    expect(sloProblems([LIMITED], KEEP_FLIPS)).toEqual([]);
  });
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

describe("the share that the service reports", () => {
  const WINDOW = "alerts.uptime.window";
  const REPORTED: Slo = {
    ...JOINT,
    reported: { event: WINDOW, where: [{ key: "alerts.check", value: "joint" }, { key: WINDOW, value: "7d" }], share: "alerts.uptime.share" },
  };
  const report = (timeMs: number, share: number, window = "7d", check = "joint"): LogSpec => ({
    timeMs,
    severity: 9,
    body: `${check} ${window}`,
    eventName: WINDOW,
    attributes: { "alerts.check": check, [WINDOW]: window },
    values: { "alerts.uptime.share": share },
  });
  /** 6 minutes of down time in the 7 days up to the report of 1 hour ago, then 30 minutes of down time after it */
  const down = [flip(NOW - 8 * DAY, "up"), flip(NOW - 2 * DAY, "down"), flip(NOW - 2 * DAY + 6 * MINUTE, "up"), flip(NOW - 40 * MINUTE, "down"), flip(NOW - 10 * MINUTE, "up")];
  const own = 1 - (6 * MINUTE) / (7 * DAY);

  it("compares the newest report with the measure of the window that ends at the report", () => {
    const store = storeWith([...down, report(NOW - 3 * HOUR, 0.5), report(NOW - HOUR, own - 0.0002), report(NOW - MINUTE, 0.9, "24h"), report(NOW - MINUTE, 0.9, "7d", "home")]);
    try {
      const view = budget(store.db, REPORTED, NOW);
      expect(view.reported).toMatchObject({ timeMs: NOW - HOUR, share: own - 0.0002 });
      expect(view.reported?.good).toBeCloseTo(own, 12);
      expect(view.reported?.difference).toBeCloseTo(0.0002, 12);
      // The budget itself is of the window up to now, so it has the down time after the report.
      expect(view.bad).toBe(36 * MINUTE);
    } finally {
      store.close();
    }
  });

  it("gives null with no report in the window, and a report with no measure has no difference", () => {
    const store = storeWith([report(NOW - 8 * DAY, 0.9), report(NOW + HOUR, 0.9)]);
    try {
      expect(budget(store.db, REPORTED, NOW).reported).toBeNull();
      store.insert({ logs: logRows(logs([report(NOW - HOUR, 1)])) });
      expect(budget(store.db, REPORTED, NOW).reported).toEqual({ timeMs: NOW - HOUR, share: 1, good: null, difference: null });
      expect(budget(store.db, JOINT, NOW)).not.toHaveProperty("reported");
    } finally {
      store.close();
    }
  });

  it("compares the share of the good spans up to the report", () => {
    const store = openStore(":memory:");
    try {
      const spans = Array.from({ length: 100 }, (_, i) => ({ trace: i + 1, span: 1, startMs: NOW - 2 * HOUR + i * MINUTE, durationMs: 5, error: i % 10 === 0 }));
      store.insert({ spans: spanRows(traces(spans)), logs: logRows(logs([report(NOW - 2 * HOUR + 50 * MINUTE, 0.9), { ...report(NOW - 1, 0.5), values: {} }])) });
      const slo: Slo = { id: "api-spans", service: "api", objective: 0.8, windowMs: DAY, indicator: { kind: "spans" }, reported: REPORTED.reported };
      const view = budget(store.db, slo, NOW).reported;
      expect([view?.good, view?.share]).toEqual([0.9, 0.9]);
      expect(view?.difference).toBe(0);
    } finally {
      store.close();
    }
  });

  it("refuses a report with a bad event, share or list of attributes", () => {
    const bad = { ...JOINT, reported: { event: "alerts.*", share: 'a"b', where: [{ key: "k" }] } } as unknown as Slo;
    expect(sloProblems([bad], KEEP_FLIPS)).toEqual([
      "slo 0 (alerts-joint): reported.event must be one event name, with no *",
      "slo 0 (alerts-joint): reported.share must be a key with no double quote",
      "slo 0 (alerts-joint): reported.where must be a list of keys with no double quote and values",
    ]);
    expect(sloProblems([REPORTED], KEEP_FLIPS)).toEqual([]);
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
