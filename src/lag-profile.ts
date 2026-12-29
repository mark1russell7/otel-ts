/**
 * The profile of the monitors of `@mark1russell7/lag` in a page: which monitors run on which device.
 *
 * The full monitor runs a callback in each animation frame, in each idle period and in each period of a heartbeat. A
 * phone pays for these callbacks with its battery. The profile `phone` stops the parts that cost the most for what
 * they tell, and it keeps the lag of the main thread, the long animation frames, the Web Vitals and the lifecycle.
 *
 * The cost of the monitors is a count of callbacks and writes in a time (`LagCost`). `lagCostGate()` compares it with
 * limits, so a test of an app fails when a new version of a monitor costs more.
 *
 * The entry `/lag-profile` gives this module alone, and the entry `/lag` gives it with the bridge to an SDK. This module
 * imports only types, so a page with no SDK loads no package for it.
 */
import type { AllMonitorDeps } from "@mark1russell7/lag";

/** The profile of the monitors of a page: each monitor, or the monitors that a phone can pay for */
export type LagProfile = "full" | "phone";

/** The rule of a part on a phone. `sample` runs the part at a lower rate, and `off` does not start it. */
export type LagProfileRule = "keep" | "sample" | "off";

/** The parts of the full monitor that have a rule of their own */
export type LagProfilePartName = "drift" | "frame" | "idle" | "scheduling" | "hangJournal" | "peerWatch" | "memory" | "pressure";

/** One part of the full monitor, with its rule on a phone */
export interface LagProfilePart {
  /** The cost of the part on a visible page */
  readonly cost: string;
  /** The rule on a phone */
  readonly phone: LagProfileRule;
  /** The reason of the rule */
  readonly why: string;
  /** The dependencies of `setupAllMonitors()` that the profile `phone` removes. A monitor starts only with its dependencies. */
  readonly omit: readonly (keyof AllMonitorDeps)[];
}

/** The rule of each part on a phone, with its cost and its reason. The profile `full` starts each part. */
export const LAG_PROFILE_PARTS: Readonly<Record<LagProfilePartName, LagProfilePart>> = {
  drift: {
    cost: "One timer each 5 ms: approximately 200 timer callbacks a second on a visible page. It is the largest part of the cost.",
    phone: "keep",
    why: "The lag of the main thread is the base series of the page. The setup of lag has no option for the step of this timer, so a page cannot sample it.",
    omit: [],
  },
  frame: {
    cost: "One animation frame callback for each frame of a visible page: 60 to 120 a second.",
    phone: "off",
    why: "The long animation frames already name each slow frame with its scripts. The count of the delivered frames is not worth a callback in each frame.",
    omit: ["requestAnimationFrame", "cancelAnimationFrame"],
  },
  idle: {
    cost: "One idle callback in each idle period, so the page does not stay idle for the browser.",
    phone: "off",
    why: "The lag of the main thread and the long animation frames tell more about a slow page than its idle time.",
    omit: ["requestIdleCallback", "cancelIdleCallback"],
  },
  scheduling: {
    cost: "One timer and one message round trip in each period, to compare the queues of the browser.",
    phone: "off",
    why: "The comparison of the microtask, timer and message queues is a study of the browser. It finds no slow page.",
    omit: ["MessageChannel", "queueMicrotask"],
  },
  hangJournal: {
    cost: "A write to IndexedDB at the start of a hang and in each period of a hang. A quiet page writes nothing.",
    phone: "keep",
    why: "The journal is the only record of a hang that the page does not survive. The cost comes only with a hang.",
    omit: [],
  },
  peerWatch: {
    cost: "One heartbeat each second on a BroadcastChannel, one Web Lock, and a mark in the local storage for each hang that it reports.",
    phone: "off",
    why: "The watch needs a second open page of the origin. A phone shows one page, so the heartbeats have no reader.",
    omit: ["BroadcastChannel", "locks", "AbortController"],
  },
  memory: {
    cost: "One read of the memory of the page in each period.",
    phone: "sample",
    why: "One read each minute is sufficient for the trend of the memory.",
    omit: [],
  },
  pressure: {
    cost: "A Compute Pressure observer of the CPU.",
    phone: "off",
    why: "The observer wakes the page at each change of the pressure. The lag of the main thread shows the same load.",
    omit: ["PressureObserver", "pressureSources"],
  },
};

/** The period between two reads of the memory in the profile `phone`, in milliseconds */
export const LAG_PHONE_MEMORY_INTERVAL_MS = 60_000;

/**
 * The dependencies of `setupAllMonitors()` for a profile. The profile `full` changes nothing. The profile `phone`
 * removes the dependencies of the parts that are off, and it reads the memory each minute. A period that `deps`
 * already has stays.
 *
 * @example
 * ```ts
 * const profile = lagProfileOf(window);
 * const monitors = setupAllMonitors(withLagProfile(createBrowserDeps(window, lag), profile));
 * ```
 */
export function withLagProfile(deps: AllMonitorDeps, profile: LagProfile): AllMonitorDeps {
  if (profile === "full") return deps;
  const omitted = new Set<string>(Object.values(LAG_PROFILE_PARTS).flatMap((part) => (part.phone === "off" ? part.omit : [])));
  const kept = Object.fromEntries(Object.entries(deps).filter(([key]) => !omitted.has(key))) as unknown as AllMonitorDeps;
  return { ...kept, memoryIntervalMs: deps.memoryIntervalMs ?? LAG_PHONE_MEMORY_INTERVAL_MS };
}

/** The parts of a window that the detection reads. Each part is optional, because a browser can lack it. */
export interface LagProfileWindow {
  readonly navigator?: {
    readonly userAgent?: string;
    readonly userAgentData?: { readonly mobile?: boolean };
  };
  readonly screen?: { readonly width?: number; readonly height?: number };
  matchMedia?(query: string): { readonly matches: boolean };
}

/** The largest short side of the screen of a phone, in CSS pixels. A tablet is wider. */
export const PHONE_SHORT_SIDE_MAX = 600;

/**
 * The profile of the device of a window: `phone` for a phone, and `full` for each other device. A window that refuses
 * a read gets `full`.
 *
 * A phone has the mobile mark of the client hints, the name of a phone in its user agent, or a coarse pointer on a
 * small screen.
 */
export function lagProfileOf(window: LagProfileWindow): LagProfile {
  try {
    const agent = window.navigator?.userAgent ?? "";
    if (window.navigator?.userAgentData?.mobile === true) return "phone";
    if (/\b(?:iPhone|iPod)\b/.test(agent) || (/\bAndroid\b/.test(agent) && /\bMobile\b/.test(agent))) return "phone";
    const coarse = window.matchMedia?.("(pointer: coarse)").matches === true;
    const width = window.screen?.width ?? 0;
    const height = window.screen?.height ?? 0;
    return coarse && width > 0 && height > 0 && Math.min(width, height) <= PHONE_SHORT_SIDE_MAX ? "phone" : "full";
  } catch {
    return "full";
  }
}

/** The cost of the monitors of a page in a time of visible, quiet use. Each field but `seconds` is a count. */
export interface LagCost {
  /** The time of the run, in seconds */
  readonly seconds: number;
  /** The animation frame callbacks that the monitors asked for */
  readonly animationFrames: number;
  /** The idle callbacks that the monitors asked for */
  readonly idleCallbacks: number;
  /** The messages on a MessageChannel */
  readonly messages: number;
  /** The timer callbacks that ran */
  readonly timers: number;
  /** The heartbeats on a BroadcastChannel and the requests of a Web Lock */
  readonly peerCalls: number;
  /** The writes to the local storage and to IndexedDB */
  readonly storageWrites: number;
}

/** The limits of the cost: events in each second of visible use, and the storage writes of the whole run */
export interface LagCostLimits {
  readonly animationFramesPerSecond: number;
  readonly idleCallbacksPerSecond: number;
  readonly messagesPerSecond: number;
  readonly timersPerSecond: number;
  readonly peerCallsPerSecond: number;
  /** The writes in the whole run. A page with no hang writes nothing. */
  readonly storageWrites: number;
}

/**
 * The limits of the profile `phone`: no callback in each frame, no idle loop, no message loop and no heartbeat. The
 * timers are the timer of the lag of the main thread (200 a second) and a few slow timers. The limit of 220 stops a
 * new loop of timers.
 */
export const LAG_PHONE_COST_LIMITS: LagCostLimits = {
  animationFramesPerSecond: 0,
  idleCallbacksPerSecond: 0,
  messagesPerSecond: 0,
  timersPerSecond: 220,
  peerCallsPerSecond: 0,
  storageWrites: 0,
};

/** The result of `lagCostGate()` */
export interface LagCostVerdict {
  readonly pass: boolean;
  /** The fields of the cost that are above their limits. A run with no time gives `seconds`. */
  readonly failures: readonly (keyof LagCost)[];
}

/** Compare the cost of the monitors with limits. A run with no time fails, because it measured nothing. */
export function lagCostGate(cost: LagCost, limits: LagCostLimits = LAG_PHONE_COST_LIMITS): LagCostVerdict {
  const failures: (keyof LagCost)[] = [];
  const rates = [
    ["animationFrames", limits.animationFramesPerSecond],
    ["idleCallbacks", limits.idleCallbacksPerSecond],
    ["messages", limits.messagesPerSecond],
    ["timers", limits.timersPerSecond],
    ["peerCalls", limits.peerCallsPerSecond],
  ] as const;
  if (!(cost.seconds > 0)) failures.push("seconds");
  else for (const [field, limit] of rates) if (!(cost[field] / cost.seconds <= limit)) failures.push(field);
  if (!(cost.storageWrites <= limits.storageWrites)) failures.push("storageWrites");
  return { pass: failures.length === 0, failures };
}
