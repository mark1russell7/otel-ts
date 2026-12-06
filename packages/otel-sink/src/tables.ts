/** The SQL of the tables that two or more query modules read, and the log record of a row. This module is not part of the public API. */
import type { LogView } from "./query.ts";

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
