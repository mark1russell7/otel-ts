/**
 * LogQL queries over the log records of the store. The grammar of Grafana (`@grafana/lezer-logql`) parses the query.
 * Then each query compiles to one SQLite query. A log query gives log records. A metric query gives series on a step.
 *
 * The sink supports a subset of LogQL. A query with a different function or stage gets a `LogqlError` with its position.
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { parser } from "@grafana/lezer-logql";
import type { RE2JS } from "re2js";
import { idText } from "./ids.ts";
import { logCursorProblems, logPageOf, type PageWindow } from "./pages.ts";
import type { LogView, Window } from "./query.ts";
import { windowProblems } from "./query.ts";
import { readTransaction } from "@mark1russell7/sqlite";
import { ALL_LOGS, defaultStepMs, jsonPathOf, LOG_COLUMNS, logsOf, nanosOf, pointCount, re2Of } from "./tables.ts";

/** The most characters of a LogQL query */
export const MAX_QUERY = 4096;
/** The most characters of one regular expression in a query */
export const MAX_PATTERN = 256;
/** The largest program of one regular expression, as RE2 counts its instructions */
export const MAX_PROGRAM = 1000;
/** The most points of one series. A step that gives more points gets 400. */
export const MAX_POINTS = 1000;
/** The longest range of a range function: 30 days */
export const MAX_RANGE_MS: number = 30 * 24 * 3_600_000;

/** A LogQL query that the sink cannot run. `position` is the index of the first character of the problem in the query. */
export class LogqlError extends Error {
  /** The index of the first character of the problem in the query, from 0 */
  readonly position: number;

  constructor(message: string, position: number) {
    super(`${message} (at position ${position})`);
    this.name = "LogqlError";
    this.position = position;
  }
}

/** A value of a SQL parameter */
export type SqlValue = string | number | bigint;

/** A part of a SQL statement with the values of its `?` parameters, in their order */
export interface SqlPart {
  readonly sql: string;
  readonly params: readonly SqlValue[];
}

/** The range functions that the sink runs */
export type RangeFunction = "count_over_time" | "rate" | "bytes_over_time";
/** The aggregations that the sink runs */
export type Aggregation = "sum" | "avg" | "max";

/** The metric part of a plan: the range function, its range and the aggregation, when the query has one */
export interface LogqlMetric {
  readonly function: RangeFunction;
  readonly rangeMs: number;
  readonly aggregation: {
    readonly op: Aggregation;
    /** The label names of `by`, in the order of the query */
    readonly by: readonly string[];
    /** The SQL of the value of each label of `by`. The value is null when the record does not have the label. */
    readonly groups: readonly SqlPart[];
  } | null;
}

/** The compiled form of a LogQL query */
export interface LogqlPlan {
  /** `logs` for a log query, `series` for a metric query */
  readonly kind: "logs" | "series";
  /** The conditions on each log record, in the order of the query. All of them must hold. */
  readonly where: readonly SqlPart[];
  /** The range function and the aggregation of a metric query, or null for a log query */
  readonly metric: LogqlMetric | null;
}

/** The window of a LogQL query: the window of the other queries, the query and the step of a metric query */
export interface LogqlWindow extends Window, PageWindow {
  readonly query: string;
  /**
   * True when the answer of a log query has the count of all the matches and the cursor of the next page. A `cursor`
   * also gives them. The count reads each record of the window, so the default is false.
   */
  readonly pages?: boolean | undefined;
  /** The time between two points of a series, in milliseconds. The default gives approximately 100 points. */
  readonly stepMs?: number | undefined;
}

/** One point of a series */
export interface SampleView {
  readonly timeMs: number;
  readonly value: number;
}

/** One series of a metric query: its labels and its points, in the order of their times */
export interface SeriesView {
  readonly labels: { readonly [name: string]: string };
  readonly points: readonly SampleView[];
}

/** The answer of a log query: the log records of the window, the newest first */
export interface LogqlLogs {
  readonly kind: "logs";
  readonly records: readonly LogView[];
  /** The count of all the matches of the window on all the pages. Only an answer with pages has it. */
  readonly total?: number;
  /** The cursor of the next page, or null on the last page. Only an answer with pages has it. */
  readonly next?: string | null;
}

/** The answer of a metric query: the series, in the order of their labels */
export interface LogqlSeries {
  readonly kind: "series";
  readonly stepMs: number;
  readonly series: readonly SeriesView[];
  /** True when the query gave more series than `limit`. The answer has the first `limit` series. */
  readonly truncated: boolean;
}

/** The answer of a LogQL query */
export type LogqlAnswer = LogqlLogs | LogqlSeries;

type Node = ReturnType<typeof parser.parse>["topNode"];

/** The pattern of a label name of LogQL. Only such a name goes into a JSON path. */
const LABEL_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** The labels that read the column `service`. The other labels read the attributes. */
const SERVICE_LABELS = new Set(["service", "service_name"]);
/**
 * The labels that read the trace id or the span id of a record first, then the attributes. Loki keeps these ids as the
 * metadata `trace_id` and `span_id` of an OTLP record. Thus `{service="api"} | trace_id="..."` gives the records of one
 * trace, as the link from a trace to its logs in Grafana writes it.
 */
const ID_LABELS: ReadonlyMap<string, string> = new Map([
  ["trace_id", "trace_id"],
  ["span_id", "span_id"],
]);

/**
 * This function gives the JSON paths of a label name in the attributes: the name, and the name with each `_` as a `.`.
 * LogQL has no `.` in a label name, thus `http_route` also reads the attribute `http.route`. It throws a `LogqlError`
 * for a name that is not a label name of LogQL. An example is a name with a quote or a path character.
 */
export const labelPaths = (name: string, position = 0): readonly string[] => keysOf(name, position).map(jsonPathOf);

/** The keys of a label name: the name, and the name with each `_` as a `.`. It throws for a name that is not a label name. */
const keysOf = (name: string, position: number): readonly string[] => {
  if (!LABEL_NAME.test(name)) throw new LogqlError(`the label name ${JSON.stringify(name)} is not a LogQL label name: use letters, digits and _`, position);
  return name.includes("_") ? [name, name.replaceAll("_", ".")] : [name];
};

const part = (sql: string, ...params: SqlValue[]): SqlPart => ({ sql, params });
const join = (parts: readonly SqlPart[], separator: string): SqlPart => ({ sql: parts.map((p) => p.sql).join(separator), params: parts.flatMap((p) => p.params) });

/** The text of a JSON value at a path of a JSON column, or null. The text of true is `true`, as in the JSON. */
const jsonText = (column: string, path: string): SqlPart =>
  part(`CASE json_type(${column}, ?) WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' ELSE CAST(json_extract(${column}, ?) AS TEXT) END`, path, path);

/** The first value of the parts that is not null */
const coalesce = (values: readonly SqlPart[]): SqlPart => {
  if (values.length === 1) return values[0]!;
  const all = join(values, ", ");
  return { ...all, sql: `COALESCE(${all.sql})` };
};

/** The values of the stream label of a record: the service, the trace id or span id column, or the text of an attribute */
const streamValues = (name: string, position: number): SqlPart[] => {
  if (SERVICE_LABELS.has(name)) return [part("service")];
  const attributes = labelPaths(name, position).map((path) => jsonText("attributes", path));
  const column = ID_LABELS.get(name);
  return column === undefined ? attributes : [part(idText(column)), ...attributes];
};

/** The value of a stream label. It is null when the record does not have the label. */
const streamLabel = (name: string, position: number): SqlPart => coalesce(streamValues(name, position));

/** A parser stage of the pipeline */
type LabelParser = "json" | "logfmt";

/** The values of an extracted label of one parser: a top-level key of a JSON body, or a key of a logfmt body */
const extracted = (parser: LabelParser, name: string, position: number): SqlPart[] =>
  keysOf(name, position).map((key) => {
    if (parser === "logfmt") return part("logql_logfmt(body, ?)", key);
    const value = jsonText("body", jsonPathOf(key));
    return { ...value, sql: `CASE WHEN json_valid(body) THEN ${value.sql} END` };
  });

/**
 * The value of a label after the parsers. The label of the record comes first, as in Loki: the service or an attribute.
 * Then the extracted label of the last parser, then of the parser before it.
 */
const pipelineLabel = (parsers: readonly LabelParser[], name: string, position: number): SqlPart =>
  coalesce([...streamValues(name, position), ...[...parsers].reverse().flatMap((p) => extracted(p, name, position))]);

/** The state of one compile: the query text and the conditions so far */
interface Compile {
  readonly text: string;
  readonly where: SqlPart[];
  readonly parsers: LabelParser[];
}

const childrenOf = (node: Node): Node[] => {
  const list: Node[] = [];
  for (let child = node.firstChild; child !== null; child = child.nextSibling) list.push(child);
  return list;
};

const sourceText = (c: Compile, node: Node): string => c.text.slice(node.from, node.to);

/** The error of a node that the grammar accepts and the sink cannot run */
const unsupported = (c: Compile, node: Node): LogqlError => {
  const word = sourceText(c, node).trim().split(/[\s(]/)[0] ?? "";
  return new LogqlError(`the sink does not support "${word.slice(0, 40)}"`, node.from);
};

/** The text of a string of LogQL: a raw string in back quotes, or a string in double quotes with the escapes of JSON */
const stringOf = (c: Compile, node: Node): string => {
  const raw = sourceText(c, node);
  if (raw.startsWith("`")) return raw.slice(1, -1);
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === "string") return value;
  } catch {
    // The error below gives the position.
  }
  throw new LogqlError("the string has an escape that the sink cannot read", node.from);
};

/** This function compiles a pattern of a query in RE2, or throws a `LogqlError` at its position. */
const patternOf = (pattern: string, position: number): RE2JS => {
  const re = re2Of(pattern, MAX_PATTERN, MAX_PROGRAM);
  if (typeof re === "string") throw new LogqlError(re, position);
  return re;
};

/** The condition of one matcher: `=`, `!=`, `=~` or `!~` on the value of a label. A missing label has the value "". */
const matcherOf = (c: Compile, node: Node, labelOf: (name: string, position: number) => SqlPart): SqlPart => {
  const [nameNode, opNode, valueNode] = childrenOf(node);
  if (nameNode?.name !== "Identifier" || opNode === undefined || valueNode?.name !== "String") throw unsupported(c, node);
  const label = labelOf(sourceText(c, nameNode), nameNode.from);
  const value = stringOf(c, valueNode);
  const text = `COALESCE(${label.sql}, '')`;
  switch (opNode.name) {
    case "Eq":
      return part(`${text} = ?`, ...label.params, value);
    case "Neq":
      return part(`${text} != ?`, ...label.params, value);
    case "Re":
    case "Nre":
      patternOf(value, valueNode.from);
      // A label matcher matches the whole value, as in Prometheus.
      return part(`logql_match(?, ${text}, 1) = ${opNode.name === "Re" ? 1 : 0}`, value, ...label.params);
    default:
      throw unsupported(c, opNode);
  }
};

/** This function adds the conditions of the stream selector. */
const selectorOf = (c: Compile, node: Node): void => {
  const visit = (at: Node): void => {
    for (const child of childrenOf(at)) {
      if (child.name === "Matchers") visit(child);
      else if (child.name === "Matcher") c.where.push(matcherOf(c, child, streamLabel));
      else throw unsupported(c, child);
    }
  };
  visit(node);
};

const BODY = "COALESCE(body, '')";

/** This function adds the condition of one line filter on the body. */
const lineFilterOf = (c: Compile, node: Node): void => {
  const [filter, value, ...rest] = childrenOf(node);
  const op = filter?.firstChild;
  if (op === null || op === undefined || value === undefined) throw unsupported(c, node);
  if (value.name !== "String") throw unsupported(c, value);
  if (rest.length > 0) throw unsupported(c, rest[0]!);
  const text = stringOf(c, value);
  switch (op.name) {
    case "PipeExact":
      return void c.where.push(part(`instr(${BODY}, ?) > 0`, text));
    case "Neq":
      return void c.where.push(part(`instr(${BODY}, ?) = 0`, text));
    case "PipeMatch":
    case "Nre":
      patternOf(text, value.from);
      // A line filter finds the pattern anywhere in the body.
      return void c.where.push(part(`logql_match(?, ${BODY}, 0) = ${op.name === "PipeMatch" ? 1 : 0}`, text));
    default:
      throw unsupported(c, op);
  }
};

const lineFiltersOf = (c: Compile, node: Node): void => {
  for (const child of childrenOf(node)) {
    if (child.name === "LineFilters") lineFiltersOf(c, child);
    else if (child.name === "LineFilter") lineFilterOf(c, child);
    else throw unsupported(c, child);
  }
};

const NUMBER_OPS: Readonly<Record<string, string>> = { Gtr: ">", Gte: ">=", Lss: "<", Lte: "<=", Eq: "=", Eql: "=", Neq: "!=" };

/** The condition of a number filter. A label with no number fails each compare. */
const numberFilterOf = (c: Compile, node: Node): SqlPart => {
  const [nameNode, opNode, valueNode] = childrenOf(node);
  const op = opNode === undefined ? undefined : NUMBER_OPS[opNode.name];
  if (nameNode?.name !== "Identifier" || op === undefined || valueNode?.name !== "LiteralExpr") throw unsupported(c, node);
  const value = Number(sourceText(c, valueNode).replace(/\s+/g, ""));
  if (!Number.isFinite(value)) throw unsupported(c, valueNode);
  const label = pipelineLabel(c.parsers, sourceText(c, nameNode), nameNode.from);
  return part(`logql_number(${label.sql}) ${op} ?`, ...label.params, value);
};

/** The condition of a label filter: a matcher, a number filter, or two filters with `and`, `or` or a comma */
const labelFilterOf = (c: Compile, node: Node): SqlPart => {
  const children = childrenOf(node);
  const [first, second, third] = children;
  if (children.length === 1 && first !== undefined) {
    if (first.name === "LabelFilter") return labelFilterOf(c, first);
    if (first.name === "Matcher") return matcherOf(c, first, (name, position) => pipelineLabel(c.parsers, name, position));
    if (first.name === "NumberFilter") return numberFilterOf(c, first);
    throw unsupported(c, first);
  }
  // A comma is the same as `and`.
  const comma = children.length === 2 && second?.name === "LabelFilter";
  const operator = children.length === 3 && third?.name === "LabelFilter" && (second?.name === "And" || second?.name === "Or");
  if (first?.name !== "LabelFilter" || !(comma || operator)) throw unsupported(c, node);
  const left = labelFilterOf(c, first);
  const right = labelFilterOf(c, (comma ? second : third)!);
  return part(`(${left.sql} ${second?.name === "Or" ? "OR" : "AND"} ${right.sql})`, ...left.params, ...right.params);
};

/** This function adds the conditions of the stages of a pipeline, in their order. */
const pipelineOf = (c: Compile, node: Node): void => {
  for (const child of childrenOf(node)) {
    if (child.name === "PipelineExpr") {
      pipelineOf(c, child);
      continue;
    }
    if (child.name !== "PipelineStage") throw unsupported(c, child);
    const stage = childrenOf(child).find((n) => n.name !== "Pipe");
    if (stage === undefined) throw unsupported(c, child);
    if (stage.name === "LineFilters") lineFiltersOf(c, stage);
    else if (stage.name === "LabelParser" && stage.firstChild?.name === "Json" && stage.firstChild.nextSibling === null) c.parsers.push("json");
    else if (stage.name === "LogfmtParser" && stage.firstChild?.name === "Logfmt" && stage.firstChild.nextSibling === null) c.parsers.push("logfmt");
    else if (stage.name === "LabelFilter") c.where.push(labelFilterOf(c, stage));
    else throw unsupported(c, stage);
  }
};

const DURATION_UNITS: Readonly<Record<string, number>> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000, y: 31_536_000_000 };

/** The milliseconds of a duration of LogQL, for example `5m` or `1h30m` */
const durationOf = (c: Compile, node: Node): number => {
  const text = sourceText(c, node);
  let ms = 0;
  let read = 0;
  for (const match of text.matchAll(/(\d+)(ms|s|m|h|d|w|y)/g)) {
    if (match.index !== read) break;
    ms += Number(match[1]) * DURATION_UNITS[match[2]!]!;
    read += match[0].length;
  }
  if (read !== text.length || ms <= 0 || ms > MAX_RANGE_MS) throw new LogqlError(`the range must be a duration from 1ms to 30d`, node.from);
  return ms;
};

const RANGE_FUNCTIONS: Readonly<Record<string, RangeFunction>> = { CountOverTime: "count_over_time", Rate: "rate", BytesOverTime: "bytes_over_time" };
const AGGREGATIONS: Readonly<Record<string, Aggregation>> = { Sum: "sum", Avg: "avg", Max: "max" };

/** The range function and its range of a range aggregation, and the conditions of its log query */
const rangeOf = (c: Compile, node: Node): { readonly function: RangeFunction; readonly rangeMs: number } => {
  let fn: RangeFunction | undefined;
  let rangeMs: number | undefined;
  for (const child of childrenOf(node)) {
    if (child.name === "RangeOp") {
      fn = child.firstChild === null ? undefined : RANGE_FUNCTIONS[child.firstChild.name];
      if (fn === undefined) throw unsupported(c, child);
    } else if (child.name === "LogRangeExpr") {
      for (const inner of childrenOf(child)) {
        if (inner.name === "Selector") selectorOf(c, inner);
        else if (inner.name === "PipelineExpr") pipelineOf(c, inner);
        else if (inner.name === "Range") rangeMs = durationOf(c, inner.getChild("Duration") ?? inner);
        else throw unsupported(c, inner);
      }
    } else throw unsupported(c, child);
  }
  if (fn === undefined || rangeMs === undefined) throw unsupported(c, node);
  return { function: fn, rangeMs };
};

/** The metric part of a metric query: one range aggregation, in one aggregation or alone */
const metricOf = (c: Compile, node: Node): LogqlMetric => {
  const [only, ...more] = childrenOf(node);
  if (only === undefined || more.length > 0) throw unsupported(c, more[0] ?? node);
  if (only.name === "RangeAggregationExpr") return { ...rangeOf(c, only), aggregation: null };
  if (only.name !== "VectorAggregationExpr") throw unsupported(c, only);
  let op: Aggregation | undefined;
  let by: { readonly name: string; readonly position: number }[] = [];
  let range: ReturnType<typeof rangeOf> | undefined;
  for (const child of childrenOf(only)) {
    if (child.name === "VectorOp") {
      op = child.firstChild === null ? undefined : AGGREGATIONS[child.firstChild.name];
      if (op === undefined) throw unsupported(c, child);
    } else if (child.name === "Grouping") {
      if (child.firstChild?.name !== "By") throw unsupported(c, child);
      const names: Node[] = [];
      const collect = (at: Node): void => {
        for (const n of childrenOf(at)) {
          if (n.name === "Identifier") names.push(n);
          else if (n.name === "Labels") collect(n);
        }
      };
      collect(child);
      by = names.map((n) => ({ name: sourceText(c, n), position: n.from }));
    } else if (child.name === "MetricExpr") {
      const inner = child.firstChild;
      if (inner?.name !== "RangeAggregationExpr" || inner.nextSibling !== null) throw unsupported(c, inner ?? child);
      range = rangeOf(c, inner);
    } else throw unsupported(c, child);
  }
  if (op === undefined || range === undefined) throw unsupported(c, only);
  // The labels of `by` read the extracted labels of all the parsers of the pipeline.
  const groups = by.map((label) => pipelineLabel(c.parsers, label.name, label.position));
  return { ...range, aggregation: { op, by: by.map((label) => label.name), groups } };
};

/**
 * This function compiles a LogQL query to a plan: the conditions on each log record, and the metric part of a metric
 * query. It throws a `LogqlError` with the position of the problem in two cases: the query
 * does not parse, or the sink cannot run the query.
 */
export const compileLogql = (query: string): LogqlPlan => {
  if (query.length > MAX_QUERY) throw new LogqlError(`the query must have at most ${MAX_QUERY} characters`, MAX_QUERY);
  const tree = parser.parse(query);
  let bad: number | undefined;
  tree.iterate({
    enter: (node) => {
      if (bad !== undefined) return false;
      if (node.type.isError) bad = node.from;
      return undefined;
    },
  });
  if (bad !== undefined) throw new LogqlError("the query is not valid LogQL", bad);
  const c: Compile = { text: query, where: [], parsers: [] };
  const expr = tree.topNode.firstChild;
  const top = expr?.firstChild;
  if (expr?.name !== "Expr" || top === null || top === undefined || expr.nextSibling !== null) throw new LogqlError("the query is not valid LogQL", 0);
  if (top.name === "LogExpr") {
    for (const child of childrenOf(top)) {
      if (child.name === "Selector") selectorOf(c, child);
      else if (child.name === "PipelineExpr") pipelineOf(c, child);
      else throw unsupported(c, child);
    }
    return { kind: "logs", where: c.where, metric: null };
  }
  if (top.name === "MetricExpr") {
    const metric = metricOf(c, top);
    return { kind: "series", where: c.where, metric };
  }
  throw unsupported(c, top);
};

/** This function gives the value of a key of a logfmt line, or null. A key with no `=` has the value "". */
export const logfmtValue = (line: string, key: string): string | null => {
  const space = (ch: string | undefined): boolean => ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
  let i = 0;
  while (i < line.length) {
    while (i < line.length && space(line[i])) i++;
    const start = i;
    while (i < line.length && line[i] !== "=" && !space(line[i])) i++;
    const name = line.slice(start, i);
    let value = "";
    if (line[i] === "=") {
      i++;
      if (line[i] === '"') {
        i++;
        let quoted = "";
        while (i < line.length && line[i] !== '"') {
          if (line[i] === "\\" && i + 1 < line.length) i++;
          quoted += line[i];
          i++;
        }
        i++;
        value = quoted;
      } else {
        const from = i;
        while (i < line.length && !space(line[i])) i++;
        value = line.slice(from, i);
      }
    }
    if (name !== "" && name === key) return value;
  }
  return null;
};

/** The number of a label value, or null when the value is not a number */
const sqlNumber = (value: SQLOutputValue): number | null => {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value !== "string" || value.trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const withFunctions = new WeakSet<DatabaseSync>();

/**
 * This function adds the functions of LogQL to a connection, once. The regular expressions run in SQL through
 * `logql_match`, not in JavaScript after SQL. Thus `LIMIT` and the aggregations stay in the one SQL query.
 */
const addFunctions = (db: DatabaseSync): void => {
  if (withFunctions.has(db)) return;
  const options = { deterministic: true, directOnly: true };
  db.function("logql_match", options, (pattern, text, whole) => {
    if (typeof pattern !== "string" || typeof text !== "string") return 0;
    const re = patternOf(pattern, 0);
    return (whole === 1 ? re.matches(text) : re.test(text)) ? 1 : 0;
  });
  db.function("logql_number", options, (value) => sqlNumber(value));
  db.function("logql_logfmt", options, (line, key) => (typeof line === "string" && typeof key === "string" ? logfmtValue(line, key) : null));
  withFunctions.add(db);
};

/** The end of the window of a metric query: `until`, or the time of the request */
const endOf = (window: Window, nowMs: number): number => window.untilMs ?? nowMs;

/** The default step: approximately 100 points in the window, and 1 s at least */
const defaultStep = (window: Window, nowMs: number): number => defaultStepMs(window.sinceMs, endOf(window, nowMs));

/** This function gives the problems of a window of a LogQL query. The receiver answers a window with problems with 400. */
export const logqlWindowProblems = (window: LogqlWindow, nowMs: number): string[] => {
  const problems = [...windowProblems(window), ...logCursorProblems(window)];
  if (window.query.trim() === "" || window.query.length > MAX_QUERY) problems.push(`query must be a LogQL query of 1 to ${MAX_QUERY} characters`);
  if (window.stepMs !== undefined) {
    if (!(Number.isSafeInteger(window.stepMs) && window.stepMs >= 1)) problems.push("step must be a whole number of milliseconds from 1");
    else if (pointCount(window.sinceMs, endOf(window, nowMs), window.stepMs) > MAX_POINTS) problems.push(`step must give at most ${MAX_POINTS} points in the window`);
  }
  return problems;
};

/** The filters of the service of the window, and of the conditions of the plan */
const conditions = (window: Window, plan: LogqlPlan): SqlPart =>
  join([...(window.service === undefined ? [] : [part(" AND service = ?", window.service)]), ...plan.where.map((w) => ({ ...w, sql: ` AND ${w.sql}` }))], "");

/** The condition of the records of a log query: the window, its service and the conditions of the plan */
const logsFilter = (plan: LogqlPlan, window: Window): SqlPart => {
  const until = window.untilMs === undefined ? [] : [part(" AND time_ns < ?", nanosOf(window.untilMs))];
  return join([part("time_ns >= ?", nanosOf(window.sinceMs)), ...until, conditions(window, plan)], "");
};

/** This function gives the SQL of a log query: the records of the window, the newest first, up to `limit` */
export const logsSql = (plan: LogqlPlan, window: Window): SqlPart => {
  const filters = logsFilter(plan, window);
  return part(`SELECT ${LOG_COLUMNS} FROM ${ALL_LOGS} WHERE ${filters.sql} ORDER BY time_ns DESC LIMIT ?`, ...filters.params, window.limit);
};

const RANGE_VALUES: Readonly<Record<RangeFunction, (rangeMs: number) => SqlPart>> = {
  count_over_time: () => part("COUNT(*)"),
  rate: (rangeMs) => part("COUNT(*) * 1.0 / ?", rangeMs / 1000),
  bytes_over_time: () => part("SUM(m.size)"),
};

/**
 * This function gives the SQL of a metric query. Each point at the time t counts the records in (t - range, t]. The
 * series of a range function without an aggregation is a stream: the service and the attributes of the record.
 */
export const seriesSql = (plan: LogqlPlan, window: Window, nowMs: number, stepMs: number): SqlPart => {
  const metric = plan.metric;
  if (metric === null) throw new TypeError("a log query has no series");
  const rangeNs = nanosOf(metric.rangeMs);
  const groups = metric.aggregation?.groups ?? [];
  const groupColumns = groups.map((_, i) => `, g${i}`).join("");
  const steps = part("steps(t) AS (SELECT ? UNION ALL SELECT t + ? FROM steps WHERE t + ? <= ?)", nanosOf(window.sinceMs), nanosOf(stepMs), nanosOf(stepMs), nanosOf(endOf(window, nowMs)));
  const selected = join(groups.map((g, i) => ({ ...g, sql: `, ${g.sql} AS g${i}` })), "");
  const filters = conditions(window, plan);
  const matched = part(
    `matched AS MATERIALIZED (SELECT time_ns, service, attributes, length(CAST(COALESCE(body, '') AS BLOB)) AS size${selected.sql}
       FROM ${ALL_LOGS} WHERE time_ns > ? AND time_ns <= ?${filters.sql})`,
    ...selected.params,
    nanosOf(window.sinceMs) - rangeNs,
    nanosOf(endOf(window, nowMs)),
    ...filters.params,
  );
  const value = RANGE_VALUES[metric.function](metric.rangeMs);
  const mColumns = groups.map((_, i) => `, m.g${i} AS g${i}`).join("");
  const streams = part(
    `streams AS (SELECT steps.t AS t, m.service AS service, m.attributes AS attributes${mColumns}, ${value.sql} AS value
       FROM steps JOIN matched m ON m.time_ns > steps.t - ? AND m.time_ns <= steps.t
       GROUP BY steps.t, m.service, m.attributes${groups.map((_, i) => `, m.g${i}`).join("")})`,
    ...value.params,
    rangeNs,
  );
  const ctes = join([steps, matched, streams], ",\n");
  const aggregation = metric.aggregation;
  const final =
    aggregation === null
      ? "SELECT t / 1000000 AS timeMs, service, attributes, value FROM streams ORDER BY service, attributes, t"
      : `SELECT t / 1000000 AS timeMs${groupColumns}, ${aggregation.op.toUpperCase()}(value) AS value FROM streams GROUP BY t${groupColumns} ORDER BY ${groups.map((_, i) => `g${i}, `).join("")}t`;
  return part(`WITH RECURSIVE ${ctes.sql}\n${final}`, ...ctes.params);
};

/** The label name of an attribute key: each character that is not a letter, a digit or `_` becomes `_`, as in Loki */
export const labelNameOf = (key: string): string => key.replace(/[^A-Za-z0-9_]/g, "_");

const labelText = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value));

/** The labels of a row of a series */
const labelsOf = (row: Record<string, unknown>, metric: LogqlMetric): Record<string, string> => {
  if (metric.aggregation === null) {
    const attributes = JSON.parse(String(row["attributes"])) as Record<string, unknown>;
    const labels: Record<string, string> = {};
    for (const [key, value] of Object.entries(attributes)) labels[labelNameOf(key)] = labelText(value);
    labels["service"] = String(row["service"]);
    return labels;
  }
  const labels: Record<string, string> = {};
  metric.aggregation.by.forEach((name, i) => {
    const value = row[`g${i}`];
    if (value !== null && value !== undefined && value !== "") labels[name] = String(value);
  });
  return labels;
};

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The labels in the order of their names */
const entriesOf = (labels: Record<string, string>): [string, string][] => Object.entries(labels).sort(([a], [b]) => compare(a, b));

/** The order of two sets of labels: name by name, then value by value. A set with fewer labels comes first. */
const compareLabels = (a: Record<string, string>, b: Record<string, string>): number => {
  const left = entriesOf(a).flat();
  const right = entriesOf(b).flat();
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const order = compare(left[i]!, right[i]!);
    if (order !== 0) return order;
  }
  return left.length - right.length;
};

/**
 * This function runs a LogQL query on the log records of the store. A log query gives the records of the window, the
 * newest first, up to `limit`. With `pages` or a `cursor`, it gives one page of them. A metric query gives at most `limit` series, with a point at each step from `since` to
 * the end. The end is `until`, or `nowMs` without it. It throws a `LogqlError` for a query that the sink cannot run.
 */
export const logql = (db: DatabaseSync, window: LogqlWindow, nowMs: number): LogqlAnswer => {
  const plan = compileLogql(window.query);
  addFunctions(db);
  if (plan.metric === null) {
    if (window.pages === true || window.cursor !== undefined) {
      const page = logPageOf(db, logsFilter(plan, window), window);
      return { kind: "logs", records: page.logs, total: page.total, next: page.next };
    }
    const sql = logsSql(plan, window);
    return { kind: "logs", records: readTransaction(db, () => logsOf(db, db.prepare(sql.sql).all(...sql.params))) };
  }
  const metric = plan.metric;
  const stepMs = window.stepMs ?? defaultStep(window, nowMs);
  const sql = seriesSql(plan, window, nowMs, stepMs);
  const byKey = new Map<string, { labels: Record<string, string>; points: SampleView[] }>();
  for (const row of db.prepare(sql.sql).all(...sql.params)) {
    const labels = labelsOf(row, metric);
    const key = JSON.stringify(entriesOf(labels));
    let series = byKey.get(key);
    if (series === undefined) {
      series = { labels, points: [] };
      byKey.set(key, series);
    }
    series.points.push({ timeMs: Number(row["timeMs"]), value: Number(row["value"]) });
  }
  const sorted = [...byKey.values()].sort((a, b) => compareLabels(a.labels, b.labels));
  return { kind: "series", stepMs, series: sorted.slice(0, window.limit), truncated: sorted.length > window.limit };
};
