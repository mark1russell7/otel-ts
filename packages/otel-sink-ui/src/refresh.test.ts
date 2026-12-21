import { fakeClock } from "@mark1russell7/algebra/clock";
import { describe, expect, it } from "vitest";
import { REFRESH_INTERVALS, refreshInterval, refreshMs, startRefresh } from "./refresh.ts";

describe("the intervals of the auto refresh", () => {
  it("run from off to 1 d, in rising order, as in Grafana", () => {
    expect(REFRESH_INTERVALS.map((i) => i.id)).toStrictEqual(["off", "5s", "10s", "30s", "1m", "5m", "15m", "30m", "1h", "2h", "1d"]);
    const times = REFRESH_INTERVALS.map((i) => i.ms);
    expect(times[0]).toBe(0);
    expect([...times].sort((a, b) => a - b)).toStrictEqual(times);
    expect(refreshMs("5s")).toBe(5000);
    expect(refreshMs("1d")).toBe(86_400_000);
  });

  it("gives no time for off, an unknown id and no id", () => {
    expect(refreshMs("off")).toBe(0);
    expect(refreshMs("3s")).toBe(0);
    expect(refreshMs(undefined)).toBe(0);
    expect(refreshInterval("3s")).toBeNull();
    expect(refreshInterval("30s")?.label).toBe("30s");
  });
});

describe("the refresh timer on a fake clock", () => {
  it("calls the function at each interval, and not before", async () => {
    const clock = fakeClock(0);
    let calls = 0;
    startRefresh({ clock, everyMs: refreshMs("5s"), onRefresh: () => void calls++ });
    await clock.advance(4999);
    expect(calls).toBe(0);
    await clock.advance(1);
    expect(calls).toBe(1);
    await clock.advance(10_000);
    expect(calls).toBe(3);
  });

  it("stops when the caller stops it, also with a timer that is pending", async () => {
    const clock = fakeClock(0);
    let calls = 0;
    const stop = startRefresh({ clock, everyMs: 1000, onRefresh: () => void calls++ });
    await clock.advance(2500);
    expect(calls).toBe(2);
    expect(clock.pending).toBe(1);
    stop();
    expect(clock.pending).toBe(0);
    await clock.advance(10_000);
    expect(calls).toBe(2);
    stop();
  });

  it("starts no timer for off or for a time that is not above 0", () => {
    const clock = fakeClock(0);
    for (const everyMs of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) startRefresh({ clock, everyMs, onRefresh: () => undefined })();
    startRefresh({ clock, everyMs: refreshMs("off"), onRefresh: () => undefined });
    expect(clock.pending).toBe(0);
  });

  it("skips a refresh while the tab is not active, and goes on at the next interval", async () => {
    const clock = fakeClock(0);
    let visible = false;
    let calls = 0;
    startRefresh({ clock, everyMs: 1000, onRefresh: () => void calls++, active: () => visible });
    await clock.advance(3000);
    expect(calls).toBe(0);
    visible = true;
    await clock.advance(1000);
    expect(calls).toBe(1);
  });

  it("keeps the timer after a refresh that throws", async () => {
    const clock = fakeClock(0);
    let calls = 0;
    startRefresh({
      clock,
      everyMs: 1000,
      onRefresh: () => {
        calls++;
        throw new Error("the refresh failed");
      },
    });
    await expect(clock.advance(1000)).rejects.toThrow("the refresh failed");
    expect(clock.pending).toBe(1);
    await expect(clock.advance(1000)).rejects.toThrow("the refresh failed");
    expect(calls).toBe(2);
  });

  it("times each refresh from the end of the one before, so a blocked loop does not pile up refreshes", async () => {
    const clock = fakeClock(0);
    let calls = 0;
    startRefresh({ clock, everyMs: 1000, onRefresh: () => void calls++ });
    clock.block(10_000);
    await clock.advance(0);
    expect(calls).toBe(1);
    await clock.advance(999);
    expect(calls).toBe(1);
    await clock.advance(1);
    expect(calls).toBe(2);
  });
});
