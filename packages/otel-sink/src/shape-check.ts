/**
 * The check of the shape of the traces, and its record. Each run reads the shape of one window that ended a few minutes
 * before (`SHAPE_CHECK_LAG_MS`). The spans of the last seconds can name a parent that its sender did not export yet.
 * The run keeps its readings in the table `shape_runs`. The ratchet of each measure then reads the record.
 *
 * A retired service (`shape-retire.ts`) has no series in the ratchet. A run keeps its readings again only when a span
 * of the service starts after the retire time. Thus the last spans from before the retire do not bring the service back.
 */
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "@mark1russell7/sqlite";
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
  const records = shapeRetirements(db);
  const verdicts = traceShapeRatchet(runs, options.measures ?? TRACE_SHAPE_MEASURES, { ...options.ratchet, retired: records });
  const back = (record: ShapeRetirement): boolean =>
    runs.some((run) => Date.parse(run.at) > record.atMs && run.readings.some((reading) => reading.service === record.service));
  const retired = [...newestRetirements(records).values()].filter((record) => !back(record)).sort((a, b) => a.service.localeCompare(b.service));
  return { runs: runs.length, lastMs: lastShapeRun(db), verdicts, losses: traceShapeLosses(verdicts), retired };
};

/** This function drops the readings of each retired service with no span from its retire time to the end of the window. */
const withoutRetired = (db: DatabaseSync, readings: readonly TraceShapeReading[], untilMs: number): TraceShapeReading[] => {
  const retired = newestRetirements(shapeRetirements(db));
  const sent = db.prepare("SELECT 1 FROM spans WHERE service = ? AND start_ns >= ? AND start_ns < ? LIMIT 1");
  return readings.filter(({ service }) => {
    const record = retired.get(service);
    return record === undefined || sent.get(service, nanosOf(record.atMs), nanosOf(untilMs)) !== undefined;
  });
};

/**
 * This function does one check of the shape at the time `nowMs`. The new window ends `lagMs` before `nowMs`. When the
 * newest run ended `everyMs` or more before that end, the check reads the shape of the new window. It keeps the
 * readings as a new run. Else it keeps no run. A run with no readings (no spans in its window) keeps no row. It then gives the state of the record.
 */
export const shapeCheck = (db: DatabaseSync, nowMs: number, options: ShapeCheckOptions = {}): ShapeCheck => {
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
