/**
 * The check of the shape of the traces, and its record. Each run reads the shape of one window that ended a few minutes
 * before (`SHAPE_CHECK_LAG_MS`). The spans of the last seconds can name a parent that its sender did not export yet.
 * The run keeps its readings in the table `shape_runs`. The ratchet of each measure then reads the record.
 *
 * Each check is one span `shape check` in a new trace: a tick of a loop is not a part of a request (the rule of a
 * parent and a link of otel-ts). The span has a link to the active span, for example the round of the loop. The reads of the store are its child spans. A run with losses gives one WARN log
 * record for each loss. A failed check gives an ERROR log record with its error record, and its span fails.
 *
 * A retired service (`shape-retire.ts`) has no series in the ratchet. A run keeps its readings again only when a span
 * of the service starts after the retire time. Thus the last spans from before the retire do not bring the service back.
 */
import type { DatabaseSync } from "node:sqlite";
import { diagnostics } from "@mark1russell7/otel-ts/log";
import { errorType } from "@mark1russell7/otel-ts/error-kind";
import { ATTR_ERROR_TYPE } from "@mark1russell7/otel-ts/semconv";
import { captureLink, runInLinkedSpan } from "@mark1russell7/otel-ts/spans";
import { transaction } from "@mark1russell7/sqlite";
import { trace } from "@opentelemetry/api";
import { MAX_LIMIT } from "./query.ts";
import { TRACE_SHAPE_MEASURES, type TraceShapeMeasure, type TraceShapeReading, traceShape, traceShapeReadings } from "./shape.ts";
import { newestRetirements, type ShapeRetirement, shapeRetirements } from "./shape-retire.ts";
import { nanosOf } from "./tables.ts";
import { type TraceShapeRatchetOptions, type TraceShapeRun, type TraceShapeVerdict, traceShapeLosses, traceShapeRatchet } from "./shape-ratchet.ts";

const HOUR_MS = 60 * 60 * 1000;

/** The length of the window of a run: 24 hours */
export const SHAPE_CHECK_WINDOW_MS: number = 24 * HOUR_MS;

/** The time from the end of the window of a run to the time of the run: 5 minutes */
export const SHAPE_CHECK_LAG_MS: number = 5 * 60 * 1000;

/** The least time between the ends of the windows of two runs: 24 hours. Thus the windows of two runs do not overlap. */
export const SHAPE_CHECK_EVERY_MS: number = 24 * HOUR_MS;

/** The newest runs that the ratchet reads: 90 runs, approximately one quarter of a year of daily runs */
export const SHAPE_RECORD_RUNS = 90;

/** The newest runs that the table keeps. A run deletes the older runs. */
export const SHAPE_RECORD_KEEP = 400;

/** The options of a check of the shape */
export interface ShapeCheckOptions {
  /** The length of the window of a run, in milliseconds. The default is `SHAPE_CHECK_WINDOW_MS`. */
  readonly windowMs?: number | undefined;
  /** The time from the end of the window to the time of the run, in milliseconds. The default is `SHAPE_CHECK_LAG_MS`. */
  readonly lagMs?: number | undefined;
  /** The least time between the ends of the windows of two runs, in milliseconds. The default is `SHAPE_CHECK_EVERY_MS`. */
  readonly everyMs?: number | undefined;
  /** The newest runs that the ratchet reads. The default is `SHAPE_RECORD_RUNS`. */
  readonly runs?: number | undefined;
  /** The measures. The default is `TRACE_SHAPE_MEASURES`. */
  readonly measures?: readonly TraceShapeMeasure[] | undefined;
  /** The options of the ratchet of each measure. The retire records come from the store. */
  readonly ratchet?: Omit<TraceShapeRatchetOptions, "retired"> | undefined;
}

/** The state of the record of the checks: the ratchet of each measure of each service, and the losses */
export interface ShapeRecord {
  /** The count of the runs that the ratchet read */
  readonly runs: number;
  /** The end of the window of the newest run, in milliseconds since the epoch, or null when the record has no run */
  readonly lastMs: number | null;
  readonly verdicts: readonly TraceShapeVerdict[];
  /** The verdicts with the state `loss`. A gate fails when this list is not empty. */
  readonly losses: readonly TraceShapeVerdict[];
  /**
   * The services that are retired now, in the order of their names: the newest retire record of each service with no
   * reading after its time in the runs that the ratchet read
   */
  readonly retired: readonly ShapeRetirement[];
}

/** The result of one check: its new run, or null when the newest run is too recent, and the state of the record */
export interface ShapeCheck extends ShapeRecord {
  readonly run: TraceShapeRun | null;
}

const positive = (name: string, value: number): number => {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`the option ${name} is ${value}: it must be a finite number above 0`);
  return value;
};

/** This function gives the end of the window of the newest run in milliseconds since the epoch, or null when the record has no run. */
export const lastShapeRun = (db: DatabaseSync): number | null => {
  const row = db.prepare("SELECT MAX(at_ms) AS last FROM shape_runs").get();
  return row === undefined || row["last"] === null ? null : Number(row["last"]);
};

/** This function gives the newest `limit` runs of the record, from the oldest. */
export const shapeRuns = (db: DatabaseSync, limit: number = SHAPE_RECORD_RUNS): TraceShapeRun[] => {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError(`the limit of the runs is ${limit}: it must be an integer of 1 or more`);
  const rows = db
    .prepare(
      `SELECT at_ms, service, measure, value FROM shape_runs
       WHERE at_ms IN (SELECT DISTINCT at_ms FROM shape_runs ORDER BY at_ms DESC LIMIT ?)
       ORDER BY at_ms, service, measure`,
    )
    .all(limit);
  const runs = new Map<number, TraceShapeReading[]>();
  for (const row of rows) {
    const at = Number(row["at_ms"]);
    const readings = runs.get(at) ?? [];
    readings.push({ service: String(row["service"]), measure: String(row["measure"]), value: Number(row["value"]) });
    runs.set(at, readings);
  }
  return [...runs].map(([at, readings]) => ({ at: new Date(at).toISOString(), readings }));
};

/** This function gives the ratchet of each measure of each service over the newest runs of the record. It writes nothing. */
export const shapeRecord = (db: DatabaseSync, options: ShapeCheckOptions = {}): ShapeRecord => {
  const runs = shapeRuns(db, options.runs ?? SHAPE_RECORD_RUNS);
  const verdicts = traceShapeRatchet(runs, options.measures ?? TRACE_SHAPE_MEASURES, { ...options.ratchet, retired: shapeRetirements(db) });
  const back = (record: ShapeRetirement): boolean =>
    runs.some((run) => Date.parse(run.at) > record.atMs && run.readings.some((reading) => reading.service === record.service));
  const retired = newestRetirements(db).filter((record) => !back(record));
  return { runs: runs.length, lastMs: lastShapeRun(db), verdicts, losses: traceShapeLosses(verdicts), retired };
};

/** This function drops the readings of each retired service with no span from its retire time to the end of the window. */
const withoutRetired = (db: DatabaseSync, readings: readonly TraceShapeReading[], untilMs: number): TraceShapeReading[] => {
  const sent = db.prepare("SELECT 1 FROM spans WHERE service = ? AND start_ns >= ? AND start_ns < ? LIMIT 1");
  const silent = new Set(
    newestRetirements(db)
      .filter((record) => sent.get(record.service, nanosOf(record.atMs), nanosOf(untilMs)) === undefined)
      .map((record) => record.service),
  );
  return readings.filter(({ service }) => !silent.has(service));
};

/**
 * This function does one check of the shape at the time `nowMs`. The new window ends `lagMs` before `nowMs`. When the
 * newest run ended `everyMs` or more before that end, the check reads the shape of the new window. It keeps the
 * readings as a new run. Else it keeps no run. A run with no readings (no spans in its window) keeps no row. It then gives the state of the record.
 * The function `shapeCheck` runs it in its span.
 */
const checkOnce = (db: DatabaseSync, nowMs: number, options: ShapeCheckOptions): ShapeCheck => {
  const windowMs = positive("windowMs", options.windowMs ?? SHAPE_CHECK_WINDOW_MS);
  const lagMs = positive("lagMs", options.lagMs ?? SHAPE_CHECK_LAG_MS);
  const everyMs = positive("everyMs", options.everyMs ?? SHAPE_CHECK_EVERY_MS);
  const untilMs = Math.floor(nowMs - lagMs);
  const last = lastShapeRun(db);
  let run: TraceShapeRun | null = null;
  if (last === null || untilMs - last >= everyMs) {
    const shape = traceShape(db, { sinceMs: untilMs - windowMs, untilMs, limit: MAX_LIMIT });
    const readings = withoutRetired(db, traceShapeReadings(shape, options.measures ?? TRACE_SHAPE_MEASURES), untilMs);
    run = { at: new Date(untilMs).toISOString(), readings };
    const insert = db.prepare("INSERT INTO shape_runs (at_ms, service, measure, value) VALUES (?, ?, ?, ?)");
    transaction(db, () => {
      for (const reading of readings) insert.run(untilMs, reading.service, reading.measure, reading.value);
      db.prepare("DELETE FROM shape_runs WHERE at_ms < (SELECT MIN(at_ms) FROM (SELECT DISTINCT at_ms FROM shape_runs ORDER BY at_ms DESC LIMIT ?))").run(
        SHAPE_RECORD_KEEP,
      );
    });
  }
  return { run, ...shapeRecord(db, options) };
};

/** The name of the span of each check of the shape */
export const SHAPE_CHECK_SPAN = "shape check";

/** The attributes of the span of a check and of the log record of a loss */
export const SHAPE_CHECK_ATTRIBUTES = {
  /** True when the check kept a new run, false when the newest run is too recent */
  kept: "otel_sink.shape.run.kept",
  /** The count of the readings of the new run, 0 when the check kept no run */
  readings: "otel_sink.shape.run.readings",
  /** The count of the runs that the ratchet read */
  runs: "otel_sink.shape.record.runs",
  /** The count of the losses of the record */
  losses: "otel_sink.shape.loss.count",
  /** The service of a loss */
  service: "otel_sink.shape.service",
  /** The `id` of the measure of a loss */
  measure: "otel_sink.shape.measure",
  /** The newest value of the measure of a loss */
  value: "otel_sink.shape.value",
  /** The state of the ratchet of a loss, for example `loss` or `hold` */
  state: "otel_sink.shape.state",
  /** True when the loss is a service that stopped its traces */
  quiet: "otel_sink.shape.quiet",
  /** The limit of the ratchet of a loss. A loss with too few readings has no limit. */
  limit: "otel_sink.shape.limit",
} as const;

const SCOPE = "@mark1russell7/otel-sink";
const log = diagnostics(SCOPE);

/** This function gives the text of the log record of one loss. */
const lossText = (verdict: TraceShapeVerdict): string =>
  verdict.quiet
    ? `The service ${verdict.service} sent no traces in the newest ${verdict.silentRuns} runs of the check of the shape: the measure ${verdict.measure} has no reading.`
    : `The measure ${verdict.measure} of the service ${verdict.service} is ${verdict.ratchet.value}. This value is past the limit ${verdict.ratchet.limit} of its ratchet.`;

/** This function emits one WARN log record for each loss of `check`, in the active context. */
const logLosses = (check: ShapeCheck): void => {
  const a = SHAPE_CHECK_ATTRIBUTES;
  for (const verdict of check.losses)
    log.warn(lossText(verdict), {
      [a.service]: verdict.service,
      [a.measure]: verdict.measure,
      [a.value]: verdict.ratchet.value,
      [a.state]: verdict.ratchet.state,
      [a.quiet]: verdict.quiet,
      ...(verdict.ratchet.limit === null ? {} : { [a.limit]: verdict.ratchet.limit }),
    });
};

/**
 * This function does one check of the shape at the time `nowMs` (`checkOnce`), in one span `shape check` in a new
 * trace. The span has the attributes of `SHAPE_CHECK_ATTRIBUTES`. When the check keeps a new run, each loss of the
 * record gives one WARN log record. A throw gives an ERROR log record with its error record, sets `error.type` and the
 * status of the span, and passes through. With no SDK, the span and the records go to the no-op of the API.
 */
export const shapeCheck = (db: DatabaseSync, nowMs: number, options: ShapeCheckOptions = {}): ShapeCheck =>
  runInLinkedSpan(
    SHAPE_CHECK_SPAN,
    [captureLink()],
    () => {
      const span = trace.getActiveSpan();
      try {
        const check = checkOnce(db, nowMs, options);
        span?.setAttributes({
          [SHAPE_CHECK_ATTRIBUTES.kept]: check.run !== null,
          [SHAPE_CHECK_ATTRIBUTES.readings]: check.run?.readings.length ?? 0,
          [SHAPE_CHECK_ATTRIBUTES.runs]: check.runs,
          [SHAPE_CHECK_ATTRIBUTES.losses]: check.losses.length,
        });
        // The record of an hourly check with no new run is the record of the last run: its losses are already in the logs.
        if (check.run !== null) logLosses(check);
        return check;
      } catch (error) {
        span?.setAttribute(ATTR_ERROR_TYPE, errorType(error));
        log.error("The check of the shape of the traces failed. The loop of the check tries again after its backoff.", error);
        throw error;
      }
    },
    { tracer: trace.getTracer(SCOPE) },
  );
