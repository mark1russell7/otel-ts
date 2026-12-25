/**
 * PromQL queries over the metric points of the store. The grammar of Prometheus (`@prometheus-io/lezer-promql`) parses
 * the query. Then each query compiles to one SQLite query. The answer is a set of series on a step.
 *
 * The sink supports a subset of PromQL. A query with a different function or operation gets a `PromqlError` with its
 * position.
 *
 * The series of the store follow the rules of Prometheus for OTLP. A sum or a gauge is a series with the name of the
 * metric. A histogram gives three series: `<name>_count`, `<name>_sum` and `<name>_bucket`. Each bucket has the label
 * `le` and the cumulative count of its bucket.
 */
import type { DatabaseSync } from "node:sqlite";
import { parser } from "@prometheus-io/lezer-promql";
import { errorType } from "@mark1russell7/otel-ts/error-kind";
import { ATTR_DB_COLLECTION_NAME, ATTR_DB_OPERATION_NAME, ATTR_DB_QUERY_SUMMARY, ATTR_DB_SYSTEM_NAME, ATTR_ERROR_TYPE, DB_SYSTEM_NAME_VALUE_SQLITE } from "@mark1russell7/otel-ts/semconv";
import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import type { RE2JS } from "re2js";
import { MAX_PATTERN, MAX_POINTS, MAX_PROGRAM, MAX_QUERY, MAX_RANGE_MS, type LogqlSeries, type SeriesView, type SqlPart, type SqlValue } from "./logql.ts";
import { windowProblems, type ExemplarView, type Window } from "./query.ts";
import { resourceLabelReader, resourceLabels } from "./resource-labels.ts";
import { defaultStepMs, jsonPathOf, nanosOf, pointCount, re2Of } from "./tables.ts";

/** The lookback of an instant selector: the newest point of a series in the last 5 minutes, as in Prometheus */
export const PROMQL_LOOKBACK_MS = 300_000;

/** A PromQL query that the sink cannot run. `position` is the index of the first character of the problem in the query. */
export class PromqlError extends Error {
  /** The index of the first character of the problem in the query, from 0 */
  readonly position: number;

  constructor(message: string, position: number) {
    super(`${message} (at position ${position})`);
    this.name = "PromqlError";
    this.position = position;
  }
}

/** The window of a PromQL query: the window of the other queries, the query, and the step or the time */
export interface PromqlWindow extends Window {
  readonly query: string;
  /** The time between two points of a series, in milliseconds. The default gives approximately 100 points. */
  readonly stepMs?: number | undefined;
  /** The time of an instant query, in milliseconds since the epoch. With it, the answer has one point for each series. */
  readonly timeMs?: number | undefined;
}

/** The answer of a PromQL query: the series, in the order of the text of their labels. It has the shape of a LogQL metric answer. */
export type PromqlAnswer = LogqlSeries;

/**
 * The compiled form of a PromQL query: common table expressions of SQL. Each one reads the expressions before it,
 * `steps(t)` and `win(lo, hi, service)`. The expression `result` has the columns `t`, `labels` and `value`.
 */
export interface PromqlPlan {
  readonly ctes: readonly SqlPart[];
  readonly result: string;
}

type Node = ReturnType<typeof parser.parse>["topNode"];

/** A scalar has a value. A vector is the name of a table expression with the columns `t`, `labels` and `value`. */
type Expr = { readonly kind: "scalar"; readonly value: number } | { readonly kind: "vector"; readonly from: string };

/** The state of one compile: the query text and the table expressions so far */
interface Compile {
  readonly text: string;
  readonly ctes: SqlPart[];
  /** The offset of a selector in an operation, by the position of the selector */
  readonly offsets: Map<number, number>;
  /** True when the labels of a series also come from its resource */
  readonly byResource: boolean;
}

/** One matcher of a selector */
interface Matcher {
  readonly label: string;
  readonly op: "=" | "!=" | "=~" | "!~";
  readonly value: string;
}

/** A selector: its matchers, its offset and its range. The metric name is a matcher of `__name__`. */
interface Selector {
  readonly matchers: readonly Matcher[];
  readonly offsetMs: number;
  /** The range of a range selector, or null for an instant selector */
  readonly rangeMs: number | null;
}

const part = (sql: string, ...params: SqlValue[]): SqlPart => ({ sql, params });

/** The pattern of a label name of PromQL. Only such a name goes into a JSON path. */
const LABEL_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The label name of an attribute key: each character that is not a letter, a digit or `_` becomes `_` */
const labelNameOf = (key: string): string => key.replace(/[^A-Za-z0-9_]/g, "_");

const childrenOf = (node: Node): Node[] => {
  const list: Node[] = [];
  for (let child = node.firstChild; child !== null; child = child.nextSibling) if (child.name !== "LineComment") list.push(child);
  return list;
};

const sourceText = (c: Compile, node: Node): string => c.text.slice(node.from, node.to);

/** The error of a node that the grammar accepts and the sink cannot run */
const unsupported = (c: Compile, node: Node): PromqlError => {
  const word = sourceText(c, node).trim().split(/[\s({[]/)[0] ?? "";
  return new PromqlError(`the sink does not support "${word.slice(0, 40)}"`, node.from);
};

/** This function adds a table expression and gives its name. */
const add = (c: Compile, sql: string, params: readonly SqlValue[] = [], materialized = false): string => {
  const name = `q${c.ctes.length}`;
  c.ctes.push({ sql: `${name} AS ${materialized ? "MATERIALIZED " : ""}(${sql})`, params });
  return name;
};

const ESCAPES: Readonly<Record<string, string>> = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\\": "\\", "'": "'", '"': '"' };

/**
 * The text of a string of PromQL. It is a raw string in back quotes, or a string in double or single quotes with the
 * escapes of Go. The sink reads `\x` and octal escapes only for ASCII characters.
 */
const stringOf = (c: Compile, node: Node): string => {
  const raw = sourceText(c, node);
  const body = raw.slice(1, -1);
  if (raw.startsWith("`")) return body;
  let text = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch !== "\\") {
      text += ch;
      continue;
    }
    const at = i;
    const next = body[++i] ?? "";
    const simple = ESCAPES[next];
    if (simple !== undefined) {
      text += simple;
      continue;
    }
    const digits = next === "x" ? 2 : next === "u" ? 4 : next === "U" ? 8 : 0;
    const hex = body.slice(i + 1, i + 1 + digits);
    const octal = body.slice(i, i + 3);
    let code = -1;
    if (digits > 0 && hex.length === digits && /^[0-9a-fA-F]+$/.test(hex)) {
      code = parseInt(hex, 16);
      i += digits;
    } else if (/^[0-7]{3}$/.test(octal)) {
      code = parseInt(octal, 8);
      i += 2;
    }
    const ascii = next === "x" || /[0-7]/.test(next);
    if (code < 0 || code > 0x10ffff || (ascii && code > 0x7f) || (code >= 0xd800 && code <= 0xdfff)) {
      throw new PromqlError("the string has an escape that the sink cannot read", node.from + 1 + at);
    }
    text += String.fromCodePoint(code);
  }
  return text;
};

/** This function compiles a pattern of a query in RE2, or throws a `PromqlError` at its position. */
const checkPattern = (pattern: string, position: number): RE2JS => {
  const re = re2Of(pattern, MAX_PATTERN, MAX_PROGRAM);
  if (typeof re === "string") throw new PromqlError(re, position);
  return re;
};

const DURATION_UNITS: Readonly<Record<string, number>> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000, y: 31_536_000_000 };

/** The milliseconds of a duration of PromQL, for example `5m`, `1h30m`, `-5m` or `90` (seconds) */
const durationOf = (c: Compile, node: Node, signed: boolean): number => {
  const text = sourceText(c, node);
  const sign = text.startsWith("-") ? -1 : 1;
  const unsigned = text.replace(/^[+-]/, "");
  let ms = 0;
  if (/^\d+(\.\d+)?$/.test(unsigned)) ms = Number(unsigned) * 1000;
  else {
    let read = 0;
    for (const match of unsigned.matchAll(/(\d+)(ms|s|m|h|d|w|y)/g)) {
      if (match.index !== read) break;
      ms += Number(match[1]) * DURATION_UNITS[match[2]!]!;
      read += match[0].length;
    }
    if (read !== unsigned.length || read === 0) ms = Number.NaN;
  }
  ms *= sign;
  const valid = Number.isSafeInteger(ms) && Math.abs(ms) <= MAX_RANGE_MS && (signed || ms > 0);
  if (!valid) throw new PromqlError(signed ? "the offset must be a duration of at most 30d" : "the range must be a duration from 1ms to 30d", node.from);
  return ms;
};

/** The value of a number literal: a decimal or hexadecimal number, `Inf`, `NaN`, or a duration in seconds */
const numberLiteralOf = (c: Compile, node: Node): number => {
  const text = sourceText(c, node).trim();
  const sign = text.startsWith("-") ? -1 : 1;
  const unsigned = text.replace(/^[+-]/, "");
  if (/^0x[0-9a-f]+$/i.test(unsigned)) return sign * parseInt(unsigned.slice(2), 16);
  if (/^inf$/i.test(unsigned)) return sign * Infinity;
  if (/^nan$/i.test(unsigned)) return Number.NaN;
  if (/^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(unsigned)) return sign * Number(unsigned);
  return durationOf(c, node, true) / 1000;
};

const MATCH_OPS: Readonly<Record<string, Matcher["op"]>> = { EqlSingle: "=", Neq: "!=", EqlRegex: "=~", NeqRegex: "!~" };

/** The label name of a `LabelName` or a `QuotedLabelName`. A quoted name gets each character that is not a letter, a digit or `_` as `_`. */
const labelOf = (c: Compile, node: Node): string => {
  const name = node.name === "QuotedLabelName" ? labelNameOf(stringOf(c, node.firstChild ?? node)) : sourceText(c, node);
  if (!LABEL_NAME.test(name)) throw new PromqlError(`the label name ${JSON.stringify(name.slice(0, 40))} is not a label name: use letters, digits and _`, node.from);
  return name;
};

/** This function gives the matchers of a vector selector, with the metric name as a matcher of `__name__`. */
const matchersOf = (c: Compile, node: Node): Matcher[] => {
  const matchers: Matcher[] = [];
  const visit = (at: Node): void => {
    for (const child of childrenOf(at)) {
      if (child.name === "Identifier") matchers.push({ label: "__name__", op: "=", value: sourceText(c, child) });
      else if (child.name === "LabelMatchers") visit(child);
      else if (child.name === "QuotedLabelName") matchers.push({ label: "__name__", op: "=", value: stringOf(c, child.firstChild ?? child) });
      else if (child.name === "UnquotedLabelMatcher" || child.name === "QuotedLabelMatcher") {
        const [nameNode, opNode, valueNode] = childrenOf(child);
        const op = opNode?.firstChild === null || opNode?.firstChild === undefined ? undefined : MATCH_OPS[opNode.firstChild.name];
        if (nameNode === undefined || op === undefined || valueNode?.name !== "StringLiteral") throw unsupported(c, child);
        const value = stringOf(c, valueNode);
        if (op === "=~" || op === "!~") checkPattern(value, valueNode.from);
        matchers.push({ label: labelOf(c, nameNode), op, value });
      } else throw unsupported(c, child);
    }
  };
  visit(node);
  // As in Prometheus, a selector needs a matcher that does not match the empty text. Thus no query reads all the points.
  const empty = (m: Matcher): boolean => {
    if (m.op === "=") return m.value === "";
    if (m.op === "!=") return m.value !== "";
    const matches = checkPattern(m.value, node.from).matches("");
    return m.op === "=~" ? matches : !matches;
  };
  if (matchers.every(empty)) throw new PromqlError("a selector must have a metric name, or a matcher that does not match the empty text", node.from);
  return matchers;
};

/**
 * The points of the store as the series of Prometheus. Each branch gives the columns `time_ns`, `name`, `service`,
 * `attributes`, `le`, `value` and `start_ns`. A bucket has the cumulative count of all the buckets up to its bound.
 */
const BRANCHES: readonly { readonly suffix: string; readonly sql: string }[] = [
  {
    suffix: "",
    sql: "SELECT p.time_ns AS time_ns, p.metric AS name, p.service AS service, p.attributes AS attributes, NULL AS le, p.value AS value, p.start_ns AS start_ns FROM points p WHERE p.histogram IS NULL",
  },
  {
    suffix: "_count",
    sql: "SELECT p.time_ns, p.metric || '_count', p.service, p.attributes, NULL, CAST(json_extract(p.histogram, '$.count') AS REAL), p.start_ns FROM points p WHERE p.histogram IS NOT NULL",
  },
  { suffix: "_sum", sql: "SELECT p.time_ns, p.metric || '_sum', p.service, p.attributes, NULL, p.value, p.start_ns FROM points p WHERE p.histogram IS NOT NULL" },
  {
    suffix: "_bucket",
    sql: `SELECT p.time_ns, p.metric || '_bucket', p.service, p.attributes, COALESCE(json_extract(p.histogram, printf('$.explicitBounds[%d]', b.key)), '+Inf'),
      SUM(b.value) OVER (PARTITION BY p.rowid ORDER BY b.key), p.start_ns FROM points p, json_each(p.histogram, '$.bucketCounts') b WHERE p.histogram IS NOT NULL`,
  },
];

/**
 * The GLOB pattern of a metric name. Each `_` also matches a `.`. Thus `http_server_duration` also reads the metric
 * `http.server.duration` of OpenTelemetry. The prefix before the first `_` keeps the index of the names in use.
 */
const nameGlob = (name: string): string => name.replace(/[[*?]/g, (ch) => `[${ch}]`).replaceAll("_", "[_.]");

/** The condition of a matcher of `=` or `!=` on the metric name in one branch, or null when the branch cannot match */
const nameCondition = (suffix: string, matcher: Matcher): SqlPart | null | "none" => {
  const fits = matcher.value.endsWith(suffix);
  const glob = part("p.metric GLOB ?", nameGlob(matcher.value.slice(0, matcher.value.length - suffix.length)));
  if (matcher.op === "=") return fits ? glob : null;
  return fits ? { ...glob, sql: `NOT (${glob.sql})` } : "none";
};

/** The condition of a matcher on the text of the labels. A missing label has the value "". */
const labelCondition = (matcher: Matcher): SqlPart => {
  const value = "COALESCE(json_extract(labels, ?), '')";
  const path = jsonPathOf(matcher.label);
  if (matcher.op === "=") return part(`${value} = ?`, path, matcher.value);
  if (matcher.op === "!=") return part(`${value} != ?`, path, matcher.value);
  return part(`promql_match(?, ${value}) = ${matcher.op === "=~" ? 1 : 0}`, matcher.value, path);
};

/**
 * The SQL of the text of the labels of a point. With `byResource`, the function also gets the attributes of the
 * resource of the point. Without it, the SQL reads no resource, thus the setting has no cost when it is off.
 */
const labelsCall = (byResource: boolean, name: string, service: string, attributes: string, le: string, resourceId: string): string =>
  byResource
    ? `promql_resource_labels(${name}, ${service}, ${attributes}, ${le}, (SELECT r.attributes FROM resources r WHERE r.id = ${resourceId}))`
    : `promql_labels(${name}, ${service}, ${attributes}, ${le})`;

/**
 * This function adds the points of a selector: the points from `spanMs` before the first step to the last step. The offset
 * moves the two ends back. The service of the window and the metric name filter the table. The other matchers filter
 * the labels.
 */
const pointsOf = (c: Compile, selector: Selector, spanMs: number): string => {
  const times = part(
    " AND p.time_ns > (SELECT lo FROM win) - ? AND p.time_ns <= (SELECT hi FROM win) - ? AND ((SELECT service FROM win) = '' OR p.service = (SELECT service FROM win))",
    nanosOf(selector.offsetMs + spanMs),
    nanosOf(selector.offsetMs),
  );
  const isName = (m: Matcher): boolean => m.label === "__name__" && (m.op === "=" || m.op === "!=");
  const arms: SqlPart[] = [];
  for (const branch of BRANCHES) {
    const names = selector.matchers.filter(isName).map((m) => nameCondition(branch.suffix, m));
    if (names.includes(null)) continue;
    const conditions = names.filter((n): n is SqlPart => n !== null && n !== "none");
    const read = c.byResource ? branch.sql.replace(" FROM points p", ", p.resource_id AS resource_id FROM points p") : branch.sql;
    arms.push({
      sql: `${read}${times.sql}${conditions.map((n) => ` AND ${n.sql}`).join("")}`,
      params: [...times.params, ...conditions.flatMap((n) => n.params)],
    });
  }
  const labels = selector.matchers.filter((m) => !isName(m)).map(labelCondition);
  const union = arms.length === 0 ? part("SELECT NULL AS time_ns, NULL AS name, NULL AS service, NULL AS attributes, NULL AS le, NULL AS value, NULL AS start_ns, NULL AS resource_id WHERE 0") : {
    sql: arms.map((a) => a.sql).join(" UNION ALL "),
    params: arms.flatMap((a) => a.params),
  };
  return add(
    c,
    `SELECT time_ns, labels, value, start_ns FROM (SELECT time_ns, ${labelsCall(c.byResource, "name", "service", "attributes", "le", "resource_id")} AS labels, value, start_ns FROM (${union.sql}))
       WHERE value IS NOT NULL${labels.map((l) => ` AND ${l.sql}`).join("")}`,
    [...union.params, ...labels.flatMap((l) => l.params)],
    true,
  );
};

/** This function adds an instant selector: at each step, the newest point of each series in the lookback. */
const instantOf = (c: Compile, selector: Selector): string => {
  const points = pointsOf(c, selector, PROMQL_LOOKBACK_MS);
  return add(
    c,
    `SELECT t, labels, value FROM (SELECT s.t AS t, b.labels AS labels, b.value AS value, ROW_NUMBER() OVER (PARTITION BY s.t, b.labels ORDER BY b.time_ns DESC) AS rn
       FROM steps s JOIN ${points} b ON b.time_ns > s.t - ? AND b.time_ns <= s.t - ?) WHERE rn = 1`,
    [nanosOf(selector.offsetMs + PROMQL_LOOKBACK_MS), nanosOf(selector.offsetMs)],
  );
};

/** The range functions that the sink runs */
type RangeFunction = "rate" | "irate" | "increase";

/**
 * This function adds a range function. At each step t, the range has the points in (t - range, t], moved back by the
 * offset. A drop of the value is a reset of the counter, as in Prometheus. A counter was 0 at the start time that its
 * sender gives. When that time is in the range, the range has a zero there, from the first step that has a point of that
 * start. Prometheus does the same with a created timestamp. A series needs two points in the range, and the zero is one.
 * `rate` and `increase` extrapolate to the ends of the range with the rules of Prometheus. The interval of the points
 * comes from the points of the sender only, because the first point can come right after the start.
 */
const rangeFunctionOf = (c: Compile, fn: RangeFunction, selector: Selector): Expr => {
  const rangeMs = selector.rangeMs!;
  const points = pointsOf(c, selector, rangeMs);
  const start = nanosOf(selector.offsetMs + rangeMs);
  const end = nanosOf(selector.offsetMs);
  // `seen_ns` is the time from which a step can know the row: the first point of its start for a zero
  // An observable counter of the SDK has its first point at its start. That point is not 0, so it gets no zero beside it.
  const counted = add(
    c,
    `SELECT time_ns, time_ns AS seen_ns, labels, value, 0 AS zero FROM ${points}
       UNION ALL SELECT start_ns, MIN(time_ns), labels, 0, 1 FROM ${points}
         WHERE start_ns IS NOT NULL AND (labels, start_ns) NOT IN (SELECT labels, time_ns FROM ${points}) GROUP BY labels, start_ns`,
    [],
    true,
  );
  const ranges = add(
    c,
    `SELECT s.t AS t, b.labels AS labels, b.zero AS zero, b.time_ns AS ts, b.value AS v, LAG(b.value) OVER w AS pv, LAG(b.time_ns) OVER w AS pt,
       ROW_NUMBER() OVER w AS ra, ROW_NUMBER() OVER (PARTITION BY s.t, b.labels ORDER BY b.time_ns DESC) AS rd
       FROM steps s JOIN ${counted} b ON b.time_ns > s.t - ? AND b.seen_ns <= s.t - ?
       WINDOW w AS (PARTITION BY s.t, b.labels ORDER BY b.time_ns)`,
    [start, end],
  );
  // The first and the last point, the sum of the values before each reset, and the point before the last point
  const sums = add(
    c,
    `SELECT t, json_remove(labels, '$.__name__') AS labels, MIN(ts) AS t1, MAX(ts) AS t2,
       MAX(CASE WHEN ra = 1 THEN v END) AS v1, MAX(CASE WHEN rd = 1 THEN v END) AS v2,
       SUM(CASE WHEN v < pv THEN pv ELSE 0 END) AS resets, MAX(CASE WHEN rd = 1 THEN pv END) AS lv, MAX(CASE WHEN rd = 1 THEN pt END) AS lt,
       SUM(1 - zero) AS m, MIN(CASE WHEN zero = 0 THEN ts END) AS s1
       FROM ${ranges} GROUP BY t, labels HAVING COUNT(*) >= 2`,
  );
  if (fn === "irate") return { kind: "vector", from: add(c, `SELECT t, labels, (CASE WHEN v2 < lv THEN v2 ELSE v2 - lv END) / ((t2 - lt) / 1e9) AS value FROM ${sums}`) };
  // The extrapolation of Prometheus: to each end of the range, or half of the mean interval when the points stop
  // before the end. A counter does not go below zero.
  const divisor = fn === "rate" ? rangeMs / 1000 : 1;
  return {
    kind: "vector",
    from: add(
      c,
      `SELECT t, labels, d * (si + MIN(CASE WHEN ds0 >= av * 1.1 THEN av / 2 ELSE ds0 END, CASE WHEN d > 0 AND v1 >= 0 THEN si * v1 / d ELSE 9e999 END)
         + CASE WHEN de0 >= av * 1.1 THEN av / 2 ELSE de0 END) / si / ? AS value
       FROM (SELECT t, labels, v1, v2 - v1 + resets AS d, (t2 - t1) / 1e9 AS si, CASE WHEN m > 1 THEN (t2 - s1) / 1e9 / (m - 1) ELSE 0 END AS av,
         (t1 - (t - ?)) / 1e9 AS ds0, ((t - ?) - t2) / 1e9 AS de0 FROM ${sums})`,
      [divisor, start, end],
    ),
  };
};

/** This function gives the selector of a range function: a range selector, with an offset or without it. */
const rangeSelectorOf = (c: Compile, node: Node | undefined, call: Node): Selector => {
  let offsetMs = 0;
  let at = node;
  if (at?.name === "OffsetExpr") {
    const [inner, , duration] = childrenOf(at);
    if (duration === undefined) throw unsupported(c, at);
    offsetMs = durationOf(c, duration, true);
    at = inner;
  }
  if (at?.name !== "MatrixSelector") throw new PromqlError("the argument must be a range selector, for example x[5m]", (at ?? call).from);
  const [vector, range, ...rest] = childrenOf(at);
  if (vector?.name !== "VectorSelector" || range?.name !== "DurationExpr" || rest.length > 0) throw unsupported(c, at);
  return { matchers: matchersOf(c, vector), offsetMs, rangeMs: durationOf(c, range, false) };
};

const FUNCTIONS: Readonly<Record<string, RangeFunction | "histogram_quantile" | "vector">> = {
  Rate: "rate",
  Irate: "irate",
  Increase: "increase",
  HistogramQuantile: "histogram_quantile",
  Vector: "vector",
};

/**
 * This function adds `histogram_quantile`: the quantile of the buckets of each series, with the rules of Prometheus.
 * The series are the labels without `le`. The buckets need the bound `+Inf`. The value grows linearly in a bucket.
 */
const quantileOf = (c: Compile, q: number, from: string, position: number): Expr => {
  if (!(q >= 0 && q <= 1)) throw new PromqlError("the quantile must be a number from 0 to 1", position);
  // The buckets of the same bound add up, and a count is at least the count of each bucket below it.
  const buckets = add(
    c,
    `SELECT t, g, le, MAX(c) OVER (PARTITION BY t, g ORDER BY le ROWS UNBOUNDED PRECEDING) AS c
       FROM (SELECT t, g, le, SUM(c) AS c FROM (SELECT t, json_remove(labels, '$.le', '$.__name__') AS g,
         CASE json_extract(labels, '$.le') WHEN '+Inf' THEN 9e999 ELSE CAST(json_extract(labels, '$.le') AS REAL) END AS le, value AS c
         FROM ${from} WHERE json_extract(labels, '$.le') IS NOT NULL) GROUP BY t, g, le)`,
  );
  const ordered = add(
    c,
    `SELECT t, g, le, c, LAG(le) OVER w AS ple, LAG(c) OVER w AS pc, COUNT(*) OVER p AS n, MAX(c) OVER p AS total, MAX(le) OVER p AS top
       FROM ${buckets} WINDOW w AS (PARTITION BY t, g ORDER BY le), p AS (PARTITION BY t, g)`,
  );
  // The bucket of the quantile is the first bucket with a count of at least q * total.
  return {
    kind: "vector",
    from: add(
      c,
      `SELECT t, g AS labels, CASE WHEN le = 9e999 THEN ple WHEN ple IS NULL AND le <= 0 THEN le
         ELSE COALESCE(ple, 0) + (le - COALESCE(ple, 0)) * (? * total - COALESCE(pc, 0)) / (c - COALESCE(pc, 0)) END AS value
       FROM ${ordered} WHERE top = 9e999 AND n >= 2 AND total > 0 AND c >= ? * total AND (pc IS NULL OR pc < ? * total)`,
      [q, q, q],
    ),
  };
};

/** This function compiles a call of a function. */
const functionOf = (c: Compile, node: Node): Expr => {
  const [identifier, body] = childrenOf(node);
  const fn = identifier?.firstChild === null || identifier?.firstChild === undefined ? undefined : FUNCTIONS[identifier.firstChild.name];
  if (identifier === undefined || body === undefined || fn === undefined) throw unsupported(c, node);
  const args = childrenOf(body);
  if (fn === "histogram_quantile") {
    const [qNode, vNode] = args;
    if (args.length !== 2 || qNode === undefined || vNode === undefined) throw new PromqlError("histogram_quantile needs two arguments: a quantile and a vector", body.from);
    const q = exprOf(c, qNode);
    const v = exprOf(c, vNode);
    if (q.kind !== "scalar") throw new PromqlError("the quantile must be a number", qNode.from);
    if (v.kind !== "vector") throw new PromqlError("the second argument must be a vector", vNode.from);
    return quantileOf(c, q.value, v.from, qNode.from);
  }
  if (fn === "vector") {
    const number = args.length === 1 ? exprOf(c, args[0]!) : undefined;
    if (number?.kind !== "scalar") throw new PromqlError("vector needs one argument: a number", body.from);
    return { kind: "vector", from: add(c, "SELECT t, '{}' AS labels, ? AS value FROM steps", [number.value]) };
  }
  if (args.length !== 1) throw new PromqlError(`${fn} needs one argument: a range selector`, body.from);
  return rangeFunctionOf(c, fn, rangeSelectorOf(c, args[0], node));
};

/**
 * The labels of a series with only the given names. The keys are in the order of their names. A missing label gives no
 * key, because `json_patch` drops each null.
 */
const onlyLabels = (labels: readonly string[]): SqlPart => {
  const names = [...new Set(labels)].sort();
  if (names.length === 0) return part("'{}'");
  return part(`json_patch('{}', json_object(${names.map(() => "?, json_extract(labels, ?)").join(", ")}))`, ...names.flatMap((n) => [n, jsonPathOf(n)]));
};

/** The labels of a series without the given names. `from` is the column of the labels. */
const withoutLabels = (labels: readonly string[], from = "labels"): SqlPart =>
  labels.length === 0 ? part(from) : part(`json_remove(${from}, ${labels.map(() => "?").join(", ")})`, ...labels.map(jsonPathOf));

const AGGREGATIONS: Readonly<Record<string, string>> = { Sum: "SUM", Avg: "AVG", Min: "MIN", Max: "MAX", Count: "COUNT" };

/** This function compiles an aggregation: `sum`, `avg`, `min`, `max` or `count`, with `by`, `without` or neither. */
const aggregationOf = (c: Compile, node: Node): Expr => {
  let op: string | undefined;
  let modifier: { readonly by: boolean; readonly labels: readonly string[] } | undefined;
  let body: Node | undefined;
  for (const child of childrenOf(node)) {
    if (child.name === "AggregateOp") {
      op = child.firstChild === null ? undefined : AGGREGATIONS[child.firstChild.name];
      if (op === undefined) throw unsupported(c, child);
    } else if (child.name === "AggregateModifier") {
      const [kind, grouping] = childrenOf(child);
      const labels = grouping === undefined ? [] : childrenOf(grouping).map((n) => labelOf(c, n));
      modifier = { by: kind?.name === "By", labels };
    } else if (child.name === "FunctionCallBody") body = child;
    else throw unsupported(c, child);
  }
  const args = body === undefined ? [] : childrenOf(body);
  if (op === undefined || body === undefined || args.length !== 1) throw unsupported(c, node);
  const inner = exprOf(c, args[0]!);
  if (inner.kind !== "vector") throw new PromqlError("an aggregation needs a vector", args[0]!.from);
  const key = modifier === undefined ? part("'{}'") : modifier.by ? onlyLabels(modifier.labels) : withoutLabels([...modifier.labels, "__name__"]);
  const value = op === "COUNT" ? "COUNT(*)" : `${op}(value)`;
  return { kind: "vector", from: add(c, `SELECT t, k AS labels, ${value} AS value FROM (SELECT t, ${key.sql} AS k, value FROM ${inner.from}) GROUP BY t, k`, key.params) };
};

const ARITHMETIC: Readonly<Record<string, string>> = { Pow: "^", Mul: "*", Div: "/", Mod: "%", Add: "+", Sub: "-" };
const COMPARISONS: Readonly<Record<string, string>> = { Eql: "=", Neq: "!=", Gtr: ">", Gte: ">=", Lss: "<", Lte: "<=" };

/** This function gives the value of an operation of arithmetic, as Prometheus computes it with floats. */
const arithmetic = (op: string, a: number, b: number): number => {
  switch (op) {
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      return a / b;
    case "%":
      return a % b;
    default:
      return a ** b;
  }
};

const compareNumbers = (op: string, a: number, b: number): boolean =>
  op === "=" ? a === b : op === "!=" ? a !== b : op === ">" ? a > b : op === ">=" ? a >= b : op === "<" ? a < b : a <= b;

const SET_OPERATORS: ReadonlySet<string> = new Set(["And", "Or", "Unless"]);

/** How the series of two vectors make pairs. With no modifier, each label except the name must be equal. */
interface Matching {
  /** True for `on`: only the labels of the list must be equal. False for `ignoring`: each other label must be equal. */
  readonly on: boolean;
  readonly labels: readonly string[];
  /** The side that can have many series for one series of the other side, or null when each pair is one to one */
  readonly many: "left" | "right" | null;
  /** The labels that the result takes from the side with one series */
  readonly include: readonly string[];
}

/** This function reads the modifier of an operation: `on` or `ignoring`, then `group_left` or `group_right`. */
const matchingOf = (c: Compile, clause: Node | undefined): Matching => {
  const matching = { on: false, labels: [] as string[], many: null as Matching["many"], include: [] as string[] };
  for (const child of clause === undefined ? [] : childrenOf(clause)) {
    if (child.name === "On" || child.name === "Ignoring") matching.on = child.name === "On";
    else if (child.name === "GroupLeft" || child.name === "GroupRight") matching.many = child.name === "GroupLeft" ? "left" : "right";
    else if (child.name === "GroupingLabels") {
      const names = childrenOf(child);
      for (const name of names) {
        const label = labelOf(c, name);
        if (matching.many !== null && matching.on && matching.labels.includes(label)) throw new PromqlError(`the label "${label}" cannot be in the list of on and in the list of the group`, name.from);
        (matching.many === null ? matching.labels : matching.include).push(label);
      }
    } else throw unsupported(c, child);
  }
  return matching;
};

/** The key of a series in a matching: two series make a pair when their keys are equal */
const matchKey = (matching: Matching): SqlPart => (matching.on ? onlyLabels(matching.labels) : withoutLabels([...matching.labels, "__name__"]));

/** This function compiles `and`, `or` and `unless`. The points of the left side keep their labels and their values. */
const setOperationOf = (c: Compile, op: string, left: string, right: string, matching: Matching): Expr => {
  const key = matchKey(matching);
  const pick = (from: string, not: string, other: string): SqlPart =>
    part(`SELECT t, labels, value FROM ${from} WHERE (t, ${key.sql}) ${not}IN (SELECT t, ${key.sql} FROM ${other})`, ...key.params, ...key.params);
  if (op !== "Or") {
    const picked = pick(left, op === "Unless" ? "NOT " : "", right);
    return { kind: "vector", from: add(c, picked.sql, picked.params) };
  }
  // The query reads the left side two times, so the side is a table.
  const first = add(c, `SELECT t, labels, value FROM ${left}`, [], true);
  const rest = pick(right, "NOT ", first);
  return { kind: "vector", from: add(c, `SELECT t, labels, value FROM ${first} UNION ALL ${rest.sql}`, rest.params) };
};

/**
 * This function compiles an operation between two vectors with the rules of Prometheus. At each step, a series of one side
 * makes a pair with the series of the other side that has the same key. A series with no pair gives no point. A key with
 * two series on the side of one is an error of the query: `promql_many` throws it when the query runs.
 */
const vectorPairsOf = (c: Compile, opNode: Node, left: string, right: string, matching: Matching, isBool: boolean): Expr => {
  const arith = ARITHMETIC[opNode.name];
  const compare = COMPARISONS[opNode.name];
  const key = matchKey(matching);
  const [manySide, oneSide] = matching.many === "right" ? [right, left] : [left, right];
  const single = (group: string, problem: string): SqlPart => part(`COUNT(*) = 1 OR promql_many(${group}, ?, ?)`, problem, opNode.from);
  const oneIs = matching.many === "right" ? "left" : "right";
  const unique = single("k", `the ${oneIs} side has more than one series for`);
  const one = add(
    c,
    `SELECT t, k, MAX(labels) AS labels, MAX(value) AS value FROM (SELECT t, ${key.sql} AS k, labels, value FROM ${oneSide}) GROUP BY t, k HAVING ${unique.sql}`,
    [...key.params, ...unique.params],
    true,
  );
  const [a, b] = matching.many === "right" ? ["o.value", "m.value"] : ["m.value", "o.value"];
  const pairs = add(
    c,
    `SELECT m.t AS t, m.k AS k, m.labels AS labels, o.labels AS other, ${a} AS a, ${b} AS b FROM (SELECT t, ${key.sql} AS k, labels, value FROM ${manySide}) m JOIN ${one} o ON o.t = m.t AND o.k = m.k`,
    key.params,
  );
  const value = arith !== undefined ? part("promql_arith(?, a, b)", arith) : part(isBool ? `CASE WHEN a ${compare} b THEN 1.0 ELSE 0.0 END` : "a");
  const where = arith === undefined && !isBool ? ` WHERE a ${compare} b` : "";
  // Only a comparison without bool keeps the name of the metric.
  const name = arith !== undefined || isBool ? ["__name__"] : [];
  if (matching.many === null) {
    // One to one: the result has the labels of the matching only.
    const labels = matching.on ? withoutLabels(name, "k") : withoutLabels([...matching.labels, ...name]);
    const alone = single("k", "the left side has more than one series, and the query has no group_left, for");
    return {
      kind: "vector",
      from: add(c, `SELECT t, MAX(l) AS labels, MAX(value) AS value FROM (SELECT t, k, ${labels.sql} AS l, ${value.sql} AS value FROM ${pairs}${where}) GROUP BY t, k HAVING ${alone.sql}`, [...labels.params, ...value.params, ...alone.params]),
    };
  }
  const base = withoutLabels(name);
  const labels = matching.include.length === 0 ? base : part(`promql_include(${base.sql}, other, ?)`, ...base.params, JSON.stringify(matching.include));
  const alone = single("l", "the labels of the group give more than one series for");
  return {
    kind: "vector",
    from: add(c, `SELECT t, l AS labels, MAX(value) AS value FROM (SELECT t, ${labels.sql} AS l, ${value.sql} AS value FROM ${pairs}${where}) GROUP BY t, l HAVING ${alone.sql}`, [...labels.params, ...value.params, ...alone.params]),
  };
};

/** This function compiles an operation of two scalars, of a vector and a scalar, or of two vectors. */
const binaryOf = (c: Compile, node: Node): Expr => {
  const children = childrenOf(node);
  const [leftNode, opNode] = children;
  const rightNode = children[children.length - 1];
  if (leftNode === undefined || opNode === undefined || rightNode === undefined || children.length < 3) throw unsupported(c, node);
  const middle = children.slice(2, -1);
  const clause = middle.find((n) => n.name === "MatchingModifierClause");
  const matching = matchingOf(c, clause);
  const isBool = middle.some((n) => n.name === "BoolModifier");
  const isSet = SET_OPERATORS.has(opNode.name);
  const arith = ARITHMETIC[opNode.name];
  const compare = COMPARISONS[opNode.name];
  if (arith === undefined && compare === undefined && !isSet) throw unsupported(c, opNode);
  if (compare === undefined && isBool) throw new PromqlError("bool is only for a comparison", opNode.from);
  const left = exprOf(c, leftNode);
  const right = exprOf(c, rightNode);
  if (left.kind === "vector" && right.kind === "vector") {
    if (!isSet) return vectorPairsOf(c, opNode, left.from, right.from, matching, isBool);
    if (matching.many !== null) throw new PromqlError(`"${sourceText(c, opNode)}" takes no group_left and no group_right`, clause!.from);
    return setOperationOf(c, opNode.name, left.from, right.from, matching);
  }
  if (isSet) throw new PromqlError(`"${sourceText(c, opNode)}" needs a vector on each side`, opNode.from);
  if (clause !== undefined) throw new PromqlError(`"${sourceText(c, clause).split(/[\s(]/)[0]}" needs a vector on each side`, clause.from);
  if (left.kind === "scalar" && right.kind === "scalar") {
    if (arith !== undefined) return { kind: "scalar", value: arithmetic(arith, left.value, right.value) };
    if (!isBool) throw new PromqlError("a comparison of two numbers needs bool", opNode.from);
    return { kind: "scalar", value: compareNumbers(compare!, left.value, right.value) ? 1 : 0 };
  }
  const vector = left.kind === "vector" ? left.from : right.kind === "vector" ? right.from : "";
  const scalar = left.kind === "scalar" ? left.value : right.kind === "scalar" ? right.value : 0;
  const operands = left.kind === "vector" ? ["value", "?"] : ["?", "value"];
  if (arith !== undefined) {
    const sql = `SELECT t, json_remove(labels, '$.__name__') AS labels, promql_arith(?, ${operands[0]}, ${operands[1]}) AS value FROM ${vector}`;
    return { kind: "vector", from: add(c, sql, [arith, scalar]) };
  }
  const condition = `${operands[0]} ${compare} ${operands[1]}`;
  // Without bool, a comparison keeps the points that it holds for, with their values and labels.
  if (!isBool) return { kind: "vector", from: add(c, `SELECT t, labels, value FROM ${vector} WHERE ${condition}`, [scalar]) };
  return { kind: "vector", from: add(c, `SELECT t, json_remove(labels, '$.__name__') AS labels, CASE WHEN ${condition} THEN 1.0 ELSE 0.0 END AS value FROM ${vector}`, [scalar]) };
};

/** This function gives the last operand of an operation, for example `c` of `a + b * c`. */
const lastOperandOf = (node: Node): Node => {
  const last = childrenOf(node).at(-1);
  return last !== undefined && (node.name === "BinaryExpr" || node.name === "UnaryExpr") ? lastOperandOf(last) : node;
};

/** This function compiles an expression to a scalar or to a table expression of a vector. */
const exprOf = (c: Compile, node: Node): Expr => {
  switch (node.name) {
    case "NumberDurationLiteral":
      return { kind: "scalar", value: numberLiteralOf(c, node) };
    case "ParenExpr": {
      const inner = childrenOf(node);
      if (inner.length !== 1) throw unsupported(c, node);
      return exprOf(c, inner[0]!);
    }
    case "UnaryExpr": {
      const [op, inner] = childrenOf(node);
      if (op === undefined || inner === undefined) throw unsupported(c, node);
      const value = exprOf(c, inner);
      if (sourceText(c, op) !== "-") return value;
      if (value.kind === "scalar") return { kind: "scalar", value: -value.value };
      return { kind: "vector", from: add(c, `SELECT t, json_remove(labels, '$.__name__') AS labels, -value AS value FROM ${value.from}`) };
    }
    case "VectorSelector":
      return { kind: "vector", from: instantOf(c, { matchers: matchersOf(c, node), offsetMs: c.offsets.get(node.from) ?? 0, rangeMs: null }) };
    case "OffsetExpr": {
      const [inner, , duration] = childrenOf(node);
      if (inner?.name === "MatrixSelector") throw new PromqlError("a range selector must be the argument of rate, irate or increase", inner.from);
      if (inner !== undefined && duration !== undefined && (inner.name === "BinaryExpr" || inner.name === "UnaryExpr")) {
        // In PromQL, an offset is for the selector before it. The grammar gives the full operation, so the last operand takes it.
        const last = lastOperandOf(inner);
        if (last.name !== "VectorSelector") throw unsupported(c, last);
        const parent = node.parent;
        if (parent?.name === "BinaryExpr" && parent.firstChild?.from === node.from) throw new PromqlError("put the selector and its offset in parentheses", last.from);
        c.offsets.set(last.from, durationOf(c, duration, true));
        return exprOf(c, inner);
      }
      if (inner?.name !== "VectorSelector" || duration === undefined) throw unsupported(c, node);
      return { kind: "vector", from: instantOf(c, { matchers: matchersOf(c, inner), offsetMs: durationOf(c, duration, true), rangeMs: null }) };
    }
    case "MatrixSelector":
      throw new PromqlError("a range selector must be the argument of rate, irate or increase", node.from);
    case "SubqueryExpr":
      throw new PromqlError("the sink does not support a subquery", node.from);
    case "StepInvariantExpr": {
      const at = childrenOf(node).find((n) => n.name === "At") ?? node;
      throw new PromqlError(`the sink does not support "@"`, at.from);
    }
    case "FunctionCall":
      return functionOf(c, node);
    case "AggregateExpr":
      return aggregationOf(c, node);
    case "BinaryExpr":
      return binaryOf(c, node);
    default:
      throw unsupported(c, node);
  }
};

/**
 * This function compiles a PromQL query to a plan: common table expressions of SQL. It throws a `PromqlError` with
 * the position of the problem in two cases: the query does not parse, or the sink cannot run the query. With
 * `byResource`, the labels of a series also come from its resource (`setResourceLabels`).
 */
export const compilePromql = (query: string, byResource = false): PromqlPlan => {
  if (query.length > MAX_QUERY) throw new PromqlError(`the query must have at most ${MAX_QUERY} characters`, MAX_QUERY);
  const tree = parser.parse(query);
  let bad: number | undefined;
  tree.iterate({
    enter: (node) => {
      if (bad !== undefined) return false;
      if (node.type.isError) bad = node.from;
      return undefined;
    },
  });
  if (bad !== undefined) throw new PromqlError("the query is not valid PromQL", bad);
  const c: Compile = { text: query, ctes: [], offsets: new Map(), byResource };
  const top = childrenOf(tree.topNode);
  if (top.length !== 1) throw new PromqlError("the query is not valid PromQL", top[1]?.from ?? 0);
  const expr = exprOf(c, top[0]!);
  // A scalar is a series with no labels, with the same value at each step.
  const result = expr.kind === "scalar" ? add(c, "SELECT t, '{}' AS labels, ? AS value FROM steps", [expr.value]) : expr.from;
  return { ctes: c.ctes, result };
};

/** The first and the last step of a query: `time` for an instant query, else from `since` to `until` or the time of the request */
const spanOf = (window: PromqlWindow, nowMs: number): { readonly startMs: number; readonly endMs: number } =>
  window.timeMs === undefined ? { startMs: window.sinceMs, endMs: window.untilMs ?? nowMs } : { startMs: window.timeMs, endMs: window.timeMs };

/** This function gives the problems of a window of a PromQL query. The receiver answers a window with problems with 400. */
export const promqlWindowProblems = (window: PromqlWindow, nowMs: number): string[] => {
  const problems = windowProblems(window);
  if (window.query.trim() === "" || window.query.length > MAX_QUERY) problems.push(`query must be a PromQL query of 1 to ${MAX_QUERY} characters`);
  if (window.timeMs !== undefined && !(Number.isFinite(window.timeMs) && window.timeMs >= 0)) problems.push("time must be a time in milliseconds from 0");
  if (window.stepMs !== undefined && window.timeMs === undefined) {
    const { startMs, endMs } = spanOf(window, nowMs);
    if (!(Number.isSafeInteger(window.stepMs) && window.stepMs >= 1)) problems.push("step must be a whole number of milliseconds from 1");
    else if (pointCount(startMs, endMs, window.stepMs) > MAX_POINTS) problems.push(`step must give at most ${MAX_POINTS} points in the window`);
  }
  return problems;
};

/**
 * This function gives the SQL of a plan: the points of at most `limit` series. The order is the text of their
 * labels, then of their times. It reads one more series than `limit`, thus the caller knows when the answer is cut.
 * A point that is not a finite number is not in the result.
 */
export const promqlSql = (plan: PromqlPlan, window: PromqlWindow, nowMs: number, stepMs: number): SqlPart => {
  const { startMs, endMs } = spanOf(window, nowMs);
  const step = nanosOf(Math.max(1, stepMs));
  const head = part(
    "win(lo, hi, service) AS (SELECT ?, ?, ?),\nsteps(t) AS (SELECT lo FROM win UNION ALL SELECT t + ? FROM steps WHERE t + ? <= (SELECT hi FROM win))",
    nanosOf(startMs),
    nanosOf(endMs),
    window.service ?? "",
    step,
    step,
  );
  const ctes = [head, ...plan.ctes];
  const result = `r AS MATERIALIZED (SELECT t, labels, value FROM ${plan.result} WHERE value IS NOT NULL AND abs(value) <= 1.7976931348623157e308)`;
  return {
    sql: `WITH RECURSIVE ${ctes.map((p) => p.sql).join(",\n")},\n${result}
SELECT t / 1000000 AS timeMs, labels, value FROM r WHERE labels IN (SELECT DISTINCT labels FROM r ORDER BY labels LIMIT ?) ORDER BY labels, t`,
    params: [...ctes.flatMap((p) => p.params), window.limit + 1],
  };
};

/**
 * The text of the labels of a point: the attributes, `le`, `service` and `__name__`, in the order of their names.
 * `base` has the labels of the resource. An attribute of the point wins over a label of the resource with the same name.
 */
const labelsText = (name: unknown, service: unknown, attributes: unknown, le: unknown, base: Readonly<Record<string, string>> = {}): string => {
  const labels: Record<string, string> = { ...base };
  const parsed: unknown = typeof attributes === "string" ? JSON.parse(attributes) : {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    // As in Prometheus, a label with an empty value is the same as no label.
    if (text !== "") labels[labelNameOf(key)] = text;
  }
  if (le !== null && le !== undefined) labels["le"] = String(le);
  labels["service"] = String(service);
  labels["__name__"] = String(name);
  const names = Object.keys(labels).sort();
  return JSON.stringify(Object.fromEntries(names.map((n) => [n, labels[n]])));
};

/** The labels of a series, with the labels of a list from the other series. An empty label of the other series is no label. */
const includeLabels = (labels: unknown, other: unknown, include: unknown): string => {
  const names = new Set(JSON.parse(String(include)) as string[]);
  const own = Object.entries(JSON.parse(String(labels)) as Record<string, string>).filter(([name]) => !names.has(name));
  const from = Object.entries(JSON.parse(String(other)) as Record<string, string>).filter(([name]) => names.has(name));
  return JSON.stringify(Object.fromEntries([...own, ...from].sort(([x], [y]) => (x < y ? -1 : 1))));
};

const withFunctions = new WeakSet<DatabaseSync>();

/** This function adds the functions of PromQL to a connection, once. They run in SQL, thus the one SQL query keeps the aggregations. */
const addFunctions = (db: DatabaseSync): void => {
  if (withFunctions.has(db)) return;
  const options = { deterministic: true, directOnly: true };
  db.function("promql_match", options, (pattern, text) => {
    if (typeof pattern !== "string" || typeof text !== "string") return 0;
    const re = re2Of(pattern, MAX_PATTERN, MAX_PROGRAM);
    return typeof re !== "string" && re.matches(text) ? 1 : 0;
  });
  db.function("promql_labels", options, (name, service, attributes, le) => labelsText(name, service, attributes, le));
  const ofResource = resourceLabelReader(resourceLabels(db));
  db.function("promql_resource_labels", options, (name, service, attributes, le, resource) => labelsText(name, service, attributes, le, ofResource(resource)));
  db.function("promql_arith", options, (op, a, b) => (typeof op === "string" && typeof a === "number" && typeof b === "number" ? arithmetic(op, a, b) : null));
  db.function("promql_include", options, includeLabels);
  db.function("promql_many", options, (key, problem, position) => {
    throw new PromqlError(`${String(problem)} ${String(key).slice(0, 200)}`, Number(position));
  });
  withFunctions.add(db);
};

const tracer = () => trace.getTracer("@mark1russell7/otel-sink");

/** The span attribute with the resource attributes that are labels. A store with no such label has no attribute. */
const resourceLabelAttribute = (db: DatabaseSync): { readonly "otel_sink.promql.resource_labels"?: string[] } => {
  const keys = resourceLabels(db);
  return keys.length === 0 ? {} : { "otel_sink.promql.resource_labels": [...keys] };
};

/** This function runs a PromQL query with no span. `promql` gives it its span. */
const run = (db: DatabaseSync, window: PromqlWindow, nowMs: number): PromqlAnswer => {
  const plan = compilePromql(window.query, resourceLabels(db).length > 0);
  addFunctions(db);
  const { startMs, endMs } = spanOf(window, nowMs);
  const stepMs = window.timeMs === undefined ? (window.stepMs ?? defaultStepMs(startMs, endMs)) : 0;
  const sql = promqlSql(plan, window, nowMs, stepMs);
  const series: { labels: Record<string, string>; points: { timeMs: number; value: number }[] }[] = [];
  let last: string | undefined;
  for (const row of db.prepare(sql.sql).all(...sql.params)) {
    const labels = String(row["labels"]);
    if (labels !== last) {
      series.push({ labels: JSON.parse(labels) as Record<string, string>, points: [] });
      last = labels;
    }
    series[series.length - 1]!.points.push({ timeMs: Number(row["timeMs"]), value: Number(row["value"]) });
  }
  return { kind: "series", stepMs, series: series.slice(0, window.limit) as SeriesView[], truncated: series.length > window.limit };
};

/**
 * This function runs a PromQL query on the metric points of the store. It gives at most `limit` series, with a point
 * at each step from `since` to the end. The end is `until`, or `nowMs` without it. With `time`, it gives one point for
 * each series at that time, and `stepMs` is 0. Each query is one span `promql points` with the names of the semantic
 * conventions of databases. It throws a `PromqlError` for a query that the sink cannot run.
 */
export const promql = (db: DatabaseSync, window: PromqlWindow, nowMs: number): PromqlAnswer =>
  tracer().startActiveSpan(
    "promql points",
    {
      kind: SpanKind.CLIENT,
      attributes: {
        [ATTR_DB_SYSTEM_NAME]: DB_SYSTEM_NAME_VALUE_SQLITE,
        [ATTR_DB_OPERATION_NAME]: "promql",
        [ATTR_DB_COLLECTION_NAME]: "points",
        [ATTR_DB_QUERY_SUMMARY]: "promql points",
      },
    },
    (span) => {
      try {
        const answer = run(db, window, nowMs);
        span.setAttributes({
          "otel_sink.promql.series": answer.series.length,
          "otel_sink.promql.points": answer.series.reduce((sum, s) => sum + s.points.length, 0),
          "otel_sink.promql.step_ms": answer.stepMs,
          ...resourceLabelAttribute(db),
          "otel_sink.promql.truncated": answer.truncated,
        });
        return answer;
      } catch (error) {
        span.setAttribute(ATTR_ERROR_TYPE, errorType(error));
        // The position of a refused query is a number on the span, thus a view can point at the problem.
        if (error instanceof PromqlError) span.setAttribute("otel_sink.promql.error_position", error.position);
        span.recordException(error instanceof Error ? error : String(error));
        span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) });
        throw error;
      } finally {
        span.end();
      }
    },
  );

/** The most exemplars of one answer of `promqlExemplars`. A point keeps 16 at most, thus this is 625 full points or more. */
export const MAX_EXEMPLARS = 10_000;

/** The exemplars of one series: the labels of the series, and its exemplars in the order of their times */
export interface ExemplarSeries {
  readonly labels: { readonly [name: string]: string };
  readonly exemplars: readonly ExemplarView[];
}

/** The answer of `promqlExemplars`: the series that have exemplars, in the order of the text of their labels */
export interface PromqlExemplars {
  readonly kind: "exemplars";
  readonly series: readonly ExemplarSeries[];
  /** True when the window has more than `limit` series or more than `MAX_EXEMPLARS` exemplars */
  readonly truncated: boolean;
}

/**
 * The exemplars of the points as the series of Prometheus. Each branch gives the name and the `le` of the series of an
 * exemplar. As in Prometheus, the exemplar of a histogram is on the bucket that holds its value: the smallest bound that
 * is not less than the value, else `+Inf`. The count and the sum of a histogram have the same exemplars.
 */
const EXEMPLAR_BRANCHES: readonly { readonly suffix: string; readonly name: string; readonly le: string; readonly where: string }[] = [
  { suffix: "", name: "p.metric", le: "NULL", where: "p.histogram IS NULL" },
  { suffix: "_count", name: "p.metric || '_count'", le: "NULL", where: "p.histogram IS NOT NULL" },
  { suffix: "_sum", name: "p.metric || '_sum'", le: "NULL", where: "p.histogram IS NOT NULL" },
  {
    suffix: "_bucket",
    name: "p.metric || '_bucket'",
    le: "COALESCE((SELECT MIN(b.value) FROM json_each(p.histogram, '$.explicitBounds') b WHERE b.value >= json_extract(e.value, '$.value')), '+Inf')",
    where: "p.histogram IS NOT NULL",
  },
];

/**
 * This function gives the selectors of a query. It compiles the query first, thus a query that `promql` refuses gets
 * the same `PromqlError`.
 */
const selectorsOf = (query: string): Matcher[][] => {
  compilePromql(query);
  const c: Compile = { text: query, ctes: [], offsets: new Map(), byResource: false };
  const found: Matcher[][] = [];
  parser.parse(query).iterate({
    enter: (ref) => {
      if (ref.name !== "VectorSelector") return undefined;
      found.push(matchersOf(c, ref.node));
      return false;
    },
  });
  return found;
};

/**
 * This function gives the SQL of the exemplars of the selectors. A point is in the window from `since` to the end plus
 * the lookback, because a point comes after its exemplars. An exemplar is in the window from `since` to the end. The
 * order is the text of the labels of a series, then the time of an exemplar.
 */
const exemplarSql = (selectors: readonly Matcher[][], window: PromqlWindow, nowMs: number, byResource: boolean): SqlPart => {
  const { startMs, endMs } = spanOf(window, nowMs);
  const isName = (m: Matcher): boolean => m.label === "__name__" && (m.op === "=" || m.op === "!=");
  const service = window.service ?? "";
  const parts: SqlPart[] = [];
  for (const selector of selectors) {
    const arms: SqlPart[] = [];
    for (const branch of EXEMPLAR_BRANCHES) {
      const names = selector.filter(isName).map((m) => nameCondition(branch.suffix, m));
      if (names.includes(null)) continue;
      const conditions = names.filter((n): n is SqlPart => n !== null && n !== "none");
      arms.push({
        sql: `SELECT ${labelsCall(byResource, branch.name, "p.service", "p.attributes", branch.le, "p.resource_id")} AS labels, CAST(json_extract(e.value, '$.timeNs') AS INTEGER) AS time_ns,
            json_extract(e.value, '$.value') AS value, json_extract(e.value, '$.traceId') AS trace_id, json_extract(e.value, '$.spanId') AS span_id,
            json_extract(e.value, '$.attributes') AS attributes
          FROM points p, json_each(p.exemplars) e
          WHERE p.exemplars IS NOT NULL AND ${branch.where} AND p.time_ns >= ? AND p.time_ns <= ? AND (? = '' OR p.service = ?)${conditions.map((n) => ` AND ${n.sql}`).join("")}`,
        params: [nanosOf(startMs), nanosOf(endMs + PROMQL_LOOKBACK_MS), service, service, ...conditions.flatMap((n) => n.params)],
      });
    }
    if (arms.length === 0) continue;
    const labels = selector.filter((m) => !isName(m)).map(labelCondition);
    parts.push({
      sql: `SELECT * FROM (${arms.map((a) => a.sql).join(" UNION ALL ")}) WHERE time_ns >= ? AND time_ns <= ?${labels.map((l) => ` AND ${l.sql}`).join("")}`,
      params: [...arms.flatMap((a) => a.params), nanosOf(startMs), nanosOf(endMs), ...labels.flatMap((l) => l.params)],
    });
  }
  if (parts.length === 0) return part("SELECT NULL AS labels, NULL AS time_ns, NULL AS value, NULL AS trace_id, NULL AS span_id, NULL AS attributes WHERE 0");
  // UNION drops an exemplar that two selectors both read.
  return {
    sql: `SELECT labels, time_ns / 1000000 AS timeMs, value, trace_id AS traceId, span_id AS spanId, attributes FROM (${parts.map((p) => p.sql).join(" UNION ")})
      ORDER BY labels, time_ns, trace_id, span_id LIMIT ?`,
    params: [...parts.flatMap((p) => p.params), MAX_EXEMPLARS + 1],
  };
};

/** This function reads the exemplars of a query with no span. `promqlExemplars` gives it its span. */
const readExemplars = (db: DatabaseSync, window: PromqlWindow, nowMs: number): PromqlExemplars => {
  const selectors = selectorsOf(window.query);
  addFunctions(db);
  const sql = exemplarSql(selectors, window, nowMs, resourceLabels(db).length > 0);
  const rows = db.prepare(sql.sql).all(...sql.params);
  const series: { labels: Record<string, string>; exemplars: ExemplarView[] }[] = [];
  let last: string | undefined;
  for (const row of rows.slice(0, MAX_EXEMPLARS)) {
    const labels = String(row["labels"]);
    if (labels !== last) {
      series.push({ labels: JSON.parse(labels) as Record<string, string>, exemplars: [] });
      last = labels;
    }
    series[series.length - 1]!.exemplars.push({
      timeMs: Number(row["timeMs"]),
      value: row["value"] === null ? null : Number(row["value"]),
      traceId: String(row["traceId"]),
      spanId: row["spanId"] === null ? null : String(row["spanId"]),
      attributes: row["attributes"] === null ? {} : (JSON.parse(String(row["attributes"])) as ExemplarView["attributes"]),
    });
  }
  return { kind: "exemplars", series: series.slice(0, window.limit), truncated: rows.length > MAX_EXEMPLARS || series.length > window.limit };
};

/**
 * This function gives the exemplars of the series that a PromQL query reads: the exemplars of the points of each
 * selector of the query, from `since` to `until` or `nowMs`. Each exemplar names the trace of a sample measurement, so
 * a chart can put a mark at its time and value, and a click on the mark opens the trace. The function ignores `step`,
 * `time`, the ranges and the offsets of the query, as the `query_exemplars` API of Prometheus does. It gives at most
 * `limit` series and `MAX_EXEMPLARS` exemplars. Each call is one span `promql exemplars`. It throws a `PromqlError` for
 * a query that `promql` refuses.
 */
export const promqlExemplars = (db: DatabaseSync, window: PromqlWindow, nowMs: number): PromqlExemplars =>
  tracer().startActiveSpan(
    "promql exemplars",
    {
      kind: SpanKind.CLIENT,
      attributes: {
        [ATTR_DB_SYSTEM_NAME]: DB_SYSTEM_NAME_VALUE_SQLITE,
        [ATTR_DB_OPERATION_NAME]: "promql exemplars",
        [ATTR_DB_COLLECTION_NAME]: "points",
        [ATTR_DB_QUERY_SUMMARY]: "promql exemplars points",
      },
    },
    (span) => {
      try {
        const answer = readExemplars(db, window, nowMs);
        span.setAttributes({
          "otel_sink.promql.series": answer.series.length,
          "otel_sink.promql.exemplars": answer.series.reduce((sum, s) => sum + s.exemplars.length, 0),
          ...resourceLabelAttribute(db),
          "otel_sink.promql.truncated": answer.truncated,
        });
        return answer;
      } catch (error) {
        span.setAttribute(ATTR_ERROR_TYPE, errorType(error));
        if (error instanceof PromqlError) span.setAttribute("otel_sink.promql.error_position", error.position);
        span.recordException(error instanceof Error ? error : String(error));
        span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) });
        throw error;
      } finally {
        span.end();
      }
    },
  );
