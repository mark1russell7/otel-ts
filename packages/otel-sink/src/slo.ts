/**
 * The service level objectives (SLOs) of the services, as data, and the error budget of each SLO by a query over the store.
 * An SLO names a service, an objective (for example 0.999), a rolling window and an indicator. The indicator gives the
 * bad part and the whole of a window:
 *
 * - `flips`: the flips of a check, as events with a state. The bad part is the time in the down state, in milliseconds.
 * - `spans`: the spans of the service. The bad part is the count of the spans with the status error.
 *
 * The budget of a window is the bad share that the objective permits: `1 - objective`. The burn rate of a window is its bad
 * share divided by that budget. A burn rate of 1 spends the budget in exactly one window of the SLO.
 * Each time is in milliseconds since the epoch, and each duration is in milliseconds.
 */
import type { DatabaseSync } from "node:sqlite";
import { readTransaction } from "@mark1russell7/sqlite";
import { ALL_LOGS, jsonPathOf } from "./tables.ts";
import { eventRuleOf, type RetentionRules } from "./retention.ts";

/** The indicator of the flips of one check: each event gives the state of the check from its time */
export interface FlipIndicator {
  readonly kind: "flips";
  /** The event name of the flips, for example `alerts.uptime.flip`. It is one name, with no `*`. */
  readonly event: string;
  /** The attribute that selects the check, for example `{ key: "alerts.check", value: "joint" }` */
  readonly subject: { readonly key: string; readonly value: string };
  /** The attribute of the state, and its value for the up state, for example `{ key: "alerts.uptime.state", up: "up" }` */
  readonly state: { readonly key: string; readonly up: string };
  /**
   * The longest time that one record gives the state, in milliseconds. After it, the time is not measured until the next
   * record: it is no data, not bad time. Give it when the service sends its state at each read, for example 2 reads. With
   * no value, a state holds until the next record, also a lost one.
   */
  readonly maxGapMs?: number;
}

/** The indicator of the spans of the service: a span with the status error is bad */
export interface SpanIndicator {
  readonly kind: "spans";
}

/** The indicator of an SLO */
export type Indicator = FlipIndicator | SpanIndicator;

/** A service level objective, as data */
export interface Slo {
  /** The id of the SLO, unique in its list */
  readonly id: string;
  /** The service name of the records, the `service.name` of their resource */
  readonly service: string;
  /** The good share that the SLO promises over each window, larger than 0 and smaller than 1, for example 0.999 */
  readonly objective: number;
  /** The size of the rolling window, in milliseconds, for example 7 days */
  readonly windowMs: number;
  readonly indicator: Indicator;
}

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** The windows of the burn rates: a short window and a long window for each alert, as in the SRE workbook */
export const BURN_WINDOWS: Readonly<Record<string, number>> = { "5m": 5 * MINUTE_MS, "30m": 30 * MINUTE_MS, "1h": HOUR_MS, "6h": 6 * HOUR_MS };

/** The burn rate of a fast burn, on the 1 h window and on the 5 min window */
export const FAST_BURN = 14.4;
/** The burn rate of a slow burn, on the 6 h window and on the 30 min window */
export const SLOW_BURN = 6;

/** The bad part and the whole of one window, in the unit of the indicator */
export interface Measure {
  readonly bad: number;
  /** The measured part of the window. It is smaller than the window when the store has no state for its start. */
  readonly total: number;
}

/** The error budget of one SLO at one time */
export interface BudgetView {
  readonly id: string;
  readonly service: string;
  readonly objective: number;
  readonly windowMs: number;
  /** The unit of `bad` and `total`: milliseconds for the flips, spans for the spans */
  readonly unit: "ms" | "spans";
  /** The bad part of the window */
  readonly bad: number;
  /** The measured part of the window */
  readonly total: number;
  /** True when the measure covers the whole window: the time of the flips, or a window with spans */
  readonly complete: boolean;
  /** The good share of the measured part, or null with no measure */
  readonly good: number | null;
  /** The share of the budget that the window spent, or null with no measure. Above 1, the SLO is broken. */
  readonly spent: number | null;
  /** The burn rate of each window of `BURN_WINDOWS`, or null with no measure in that window */
  readonly burn: { readonly [window: string]: number | null };
  /** True when the burn rate is at least `FAST_BURN` on the 1 h window and on the 5 min window */
  readonly fastBurn: boolean;
  /** True when the burn rate is at least `SLOW_BURN` on the 6 h window and on the 30 min window */
  readonly slowBurn: boolean;
}

/** One flip of a check: the state from its time */
export interface Flip {
  readonly timeMs: number;
  readonly up: boolean;
}

/**
 * This function gives the down time of a check in the window from `startMs` to `endMs`. `before` is the state at the start,
 * or undefined when it is not known. Then the measure starts at the first flip of the window. The flips are in the order of
 * their times. A flip to the same state changes nothing, so the same flip from two copies counts once.
 */
export const downTime = (before: boolean | undefined, flips: readonly Flip[], startMs: number, endMs: number): Measure => {
  const inside = flips.filter((flip) => flip.timeMs >= startMs && flip.timeMs < endMs);
  return measureStates(before === undefined ? inside : [{ timeMs: startMs, up: before }, ...inside], startMs, endMs);
};

/**
 * This function gives the down time of a check in the window from `startMs` to `endMs`. The state records are in the order of
 * their times. A record before the window can give the state at its start. Each record gives the state from its time to the
 * next record, but for `maxGapMs` at most. The time after that limit is not measured: it is not in `total` and not in `bad`.
 * A record with the same state as the record before it changes no state, but it starts the limit again.
 */
export const measureStates = (records: readonly Flip[], startMs: number, endMs: number, maxGapMs: number = Number.POSITIVE_INFINITY): Measure => {
  const before = records.filter((record) => record.timeMs < endMs);
  let bad = 0;
  let total = 0;
  for (const [index, record] of before.entries()) {
    const from = Math.max(record.timeMs, startMs);
    const to = Math.min(before[index + 1]?.timeMs ?? endMs, record.timeMs + maxGapMs, endMs);
    if (to <= from) continue;
    total += to - from;
    if (!record.up) bad += to - from;
  }
  return { bad, total };
};

/** The flips of the largest window, and the last record before it */
const flipsOf = (db: DatabaseSync, slo: Slo, indicator: FlipIndicator, startMs: number): { before: Flip | undefined; flips: Flip[] } => {
  const subject = jsonPathOf(indicator.subject.key);
  const state = jsonPathOf(indicator.state.key);
  const where = "event_name = ? AND service = ? AND json_extract(attributes, ?) = ?";
  const params = [indicator.event, slo.service, subject, indicator.subject.value];
  const startNs = BigInt(Math.floor(startMs)) * 1_000_000n;
  const up = (row: Record<string, unknown>): boolean => String(row["state"]) === indicator.state.up;
  const last = db
    .prepare(`SELECT time_ns / 1000000 AS timeMs, json_extract(attributes, ?) AS state FROM ${ALL_LOGS} WHERE ${where} AND time_ns < ? ORDER BY time_ns DESC LIMIT 1`)
    .get(state, ...params, startNs);
  const flips = db
    .prepare(`SELECT time_ns / 1000000 AS timeMs, json_extract(attributes, ?) AS state FROM ${ALL_LOGS} WHERE ${where} AND time_ns >= ? ORDER BY time_ns`)
    .all(state, ...params, startNs)
    .map((row) => ({ timeMs: Number(row["timeMs"]), up: up(row) }));
  return { before: last === undefined ? undefined : { timeMs: Number(last["timeMs"]), up: up(last) }, flips };
};

/** The count of the spans of the service and the count of its spans with the status error, from a start */
const spanCounts = (db: DatabaseSync, service: string, startMs: number): Measure => {
  const row = db
    .prepare("SELECT COUNT(*) AS total, COALESCE(SUM(status = 2), 0) AS bad FROM spans WHERE service = ? AND start_ns >= ?")
    .get(service, BigInt(Math.floor(startMs)) * 1_000_000n);
  return { bad: Number(row?.["bad"]), total: Number(row?.["total"]) };
};

/** The bad share of a measure divided by the budget, or null with no measure */
const burnOf = (measure: Measure, objective: number): number | null => (measure.total === 0 ? null : measure.bad / measure.total / (1 - objective));

/** This function gives the measure of each window: the window of the SLO and each window of `BURN_WINDOWS` */
const measures = (db: DatabaseSync, slo: Slo, nowMs: number): { window: Measure; burn: Record<string, Measure> } => {
  const sizes = Object.entries(BURN_WINDOWS);
  if (slo.indicator.kind === "spans") {
    const service = slo.service;
    return { window: spanCounts(db, service, nowMs - slo.windowMs), burn: Object.fromEntries(sizes.map(([name, size]) => [name, spanCounts(db, service, nowMs - size)])) };
  }
  const largest = Math.max(slo.windowMs, ...sizes.map(([, size]) => size));
  const { before, flips } = flipsOf(db, slo, slo.indicator, nowMs - largest);
  const records = before === undefined ? flips : [before, ...flips];
  const { maxGapMs } = slo.indicator;
  const measure = (size: number): Measure => measureStates(records, nowMs - size, nowMs, maxGapMs);
  return { window: measure(slo.windowMs), burn: Object.fromEntries(sizes.map(([name, size]) => [name, measure(size)])) };
};

/** This function gives the error budget of one SLO at the time `nowMs`, from one read transaction of the store */
export const budget = (db: DatabaseSync, slo: Slo, nowMs: number): BudgetView =>
  readTransaction(db, () => {
    const { window, burn } = measures(db, slo, nowMs);
    const rates = Object.fromEntries(Object.entries(burn).map(([name, measure]) => [name, burnOf(measure, slo.objective)]));
    const over = (name: string, limit: number): boolean => (rates[name] ?? 0) >= limit;
    const spent = burnOf(window, slo.objective);
    return {
      id: slo.id,
      service: slo.service,
      objective: slo.objective,
      windowMs: slo.windowMs,
      unit: slo.indicator.kind === "flips" ? "ms" : "spans",
      bad: window.bad,
      total: window.total,
      complete: slo.indicator.kind === "flips" ? window.total >= slo.windowMs : window.total > 0,
      good: window.total === 0 ? null : 1 - window.bad / window.total,
      spent,
      burn: rates,
      fastBurn: over("1h", FAST_BURN) && over("5m", FAST_BURN),
      slowBurn: over("6h", SLOW_BURN) && over("30m", SLOW_BURN),
    };
  });

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isAttribute = (value: unknown): boolean => isText(value) && !value.includes('"');

/** This function gives the problems of the indicator of an SLO */
const indicatorProblems = (at: string, indicator: Partial<Indicator> | undefined): string[] => {
  if (indicator?.kind === "spans") return [];
  if (indicator?.kind !== "flips") return [`${at}: indicator.kind must be "flips" or "spans"`];
  const flips = indicator as Partial<FlipIndicator>;
  const problems: string[] = [];
  if (!isText(flips.event) || flips.event.includes("*")) problems.push(`${at}: indicator.event must be one event name, with no *`);
  if (!isAttribute(flips.subject?.key) || !isText(flips.subject?.value)) problems.push(`${at}: indicator.subject must have a key with no double quote and a value`);
  if (!isAttribute(flips.state?.key) || !isText(flips.state?.up)) problems.push(`${at}: indicator.state must have a key with no double quote and an up value`);
  const gap: unknown = flips.maxGapMs;
  if (gap !== undefined && !(typeof gap === "number" && Number.isFinite(gap) && gap > 0)) problems.push(`${at}: indicator.maxGapMs must be a positive finite number`);
  return problems;
};

/** The age of the records of an indicator in the store, from the rules */
const keptMs = (indicator: Indicator, rules: RetentionRules): number =>
  indicator.kind === "spans" ? rules.spans.maxAgeMs : (eventRuleOf(rules.events ?? [], indicator.event) ?? rules.logs).maxAgeMs;

/**
 * This function gives the problems of a list of SLOs with the retention rules of the store. A service with problems does
 * not start. An SLO is a problem when its window is longer than the age of its records in the store. Its budget then
 * sees only a part of the window.
 */
export const sloProblems = (slos: readonly Slo[], rules: RetentionRules): string[] => {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const [index, slo] of slos.entries()) {
    const given = slo as Partial<Slo>;
    const at = `slo ${String(index)}${isText(given.id) ? ` (${given.id})` : ""}`;
    if (!isText(given.id)) problems.push(`${at}: id must be a text`);
    else if (ids.has(given.id)) problems.push(`${at}: id "${given.id}" is in two SLOs`);
    else ids.add(given.id);
    if (!isText(given.service)) problems.push(`${at}: service must be a text`);
    if (typeof given.objective !== "number" || !(given.objective > 0 && given.objective < 1)) problems.push(`${at}: objective must be larger than 0 and smaller than 1`);
    const windowOk = typeof given.windowMs === "number" && Number.isFinite(given.windowMs) && given.windowMs > 0;
    if (!windowOk) problems.push(`${at}: windowMs must be a positive finite number`);
    const before = problems.length;
    problems.push(...indicatorProblems(at, given.indicator));
    if (windowOk && problems.length === before && given.indicator !== undefined) {
      const kept = keptMs(given.indicator, rules);
      if (kept < (given.windowMs ?? 0)) problems.push(`${at}: the store keeps its records ${String(kept)} ms, less than the window of ${String(given.windowMs)} ms. Add an event rule or a longer rule.`);
    }
  }
  return problems;
};

/** This function gives the SLOs of a JSON text, for example the file of `SINK_SLO`. It throws on a text that is not a JSON list. */
export const sloOf = (json: string): Slo[] => {
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value)) throw new RangeError("the SLOs must be a JSON list");
  return value as Slo[];
};
