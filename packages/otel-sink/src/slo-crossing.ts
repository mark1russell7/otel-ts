/**
 * The crossings of the burn alerts of the SLOs: the first rule of the bridge from telemetry to events.
 *
 * The sink keeps the telemetry. A reader of `GET /api/slo` (the error budget of each SLO) gives the answers to
 * `sloCrossings()` at each tick of its loop, with the state of the tick before. The function gives one crossing when
 * an alert starts, and one crossing when it stops. Each crossing carries its evidence: the query, the windows, the
 * value, the threshold and the burn rate of each window. Thus an event of the crossing keeps its meaning after the sink
 * prunes the records.
 *
 * An alert starts when the burn rate of its long window and of its short window are both at the threshold or above
 * (the multiwindow burn alerts of the SRE workbook). It stops only when one of the two burn rates is below the
 * threshold times `1 - hysteresis`. Thus a burn rate near the threshold gives no train of crossings. A window with no
 * measure changes no state. This module has no store and no clock: the caller gives the answers and the time.
 */
import { BURN_WINDOWS, FAST_BURN, SLOW_BURN, type BudgetView } from "./slo.ts";

/** The burn alerts of an SLO: a fast burn and a slow burn */
export type BurnAlert = "fast" | "slow";

/** One burn alert: its threshold, and the names of its two windows in `BURN_WINDOWS` */
export interface BurnRule {
  readonly alert: BurnAlert;
  readonly threshold: number;
  /** The long window, for example `1h` */
  readonly long: string;
  /** The short window, for example `5m` */
  readonly short: string;
}

/** The two burn alerts of `BudgetView`: the fast burn on 1 h and 5 min, and the slow burn on 6 h and 30 min */
export const BURN_RULES: readonly BurnRule[] = [
  { alert: "fast", threshold: FAST_BURN, long: "1h", short: "5m" },
  { alert: "slow", threshold: SLOW_BURN, long: "6h", short: "30m" },
];

/** The default hysteresis: an alert stops below 90 percent of its threshold */
export const DEFAULT_HYSTERESIS = 0.1;

/** The state of the alerts after a tick: the key `<SLO id>/<alert>` is true while the alert is on */
export type CrossingState = Readonly<Record<string, boolean>>;

/** The burn rate of one window, as evidence */
export interface WindowBurn {
  /** The name of the window in `BURN_WINDOWS`, for example `1h` */
  readonly name: string;
  readonly ms: number;
  readonly burn: number;
}

/** One crossing of a burn alert, with its evidence */
export interface ThresholdCrossing {
  /** The query that gave the value: the burn alert of one SLO of the sink */
  readonly query: { readonly kind: "slo"; readonly slo: string; readonly service: string; readonly alert: BurnAlert };
  /** `up` when the alert starts, `down` when it stops */
  readonly direction: "up" | "down";
  /** The time of the tick, in milliseconds since the epoch */
  readonly timeMs: number;
  /** The value that the rule compares: the smaller burn rate of the two windows */
  readonly value: number;
  readonly threshold: number;
  /** The value below which the alert stops: `threshold * (1 - hysteresis)` */
  readonly clearBelow: number;
  readonly long: WindowBurn;
  readonly short: WindowBurn;
  /** The SLO and its budget at the tick: a small sample that stays when the sink prunes its records */
  readonly sample: {
    readonly objective: number;
    readonly windowMs: number;
    readonly spent: number | null;
    readonly burn: { readonly [window: string]: number | null };
  };
}

/** The options of `sloCrossings` */
export interface CrossingOptions {
  /** The share of the threshold under it that stops an alert, from 0 to less than 1. Default: `DEFAULT_HYSTERESIS`. */
  readonly hysteresis?: number;
  /** The burn alerts. Default: `BURN_RULES`. */
  readonly rules?: readonly BurnRule[];
}

/** The result of one tick */
export interface CrossingTick {
  readonly state: CrossingState;
  readonly crossings: readonly ThresholdCrossing[];
}

/** The key of the state of one alert of one SLO */
export const crossingKey = (slo: string, alert: BurnAlert): string => `${slo}/${alert}`;

/** The burn rate of one window, or undefined with no measure or an unknown window */
const windowBurn = (view: BudgetView, name: string): WindowBurn | undefined => {
  const burn = view.burn[name];
  const ms = BURN_WINDOWS[name];
  return typeof burn === "number" && Number.isFinite(burn) && ms !== undefined ? { name, ms, burn } : undefined;
};

/**
 * This function gives the crossings of the burn alerts of one tick, and the state for the next tick. `before` is the
 * state of the tick before (an empty object at the first tick). `budgets` is the answer of `GET /api/slo` at the time
 * `timeMs`. The same answer two times gives no second crossing. The state of an SLO that is not in `budgets` stays.
 */
export const sloCrossings = (before: CrossingState, budgets: readonly BudgetView[], timeMs: number, options: CrossingOptions = {}): CrossingTick => {
  const hysteresis = options.hysteresis ?? DEFAULT_HYSTERESIS;
  if (!(hysteresis >= 0 && hysteresis < 1)) throw new RangeError(`the hysteresis must be from 0 to less than 1, not ${String(hysteresis)}`);
  const state: Record<string, boolean> = { ...before };
  const crossings: ThresholdCrossing[] = [];
  for (const view of budgets) {
    for (const rule of options.rules ?? BURN_RULES) {
      const long = windowBurn(view, rule.long);
      const short = windowBurn(view, rule.short);
      if (long === undefined || short === undefined) continue;
      const key = crossingKey(view.id, rule.alert);
      const on = state[key] === true;
      const value = Math.min(long.burn, short.burn);
      const clearBelow = rule.threshold * (1 - hysteresis);
      const direction = !on && value >= rule.threshold ? "up" : on && value < clearBelow ? "down" : undefined;
      if (direction === undefined) continue;
      state[key] = direction === "up";
      crossings.push({
        query: { kind: "slo", slo: view.id, service: view.service, alert: rule.alert },
        direction,
        timeMs,
        value,
        threshold: rule.threshold,
        clearBelow,
        long,
        short,
        sample: { objective: view.objective, windowMs: view.windowMs, spent: view.spent, burn: view.burn },
      });
    }
  }
  return { state, crossings };
};
