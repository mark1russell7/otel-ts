/** The SQL of the tables that two or more query modules read. This module is not part of the public API. */

/** The log records of the two tables: the logs, and the events that an event rule keeps */
export const ALL_LOGS = "(SELECT time_ns, service, severity, body, trace_id, span_id, attributes, event_name FROM logs UNION ALL SELECT time_ns, service, severity, body, trace_id, span_id, attributes, event_name FROM events)";
