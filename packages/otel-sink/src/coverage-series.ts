/**
 * The newest check of the coverage as series, for the alert rules with the language `coverage`. The sink does not
 * export its metrics to itself, so no query of its store can read the check. An alert rule reads the check here, and a
 * broken floor thus gives a notice. This module reads no store.
 */
import type { CoverageCheck } from "./coverage-check.ts";
import type { SeriesView } from "./logql.ts";

/**
 * The measures of a rule with the language `coverage`:
 *
 * - `break`: 1 for a floor, a limit or a budget that does not hold in the newest check, and 0 for one that holds.
 *   Each floor, each limit and each budget of the gate is one series, so a series does not go when its break ends.
 * - `age`: the time from the newest check, in seconds. It grows when the check fails or stops.
 */
export const COVERAGE_MEASURES = ["break", "age"] as const;
/** A measure of a rule with the language `coverage` */
export type CoverageMeasure = (typeof COVERAGE_MEASURES)[number];

/** This function tells if a text is a measure of a rule with the language `coverage`. */
export const isCoverageMeasure = (text: string): text is CoverageMeasure => (COVERAGE_MEASURES as readonly string[]).includes(text);

/**
 * This function gives the series of a measure from the newest check at the time `nowMs`. Each series has one point.
 * With no check, there is no series, thus the option `noData` of the rule applies.
 *
 * The label `part` is `floor`, `limit` or `budget`. A floor also has the labels `service`, `signal`, `key` and `better`.
 * A limit has `measure`, and `service` when it names one. A budget has `service` and `metric`,
 * each when it names one. The log records of the check name each metric with too many series.
 */
export const coverageSeries = (check: CoverageCheck | null, measure: CoverageMeasure, nowMs: number): readonly SeriesView[] => {
  if (check === null) return [];
  const one = (labels: SeriesView["labels"], value: number): SeriesView => ({ labels, points: [{ timeMs: nowMs, value }] });
  if (measure === "age") return [one({}, (nowMs - check.atMs) / 1000)];
  return [
    ...check.readings.map(({ floor, holds }) => one({ part: "floor", service: floor.service, signal: floor.signal, key: floor.key, better: floor.better ?? "higher" }, holds ? 0 : 1)),
    ...check.limits.map(({ limit, holds }) => one({ part: "limit", ...(limit.service === undefined ? {} : { service: limit.service }), measure: limit.measure }, holds ? 0 : 1)),
    ...check.budgets.map(({ budget: { service, metric }, holds }) => one({ part: "budget", ...(service === undefined ? {} : { service }), ...(metric === undefined ? {} : { metric }) }, holds ? 0 : 1)),
  ];
};
