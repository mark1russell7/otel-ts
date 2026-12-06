/**
 * The SQL of the tables that two or more query modules read, and the log record of a row. Also the helpers that the
 * LogQL and PromQL modules share. This module is not part of the public API.
 */
import { RE2JS } from "re2js";
import type { LogView } from "./query.ts";

/** This function gives the nanoseconds of a time in milliseconds, as an integer. */
export const nanosOf = (ms: number): bigint => BigInt(Math.floor(ms)) * 1_000_000n;

/** The count of the points of a series from `sinceMs` to `endMs`, at each step */
export const pointCount = (sinceMs: number, endMs: number, stepMs: number): number => (endMs < sinceMs ? 0 : Math.floor((endMs - sinceMs) / stepMs) + 1);

/** The default step: approximately 100 points from `sinceMs` to `endMs`, and 1 s at least */
export const defaultStepMs = (sinceMs: number, endMs: number): number => Math.max(1000, Math.ceil((endMs - sinceMs) / 100));

/**
 * The compiled regular expressions, by pattern. RE2 matches in a time linear in the text, with no backtracking. Thus a
 * hostile pattern, for example `(a+)+$`, cannot stop the process. LogQL and PromQL also use the syntax of RE2.
 */
const compiled = new Map<string, RE2JS>();
const MAX_COMPILED = 64;

/**
 * This function compiles a pattern of RE2. When it cannot, it gives the problem as text. These are the problems: the
 * pattern has more than `maxLength` characters, the pattern is not valid, or its program has too many instructions.
 */
export const re2Of = (pattern: string, maxLength: number, maxProgram: number): RE2JS | string => {
  const known = compiled.get(pattern);
  if (known !== undefined) return known;
  if (pattern.length > maxLength) return `a regular expression must have at most ${maxLength} characters`;
  let re: RE2JS;
  try {
    re = RE2JS.compile(pattern);
  } catch (error) {
    return `the regular expression is not valid: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (re.programSize() > maxProgram) return `the regular expression is too large: at most ${maxProgram} RE2 instructions`;
  if (compiled.size >= MAX_COMPILED) compiled.delete(compiled.keys().next().value!);
  compiled.set(pattern, re);
  return re;
};

/** The log records of the two tables: the logs, and the events that an event rule keeps */
export const ALL_LOGS = "(SELECT time_ns, service, severity, body, trace_id, span_id, attributes, event_name FROM logs UNION ALL SELECT time_ns, service, severity, body, trace_id, span_id, attributes, event_name FROM events)";

/** The columns of a log record in a result. `logOf` reads them. */
export const LOG_COLUMNS = "time_ns / 1000000 AS timeMs, service, severity, body, trace_id AS traceId, span_id AS spanId, attributes, event_name AS eventName";

/** This function gives the log record of a row with the columns `LOG_COLUMNS`. */
export const logOf = (row: Record<string, unknown>): LogView => ({
  timeMs: Number(row["timeMs"]),
  service: String(row["service"]),
  severity: row["severity"] === null ? null : Number(row["severity"]),
  body: row["body"] === null ? null : String(row["body"]),
  traceId: row["traceId"] === null ? null : String(row["traceId"]),
  spanId: row["spanId"] === null ? null : String(row["spanId"]),
  attributes: JSON.parse(String(row["attributes"])) as LogView["attributes"],
  eventName: row["eventName"] === null ? null : String(row["eventName"]),
});
