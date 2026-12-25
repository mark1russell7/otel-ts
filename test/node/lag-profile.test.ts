/**
 * The profile of the monitors of lag. The real monitors run on a browser with a virtual clock that counts each callback.
 * The gate of the cost fails when the profile of a phone starts a new loop of callbacks.
 */
import { afterEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { seedOf } from "@mark1russell7/rigor-generators";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { createBrowserDeps, setupAllMonitors, type AllMonitorDeps, type AllMonitorHandles } from "@mark1russell7/lag";
import {
  LAG_PHONE_COST_LIMITS,
  LAG_PHONE_MEMORY_INTERVAL_MS,
  LAG_PROFILE_PARTS,
  PHONE_SHORT_SIDE_MAX,
  lagCostGate,
  lagDeps,
  lagProfileOf,
  withLagProfile,
  type LagCost,
  type LagProfile,
} from "../../src/lag.js";
import { countingBrowser, type CountingBrowser } from "../support/counting-browser.js";

const started: AllMonitorHandles[] = [];

afterEach(() => {
  for (const monitors of started.splice(0)) monitors.stop();
});

/** The dependencies of the monitors in a page of `browser`, on the providers of a capture */
function depsOf(browser: CountingBrowser): AllMonitorDeps {
  const capture = captureTelemetry();
  const lag = lagDeps({
    getMeter: (name) => capture.meterProvider.getMeter(name),
    getLogger: (name) => capture.loggerProvider.getLogger(name),
    onBeforeFlush: () => () => undefined,
  });
  return createBrowserDeps(browser.globals, lag);
}

/** Run the monitors of a profile for `seconds` of quiet use */
function measure(profile: LagProfile, seconds: number): { cost: LagCost; monitors: AllMonitorHandles } {
  const browser = countingBrowser();
  const monitors = setupAllMonitors(withLagProfile(depsOf(browser), profile));
  started.push(monitors);
  return { cost: browser.run(seconds), monitors };
}

describe("the monitors of a profile", () => {
  it("cost less than the limits with the profile phone, and more with the profile full", () => {
    const phone = measure("phone", 20).cost;
    const full = measure("full", 20).cost;

    expect(lagCostGate(phone)).toEqual({ pass: true, failures: [] });
    expect([phone.animationFrames, phone.idleCallbacks, phone.messages, phone.peerCalls, phone.storageWrites]).toEqual([0, 0, 0, 0, 0]);
    // The gate bites: each part that the phone stops passes its limit in the full monitor
    expect(lagCostGate(full).failures).toEqual(expect.arrayContaining(["animationFrames", "idleCallbacks", "messages", "peerCalls"]));
    expect(full.animationFrames).toBeGreaterThan(20 * 50);
    // Both profiles keep the timer of the lag of the main thread
    expect(phone.timers / phone.seconds).toBeGreaterThan(150);
    expect(phone.timers).toBeLessThanOrEqual(full.timers);
  });

  it("start the parts that a phone keeps, and only the full profile starts the others", () => {
    const phone = measure("phone", 1).monitors;
    const full = measure("full", 1).monitors;
    const always = ["driftLag", "macrotaskLag", "vitals", "loafMonitor", "eventTimingMonitor", "lifecycleStateMachine", "memoryMonitor"] as const;
    const fullOnly = ["frameMonitor", "idleMonitor", "schedulingMonitor", "peerHangWatch", "pressureMonitor"] as const;

    for (const name of [...always, ...fullOnly]) expect(full[name], `full ${name}`).toBeDefined();
    for (const name of always) expect(phone[name], `phone ${name}`).toBeDefined();
    for (const name of fullOnly) expect(phone[name], `phone ${name}`).toBeUndefined();
  });
});

describe("withLagProfile", () => {
  it("changes nothing with the profile full", () => {
    const deps = depsOf(countingBrowser());
    expect(withLagProfile(deps, "full")).toBe(deps);
  });

  it("removes the dependencies of the parts that are off, and no other one", () => {
    const deps = depsOf(countingBrowser());
    const omitted = Object.values(LAG_PROFILE_PARTS).flatMap((part) => part.omit);
    // Each name of the table is a dependency that the browser adapter of the installed lag makes
    expect(omitted.filter((key) => deps[key] === undefined)).toEqual([]);

    const phone = withLagProfile(deps, "phone");
    const { memoryIntervalMs, ...rest } = phone;
    expect(memoryIntervalMs).toBe(LAG_PHONE_MEMORY_INTERVAL_MS);
    expect(Object.keys(rest).sort()).toEqual(Object.keys(deps).filter((key) => !(omitted as string[]).includes(key)).sort());
  });

  it("keeps a memory period of the app", () => {
    expect(withLagProfile({ ...depsOf(countingBrowser()), memoryIntervalMs: 5000 }, "phone").memoryIntervalMs).toBe(5000);
  });

  it("has a table where only a part that is off removes a dependency", () => {
    for (const [name, part] of Object.entries(LAG_PROFILE_PARTS)) expect(part.omit.length > 0, name).toBe(part.phone === "off");
  });
});

describe("lagProfileOf", () => {
  const coarse = (matches: boolean) => (query: string) => ({ matches: matches && query === "(pointer: coarse)" });

  it.each([
    ["the mobile mark of the client hints", { navigator: { userAgentData: { mobile: true } } }, "phone"],
    ["an iPhone", { navigator: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" } }, "phone"],
    ["an Android phone", { navigator: { userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/140 Mobile Safari/537.36" } }, "phone"],
    ["an Android tablet", { navigator: { userAgent: "Mozilla/5.0 (Linux; Android 15; Tab) Chrome/140 Safari/537.36" }, matchMedia: coarse(true), screen: { width: 1280, height: 800 } }, "full"],
    ["a small screen with a coarse pointer", { matchMedia: coarse(true), screen: { width: 390, height: 844 } }, "phone"],
    ["the limit of the short side", { matchMedia: coarse(true), screen: { width: 1000, height: PHONE_SHORT_SIDE_MAX } }, "phone"],
    ["one pixel above the limit", { matchMedia: coarse(true), screen: { width: 1000, height: PHONE_SHORT_SIDE_MAX + 1 } }, "full"],
    ["a small window with a mouse", { matchMedia: coarse(false), screen: { width: 390, height: 844 } }, "full"],
    ["a coarse pointer with no size of the screen", { matchMedia: coarse(true) }, "full"],
    ["a desktop", { navigator: { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0", userAgentData: { mobile: false } } }, "full"],
    ["a window with no API", {}, "full"],
  ] as const)("gives the profile of %s", (_name, window, profile) => {
    expect(lagProfileOf(window)).toBe(profile);
  });

  it("gives full to a window that refuses the read", () => {
    const window = Object.defineProperty({}, "navigator", { get: () => { throw new Error("sandbox"); } });
    expect(lagProfileOf(window)).toBe("full");
  });
});

describe("lagCostGate", () => {
  const quiet: LagCost = { seconds: 10, animationFrames: 0, idleCallbacks: 0, messages: 0, timers: 2200, peerCalls: 0, storageWrites: 0 };

  it("accepts a cost at its limits, and names each field above its limit", () => {
    expect(lagCostGate(quiet)).toEqual({ pass: true, failures: [] });
    expect(lagCostGate({ ...quiet, timers: 2201 }).failures).toEqual(["timers"]);
    expect(lagCostGate({ ...quiet, animationFrames: 600, storageWrites: 1 }).failures).toEqual(["animationFrames", "storageWrites"]);
    expect(lagCostGate({ ...quiet, animationFrames: 600 }, { ...LAG_PHONE_COST_LIMITS, animationFramesPerSecond: 60 }).pass).toBe(true);
  });

  it("refuses a run that measured nothing", () => {
    expect(lagCostGate({ ...quiet, seconds: 0, timers: 0 }).failures).toEqual(["seconds"]);
    expect(lagCostGate({ ...quiet, timers: Number.NaN }).failures).toEqual(["timers"]);
  });

  it("fails if and only if one count is above its limit", () => {
    const count = fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 100_000 }));
    const costs = fc.record({ seconds: fc.integer({ min: 1, max: 600 }), animationFrames: count, idleCallbacks: count, messages: count, timers: count, peerCalls: count, storageWrites: count });
    fc.assert(
      fc.property(costs, (cost) => {
        const zero = [cost.animationFrames, cost.idleCallbacks, cost.messages, cost.peerCalls, cost.storageWrites].every((value) => value === 0);
        expect(lagCostGate(cost).pass).toBe(zero && cost.timers <= 220 * cost.seconds);
      }),
      { seed: seedOf("otel-ts lag profile: the gate fails above a limit"), numRuns: 300 },
    );
  });
});
