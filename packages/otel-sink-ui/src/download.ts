/**
 * The files of the views: the rows of a view as CSV text or as JSON text, from the rows that the view has. It has no
 * React and no browser API, so the tests run it in Node.js. The CSV writer is `toCSV` of @grafana/data.
 */
import { CSVHeaderStyle, FieldType, toCSV } from "@grafana/data";
import { attributeText, scopeText, seriesTable, severityName, type LogRow, type SeriesRow } from "./model.ts";
import type { CoverageRecord } from "./coverage.ts";
import type { FlameGraph, FlameNode } from "./profiles.ts";
import type { ShapeVerdict } from "./shape.ts";
import type { TraceqlRow } from "./traceql.ts";
import { SPAN_KINDS, waterfall, type SpanRow, type TraceRow } from "./traces.ts";

/** A table of a CSV file: the names of the columns, and the rows with one cell for each column */
export interface Table {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly unknown[])[];
}

/** The two files of the rows of a view. The view builds them only when a person asks for one. */
export interface ViewFile {
  /** The start of the file name, for example `logs` */
  readonly name: string;
  readonly table: () => Table;
  readonly json: () => unknown;
}

/**
 * The first characters that can make a spreadsheet read a text as a formula. The rule is the one of `formulaSafe` of
 * `@procedures/json/csv`. It stays local, because that package depends on `@procedures/client`: the lockfile of this
 * repository then gets 12 packages more, and one of them is an older `@mark1russell7/otel-ts`.
 */
const FORMULA_START = /^[=+\-@\t\r\n]/;

/**
 * The value of one cell. A number stays a number. A text that a spreadsheet can read as a formula gets a `'` first,
 * because a log body and an attribute come from the programs that send telemetry. Each line break becomes LF:
 * `toCSV` does not quote a lone CR, and that CR ends the row.
 */
const cellOf = (value: unknown): string | number | boolean | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" || typeof value === "boolean") return value;
  const text = attributeText(value);
  const lines = text.replace(/\r\n?/g, "\n");
  return FORMULA_START.test(text) ? `'${lines}` : lines;
};

/** This function gives the CSV text of a table (RFC 4180): the row of the column names, then each row. */
export const csvText = ({ columns, rows }: Table): string => {
  // The names go in as the first row, so they get the same rules as each cell.
  const fields = columns.map((name, i) => ({ name, type: FieldType.string, config: {}, values: [name, ...rows.map((row) => row[i])].map(cellOf) }));
  return `${toCSV([{ fields, length: rows.length + 1 }], { delimiter: ",", headerStyle: CSVHeaderStyle.none })}\r\n`;
};

/** This function gives the JSON text of the rows of a view, with each value as the view has it. */
export const jsonText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** This function gives a time as ISO 8601 text in UTC. A number out of the range of dates stays a number. */
const timeCell = (ms: number): string | number => (Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : ms);

const statusText = (status: number): string => (status === 2 ? "error" : status === 1 ? "ok" : "unset");

/** This function gives the table of the log records of a view. */
export const logTable = (rows: readonly LogRow[]): Table => ({
  columns: ["time", "service", "severity", "severityNumber", "body", "traceId", "spanId", "scope", "attributes", "resource"],
  rows: rows.map((r) => [timeCell(r.timeMs), r.service, severityName(r.severity), r.severity, r.body, r.traceId, r.spanId, r.scope === null ? null : scopeText(r.scope), r.attributes, r.resource]),
});

/** This function gives the table of the series of a chart: the time, then one column for each series. */
export const seriesDownloadTable = (series: readonly SeriesRow[], name: (labels: Readonly<Record<string, string>>) => string): Table => {
  const { times, values } = seriesTable(series);
  return { columns: ["time", ...series.map((s) => name(s.labels))], rows: times.map((t, i) => [timeCell(t), ...values.map((column) => column[i])]) };
};

/** This function gives the table of the traces of a search. */
export const traceTable = (rows: readonly TraceRow[]): Table => ({
  columns: ["start", "traceId", "service", "name", "durationMs", "spans", "failed", "services", "persons"],
  rows: rows.map((r) => [timeCell(r.startMs), r.traceId, r.service, r.name, r.durationMs, r.spans, r.failed, r.services.join(" "), r.endusers.join(" ")]),
});

/** This function gives the table of the spans of one trace, in the order of the waterfall. */
export const spanTable = (spans: readonly SpanRow[]): Table => ({
  columns: ["start", "spanId", "parentId", "depth", "service", "name", "kind", "durationMs", "status", "statusMessage", "attributes"],
  rows: waterfall(spans).rows.map(({ span: s, depth }) => [
    timeCell(s.startMs),
    s.spanId,
    s.parentId,
    depth,
    s.service,
    s.name,
    s.kind === null ? null : (SPAN_KINDS[s.kind] ?? s.kind),
    s.durationMs,
    statusText(s.status),
    s.statusMessage,
    s.attributes,
  ]),
});

/**
 * This function gives the table of a TraceQL answer: one row for each matched span that the view shows, and one column
 * for each field of `select`.
 */
export const traceqlTable = (traces: readonly TraceqlRow[]): Table => {
  const selected = [...new Set(traces.flatMap((t) => t.spanSet.flatMap((s) => Object.keys(s.selected))))];
  return {
    columns: ["start", "traceId", "traceName", "spanId", "service", "name", "durationMs", "status", "matched", ...selected],
    rows: traces.flatMap((t) =>
      t.spanSet.map((s) => [timeCell(s.startMs), t.traceId, t.name, s.spanId, s.service, s.name, s.durationMs, statusText(s.status), t.matched, ...selected.map((field) => s.selected[field])]),
    ),
  };
};

/** This function gives the table of the functions of a flame graph, each function after its caller. */
export const flameTable = (graph: FlameGraph): Table => {
  const rows: unknown[][] = [];
  // The decoder reads at most MAX_FLAME_DEPTH levels, so the recursion has a limit.
  const add = (node: FlameNode, depth: number): void => {
    rows.push([depth, node.name, node.file, node.self, node.total, graph.sampleUnit]);
    for (const child of node.children) add(child, depth + 1);
  };
  add(graph.root, 0);
  return { columns: ["depth", "function", "file", "self", "total", "unit"], rows };
};

/** This function gives the table of a check of the coverage: one row for each floor, for each limit and for each metric over its budget. */
export const coverageTable = (record: CoverageRecord): Table => {
  const at = record.lastMs === null ? null : timeCell(record.lastMs);
  return {
    columns: ["at", "kind", "service", "signal", "name", "value", "limit", "better", "records", "holds"],
    rows: [
      ...record.overruns.map((o) => [at, "budget", o.service, "metrics", o.metric, o.series, o.budget, "lower", null, false]),
      ...record.readings.map((r) => [at, "floor", r.service, r.signal, r.key, r.share, r.floor, r.better, r.records, r.holds]),
      ...record.limitReadings.map((r) => [at, "limit", r.service, null, r.measure, r.value, r.limit, r.better, null, r.holds]),
    ],
  };
};

/** This function gives the table of the measures of the shape checks. */
export const shapeTable = (verdicts: readonly ShapeVerdict[]): Table => ({
  columns: ["at", "service", "measure", "unit", "value", "level", "limit", "state", "runs", "silentRuns", "quiet"],
  rows: verdicts.map((v) => [timeCell(v.atMs), v.service, v.measure, v.unit, v.value, v.level, v.limit, v.state, v.n, v.silentRuns, v.quiet]),
});
