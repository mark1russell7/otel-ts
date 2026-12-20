/**
 * The retired services of the shape record. A service that its owner stops on purpose sends no more traces. Thus each
 * of its measures gets quiet, and the gate of the shape fails. A retire record says that the stop is on purpose. The
 * ratchet then skips each series of the service with no reading after the retire time.
 *
 * The table `shape_retired` keeps each record. The retention rules do not apply to it.
 */
import type { DatabaseSync } from "node:sqlite";
import { fieldOf, isRecord } from "@mark1russell7/optional/read";
import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import type { TraceShapeRetirement } from "./shape-ratchet.ts";

/** The most characters of the name of a retired service */
export const MAX_RETIRE_SERVICE_LENGTH = 255;

/** The most characters of the reason of a retire record */
export const MAX_RETIRE_REASON_LENGTH = 1000;

/** What a caller gives to retire a service */
export interface ShapeRetirementInput {
  /** The name of the service, as in the record of the checks */
  readonly service: string;
  /** Why the service stops, for a person who reads the list */
  readonly reason: string;
}

/** One retire record: the service, the time of the retire in milliseconds since the epoch, and the reason */
export interface ShapeRetirement extends TraceShapeRetirement {
  readonly reason: string;
}

const textProblem = (input: unknown, key: keyof ShapeRetirementInput, most: number): string[] => {
  const value = fieldOf(input, key);
  return typeof value === "string" && value.trim() !== "" && value.length <= most ? [] : [`${key} must be a text of 1 to ${most} characters`];
};

/**
 * This function gives the problems of the input of a retire. An empty list is a good input. The input is an object with
 * `service` and `reason` only. The sink sets the time, so an input with a time is a problem.
 */
export const shapeRetirementProblems = (input: unknown): string[] => {
  if (!isRecord(input)) return ["the input must be an object with service and reason"];
  const unknown = Object.keys(input).filter((key) => key !== "service" && key !== "reason");
  return [
    ...textProblem(input, "service", MAX_RETIRE_SERVICE_LENGTH),
    ...textProblem(input, "reason", MAX_RETIRE_REASON_LENGTH),
    ...unknown.map((key) => `${key} is not a field of the input`),
  ];
};

/**
 * This function retires a service at the time `atMs`, and gives the record. The work is one span
 * `otel_sink.shape.retire`. It throws a `RangeError` for a bad input or a bad time, and then it writes nothing.
 * A second record of the same service at the same time replaces the first one.
 */
export const retireShapeService = (db: DatabaseSync, input: ShapeRetirementInput, atMs: number): ShapeRetirement =>
  trace.getTracer("@mark1russell7/otel-sink").startActiveSpan("otel_sink.shape.retire", { kind: SpanKind.INTERNAL }, (span) => {
    try {
      const problems = shapeRetirementProblems(input);
      if (!Number.isSafeInteger(atMs) || atMs < 0) problems.push(`the time of the retire is ${atMs}: it must be a whole number of milliseconds, 0 or more`);
      if (problems.length > 0) throw new RangeError(problems.join("; "));
      const record: ShapeRetirement = { service: input.service, atMs, reason: input.reason.trim() };
      span.setAttribute("otel_sink.shape.service", record.service);
      db.prepare("INSERT OR REPLACE INTO shape_retired (service, at_ms, reason) VALUES (?, ?, ?)").run(record.service, record.atMs, record.reason);
      return record;
    } catch (error) {
      span.recordException(error instanceof Error ? error : String(error));
      span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) });
      throw error;
    } finally {
      span.end();
    }
  });

const read = (db: DatabaseSync, sql: string): ShapeRetirement[] =>
  db
    .prepare(sql)
    .all()
    .map((row) => ({ service: String(row["service"]), atMs: Number(row["at_ms"]), reason: String(row["reason"]) }));

/** This function gives each retire record of the store, the newest first, and then in the order of the service names. */
export const shapeRetirements = (db: DatabaseSync): ShapeRetirement[] => read(db, "SELECT service, at_ms, reason FROM shape_retired ORDER BY at_ms DESC, service");

/** This function gives the newest retire record of each service, in the order of the service names. */
export const newestRetirements = (db: DatabaseSync): ShapeRetirement[] =>
  // With one MAX() in the list, SQLite takes each other column from the row of that maximum.
  read(db, "SELECT service, MAX(at_ms) AS at_ms, reason FROM shape_retired GROUP BY service ORDER BY service");
