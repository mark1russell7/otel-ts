import { fakeClock } from "@mark1russell7/algebra/clock";
import { describe, expect, it } from "vitest";
import { changedSignals, LIVE_POLL_MS, LIVE_SIGNALS, liveRange, panelSignals, readLiveSizes, startLivePanels, type LivePanelsOptions, type LiveSignal } from "./live-panels.ts";
import type { DashboardPanel } from "./dashboard.ts";

const panel = (type: DashboardPanel["type"], lang?: "promql" | "logql" | "traceql"): Pick<DashboardPanel, "type" | "query"> => ({ type, ...(lang === undefined ? {} : { query: { lang, text: "x" } }) });
const stats = (rows: Partial<Record<LiveSignal, number>>): unknown => ({
  sizes: Object.fromEntries(Object.entries(rows).map(([signal, n]) => [signal, signal === "events" ? { "deploy.*": { rows: n, bytes: n } } : { rows: n, bytes: n }])),
  fileBytes: 1,
});

describe("the signals of a panel", () => {
  it("follow its data and the language of its query", () => {
    expect(panelSignals(panel("timeseries", "promql"))).toEqual(["points"]);
    expect(panelSignals(panel("timeseries", "logql"))).toEqual(["logs", "events"]);
    expect(panelSignals(panel("logs", "logql"))).toEqual(["logs", "events"]);
    expect(panelSignals(panel("traces", "traceql"))).toEqual(["spans"]);
    expect(panelSignals(panel("flamegraph"))).toEqual(["profiles"]);
    expect(panelSignals(panel("alertlist"))).toEqual(LIVE_SIGNALS);
    for (const none of [panel("text"), panel("dashlist"), panel("stat")]) expect(panelSignals(none)).toEqual([]);
  });
});

describe("the sizes", () => {
  it("give each signal at the first read, and then only the signals with a change", () => {
    const first = readLiveSizes(stats({ spans: 1, logs: 2, points: 3, profiles: 0, events: 1 }));
    expect(changedSignals(undefined, first)).toEqual(LIVE_SIGNALS);
    expect(changedSignals(first, first)).toEqual([]);
    expect(changedSignals(first, readLiveSizes(stats({ spans: 1, logs: 2, points: 4, profiles: 0, events: 2 })))).toEqual(["points", "events"]);
  });

  it("give nothing for an answer with no sizes, and skip a signal that the sink does not have", () => {
    for (const bad of [undefined, null, [], "x", { sizes: 3 }]) expect(changedSignals(undefined, readLiveSizes(bad))).toEqual([]);
    expect(changedSignals(undefined, readLiveSizes(stats({ logs: 1 })))).toEqual(["logs"]);
  });
});

describe("the range of a live panel", () => {
  const range = { fromMs: 1000, toMs: 5000 };
  it("ends at the last arrival of its own signals and keeps the width", () => {
    expect(liveRange(range, { points: 9000, spans: 20_000 }, panel("timeseries", "promql"))).toEqual({ fromMs: 5000, toMs: 9000 });
    expect(liveRange(range, { logs: 9000, events: 9500 }, panel("logs", "logql"))).toEqual({ fromMs: 5500, toMs: 9500 });
    expect(liveRange(range, { points: 9000, events: 9500 }, panel("timeseries", "promql"), ["events"])).toEqual({ fromMs: 5500, toMs: 9500 });
  });
  it("is the range of the dashboard before an arrival", () => {
    expect(liveRange(range, { spans: 20_000 }, panel("timeseries", "promql"))).toBe(range);
    expect(liveRange(range, { spans: 20_000 }, panel("text"))).toBe(range);
  });
});

/** This function starts a live mode over answers that the test gives one by one. */
const start = (given: Partial<LivePanelsOptions> = {}) => {
  const clock = fakeClock(0);
  const waits: { readonly answer: (value: unknown) => Promise<void>; readonly fail: (error: unknown) => Promise<void> }[] = [];
  const arrived: (readonly LiveSignal[])[] = [];
  const problems: unknown[] = [];
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  const live = startLivePanels({
    clock,
    read: () =>
      new Promise((resolve, reject) =>
        waits.push({
          answer: (value) => (resolve(value), settle()),
          fail: (error) => (reject(error), settle()),
        }),
      ),
    onArrive: (signals) => arrived.push(signals),
    onProblem: (error) => problems.push(error),
    busy: () => false,
    hidden: () => false,
    ...given,
  });
  return { clock, waits, arrived, problems, live };
};

describe("the live mode", () => {
  it("reads at once, then each poll time, and tells only the signals with new records", async () => {
    const { clock, waits, arrived } = start();
    await waits[0]?.answer(stats({ spans: 1, points: 1 }));
    expect(arrived).toEqual([["spans", "points"]]);
    clock.tick(LIVE_POLL_MS - 1);
    expect(waits).toHaveLength(1);
    clock.tick(1);
    await waits[1]?.answer(stats({ spans: 1, points: 1 }));
    expect(arrived).toHaveLength(1);
    clock.tick(LIVE_POLL_MS);
    await waits[2]?.answer(stats({ spans: 1, points: 2 }));
    expect(arrived.at(-1)).toEqual(["points"]);
  });

  it("never runs two reads at a time, and reads nothing while a panel loads", async () => {
    let busy = false;
    const { clock, waits } = start({ busy: () => busy });
    clock.tick(3 * LIVE_POLL_MS);
    expect(waits).toHaveLength(1);
    await waits[0]?.answer(stats({ spans: 1 }));
    busy = true;
    clock.tick(LIVE_POLL_MS);
    expect(waits).toHaveLength(1);
    busy = false;
    clock.tick(LIVE_POLL_MS);
    expect(waits).toHaveLength(2);
  });

  it("finds the records that arrived over a failed read, and clears the problem", async () => {
    const { clock, waits, arrived, problems } = start();
    await waits[0]?.answer(stats({ logs: 1 }));
    clock.tick(LIVE_POLL_MS);
    await waits[1]?.fail(new Error("the sink is away"));
    expect(problems).toEqual([new Error("the sink is away")]);
    clock.tick(LIVE_POLL_MS);
    await waits[2]?.answer(stats({ logs: 2 }));
    expect(problems.at(-1)).toBeUndefined();
    expect(problems).toHaveLength(2);
    expect(arrived).toEqual([["logs"], ["logs"]]);
  });

  it("stops while the page is hidden, reads at once when it shows, and gives nothing after the stop", async () => {
    let hidden = false;
    const { clock, waits, arrived, live } = start({ hidden: () => hidden });
    await waits[0]?.answer(stats({ logs: 1 }));
    hidden = true;
    clock.tick(10 * LIVE_POLL_MS);
    expect(waits).toHaveLength(1);
    hidden = false;
    live.shown();
    expect(waits).toHaveLength(2);
    live.stop();
    await waits[1]?.answer(stats({ logs: 5 }));
    expect(arrived).toHaveLength(1);
    expect(clock.pending).toBe(0);
  });
});
