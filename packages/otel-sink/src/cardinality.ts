/**
 * The cardinality of the metrics: the count of the series of each metric of each service in a window. A series is one
 * set of attributes. An attribute with a value for each request, for example an id, makes a series for each request.
 * A budget is the most series of a metric, as data. The check of the coverage reads the metrics against the budgets.
 */
import type { DatabaseSync } from "node:sqlite";
import { isRecord } from "@mark1russell7/optional/read";
import type { Window } from "./query.ts";
import { serviceFilter, serviceParam, sinceNs } from "./tables.ts";

/** The series of one metric of one service in a window */
export interface CardinalityView {
  readonly service: string;
  readonly metric: string;
  /** The count of the different sets of attributes. A histogram has one series, not one for each bucket. */
  readonly series: number;
  /** The count of the points */
  readonly points: number;
}

/** The most series of a metric in the window of a check */
export interface SeriesBudget {
  /** The name of the metric. With no name, the budget holds for each metric that has no budget of its own. */
  readonly metric?: string | undefined;
  /** The name of the service. With no name, the budget holds for each service that has no budget of its own. */
  readonly service?: string | undefined;
  /** The most series of the metric in one service */
  readonly series: number;
}

/** A metric with more series than its budget */
export interface SeriesOverrun extends CardinalityView {
  readonly budget: SeriesBudget;
}

/** The reading of one budget in a check */
export interface SeriesBudgetReading {
  readonly budget: SeriesBudget;
  /** The count of the metrics that have more series than this budget: all of them, with no cut */
  readonly over: number;
  /** True when no metric has more series than this budget */
  readonly holds: boolean;
}

/** This function gives the reading of each budget from the overruns of `seriesOverruns` with the same budgets, in the order of the budgets. */
export const seriesBudgetReadings = (overruns: readonly SeriesOverrun[], budgets: readonly SeriesBudget[]): SeriesBudgetReading[] =>
  budgets.map((budget) => {
    const over = overruns.filter((overrun) => overrun.budget === budget).length;
    return { budget, over, holds: over === 0 };
  });

/**
 * This function gives the count of the series of each metric of each service in the window, the most series first. A
 * page of the views can thus show the metrics that cost the most. `limit` is the most rows.
 */
export const cardinality = (db: DatabaseSync, window: Window): CardinalityView[] =>
  db
    .prepare(
      `SELECT service, metric, COUNT(DISTINCT attributes) AS series, COUNT(*) AS points FROM points
       WHERE time_ns >= ?${serviceFilter(window, "time_ns")} GROUP BY service, metric ORDER BY series DESC, service, metric LIMIT ?`,
    )
    .all(sinceNs(window), ...serviceParam(window), window.limit)
    .map((row) => ({ service: String(row["service"]), metric: String(row["metric"]), series: Number(row["series"]), points: Number(row["points"]) }));

/** This function gives the problems of the budgets of a gate. An empty list is a good list of budgets. */
export const seriesBudgetProblems = (budgets: unknown): string[] => {
  if (!Array.isArray(budgets)) return ["budgets must be a list"];
  const seen = new Set<string>();
  return budgets.flatMap((budget: unknown, index) => {
    const at = `budget ${index}`;
    if (!isRecord(budget)) return [`${at} must be an object`];
    const { metric, service, series } = budget;
    const problems: string[] = [];
    if (metric !== undefined && (typeof metric !== "string" || metric === "")) problems.push(`${at}: metric must be a text`);
    if (service !== undefined && (typeof service !== "string" || service === "")) problems.push(`${at}: service must be a text`);
    if (typeof series !== "number" || !Number.isSafeInteger(series) || series < 0) problems.push(`${at}: series must be a whole number from 0`);
    const id = JSON.stringify([metric ?? null, service ?? null]);
    if (seen.has(id)) problems.push(`${at}: another budget names the same metric and service`);
    seen.add(id);
    return problems;
  });
};

/** The rank of a budget: the name of the metric counts more than the name of the service. */
const rankOf = (budget: SeriesBudget): number => (budget.metric === undefined ? 0 : 2) + (budget.service === undefined ? 0 : 1);

/**
 * This function gives the metrics that have more series than their budget, in the order of the rows. The most exact
 * budget of a metric holds: first the budget of the metric in the service, then of the metric, then of the service, then
 * of each metric. A metric with no budget does not overrun.
 */
export const seriesOverruns = (rows: readonly CardinalityView[], budgets: readonly SeriesBudget[]): SeriesOverrun[] => {
  const exact = [...budgets].sort((a, b) => rankOf(b) - rankOf(a));
  return rows.flatMap((row) => {
    const budget = exact.find(({ metric, service }) => (metric ?? row.metric) === row.metric && (service ?? row.service) === row.service);
    return budget !== undefined && row.series > budget.series ? [{ ...row, budget }] : [];
  });
};
