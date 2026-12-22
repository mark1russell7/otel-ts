/**
 * The check of the coverage of the context keys against its floors. Each check reads the coverage of the newest window
 * and compares it with the floors (`coverage-floor.ts`). The floors are fixed limits, so the check keeps no record in
 * the store: the service keeps the newest check in memory for the API and for the metrics. The check also reads the
 * count of the series of the metrics against the budgets of the gate (`cardinality.ts`).
 *
 * Each check is one span `coverage check` in a new trace, as the check of the shape. The reads of the store are its
 * child spans. Each broken floor and each overrun of a budget gives one WARN log record. A failed check gives an ERROR log record, and its span fails.
 */
import type { DatabaseSync } from "node:sqlite";
import { diagnostics } from "@mark1russell7/otel-ts/log";
import { ATTR_ERROR_TYPE } from "@mark1russell7/otel-ts/semconv";
import { runInLinkedSpan } from "@mark1russell7/otel-ts/spans";
import { trace } from "@opentelemetry/api";
import { cardinality, type SeriesOverrun, seriesOverruns } from "./cardinality.ts";
import { coverage } from "./coverage.ts";
import { type CoverageFloorReading, coverageFloorReadings, coverageGateProblems, type CoverageGateConfig } from "./coverage-floor.ts";

/** The default length of the window of a check: 1 hour. The check is synchronous, so the window bounds its time. */
export const COVERAGE_CHECK_WINDOW_MS: number = 60 * 60 * 1000;

/** The most metrics that a check reads against the budgets: the metrics with the most series */
export const MAX_CHECKED_METRICS = 10_000;

/** The most overruns of a check. The metrics with the most series come first. */
export const MAX_OVERRUNS = 100;

/** The result of one check of the coverage */
export interface CoverageCheck {
  /** The end of the window: the time of the check, in milliseconds since the epoch */
  readonly atMs: number;
  /** The start of the window, in milliseconds since the epoch */
  readonly sinceMs: number;
  /** The reading of each floor, in the order of the floors */
  readonly readings: readonly CoverageFloorReading[];
  /** The readings that do not hold. A gate fails when this list is not empty. */
  readonly breaks: readonly CoverageFloorReading[];
  /** The metrics with more series than their budget, at most `MAX_OVERRUNS`. A gate also fails when this list is not empty. */
  readonly overruns: readonly SeriesOverrun[];
}

/** The answer of `GET /api/coverage/floors`: the floors, and the newest check, or null before the first check */
export interface CoverageGate extends CoverageGateConfig {
  readonly last: CoverageCheck | null;
}

/** The name of the span of each check of the coverage */
export const COVERAGE_CHECK_SPAN = "coverage check";

/** The attributes of the span of a check, of the log record of a break and of the metrics of the floors */
export const COVERAGE_CHECK_ATTRIBUTES = {
  /** The count of the floors that the check read */
  floors: "otel_sink.coverage.floor.count",
  /** The count of the floors that do not hold */
  breaks: "otel_sink.coverage.break.count",
  /** The service of a floor */
  service: "otel_sink.coverage.service",
  /** The signal of a floor: `spans`, `logs` or `metrics` */
  signal: "otel_sink.coverage.signal",
  /** The key of a floor */
  key: "otel_sink.coverage.key",
  /** The measured share of a break. A service with no record has no share. */
  value: "otel_sink.coverage.value",
  /** The share of the floor of a break */
  limit: "otel_sink.coverage.limit",
  /** The count of the records of the service and the signal in the window of a break */
  records: "otel_sink.coverage.records",
  /** The count of the metrics with more series than their budget */
  overruns: "otel_sink.cardinality.overrun.count",
  /** The metric of an overrun */
  metric: "otel_sink.cardinality.metric",
  /** The count of the series of the metric of an overrun */
  series: "otel_sink.cardinality.series",
  /** The most series of the budget of an overrun */
  budget: "otel_sink.cardinality.budget",
} as const;

const SCOPE = "@mark1russell7/otel-sink";
const log = diagnostics(SCOPE);

/** This function gives the text of the log record of one break. */
const breakText = ({ floor, share }: CoverageFloorReading): string =>
  share === null
    ? `The service ${floor.service} has no ${floor.signal} in the window of the check of the coverage: the key ${floor.key} has no share.`
    : `The share of the ${floor.signal} of the service ${floor.service} with the key ${floor.key} is ${share}. The floor is ${floor.share} (${floor.better ?? "higher"} is better).`;

const checkOnce = (db: DatabaseSync, nowMs: number, gate: CoverageGateConfig): CoverageCheck => {
  const problems = coverageGateProblems(gate);
  if (problems.length > 0) throw new RangeError(`the gate of the coverage has problems: ${problems.join("; ")}`);
  const sinceMs = nowMs - (gate.windowMs ?? COVERAGE_CHECK_WINDOW_MS);
  // One query for each service: the index on the service then reads the rows of the named services only.
  const names = [...new Set(gate.floors.map((floor) => floor.service))];
  const rows = names.flatMap((service) => {
    const keys = gate.floors.filter((floor) => floor.service === service).map((floor) => floor.key);
    return coverage(db, { service, sinceMs, untilMs: nowMs, limit: 1, keys: [...new Set(keys)] });
  });
  const readings = coverageFloorReadings(rows, gate.floors);
  const budgets = gate.budgets ?? [];
  const metrics = budgets.length === 0 ? [] : cardinality(db, { sinceMs, untilMs: nowMs, limit: MAX_CHECKED_METRICS });
  const overruns = seriesOverruns(metrics, budgets).slice(0, MAX_OVERRUNS);
  return { atMs: nowMs, sinceMs, readings, breaks: readings.filter((reading) => !reading.holds), overruns };
};

/**
 * This function does one check of the coverage at the time `nowMs`, in one span `coverage check` in a new trace. The
 * span has the count of the floors, of the breaks and of the overruns. Each break and each overrun gives one WARN log
 * record in the trace of the check. A throw gives an ERROR log record with its error record, fails the span and passes through. With no SDK, the span and
 * the records go to the no-op of the API.
 */
export const coverageCheck = (db: DatabaseSync, nowMs: number, gate: CoverageGateConfig): CoverageCheck =>
  runInLinkedSpan(
    COVERAGE_CHECK_SPAN,
    [],
    () => {
      const a = COVERAGE_CHECK_ATTRIBUTES;
      const span = trace.getActiveSpan();
      try {
        const check = checkOnce(db, nowMs, gate);
        span?.setAttributes({ [a.floors]: check.readings.length, [a.breaks]: check.breaks.length, [a.overruns]: check.overruns.length });
        for (const reading of check.breaks)
          log.warn(breakText(reading), {
            [a.service]: reading.floor.service,
            [a.signal]: reading.floor.signal,
            [a.key]: reading.floor.key,
            [a.limit]: reading.floor.share,
            [a.records]: reading.records,
            ...(reading.share === null ? {} : { [a.value]: reading.share }),
          });
        for (const { service, metric, series, budget } of check.overruns)
          log.warn(`The metric ${metric} of the service ${service} has ${series} series. Its budget is ${budget.series}. Remove an attribute with many values.`, {
            [a.service]: service,
            [a.metric]: metric,
            [a.series]: series,
            [a.budget]: budget.series,
          });
        return check;
      } catch (error) {
        span?.setAttribute(ATTR_ERROR_TYPE, error instanceof Error ? error.name : "Error");
        log.error("The check of the coverage of the context keys failed. The loop of the check tries again after its backoff.", error);
        throw error;
      }
    },
    { tracer: trace.getTracer(SCOPE) },
  );
