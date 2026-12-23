/**
 * The checks of the query of a panel, with no React and no browser API. A panel has a query in one of three languages:
 * PromQL for metrics, LogQL for logs and TraceQL for traces. `checkQuery` finds the problems of a query before a run,
 * each with its position in the query: brackets and quotes that do not close, label matchers that are not correct,
 * ranges that are not durations, functions that the language does not have, a LogQL query with no stream selector and
 * a TraceQL query with no span set. The sink does the full parse: a query with no problem here can still fail there.
 *
 * A host that lists traces with plain filters does not run TraceQL. `traceFilter` reads the part of TraceQL that such a
 * list answers, and it gives a problem for each other condition.
 *
 * This module is the entry `./query-check`. It has no import, so a page loads only these checks.
 */

/** The query languages of a panel */
export const QUERY_LANGS = ["promql", "logql", "traceql"] as const;

/** One language of `QUERY_LANGS` */
export type QueryLang = (typeof QUERY_LANGS)[number];

/** The name of each language */
export const LANG_TITLES: Readonly<Record<QueryLang, string>> = { promql: "PromQL (metrics)", logql: "LogQL (logs)", traceql: "TraceQL (traces)" };

/** One problem of a query: its position (the index of a character, from 0) and its words */
export interface QueryProblem {
  readonly at: number;
  readonly message: string;
}

/** The functions and the aggregations of PromQL */
export const PROMQL_FUNCTIONS: readonly string[] = [
  "sum", "min", "max", "avg", "group", "stddev", "stdvar", "count", "count_values", "bottomk", "topk", "quantile", "limitk", "limit_ratio",
  "abs", "absent", "absent_over_time", "ceil", "changes", "clamp", "clamp_max", "clamp_min", "day_of_month", "day_of_week", "day_of_year", "days_in_month",
  "delta", "deriv", "exp", "floor", "histogram_avg", "histogram_count", "histogram_fraction", "histogram_quantile", "histogram_stddev", "histogram_stdvar", "histogram_sum",
  "holt_winters", "double_exponential_smoothing", "hour", "idelta", "increase", "irate", "label_join", "label_replace", "ln", "log2", "log10", "minute", "month",
  "predict_linear", "rate", "resets", "round", "scalar", "sgn", "sort", "sort_desc", "sort_by_label", "sort_by_label_desc", "sqrt", "time", "timestamp", "vector", "year",
  "avg_over_time", "min_over_time", "max_over_time", "sum_over_time", "count_over_time", "quantile_over_time", "stddev_over_time", "stdvar_over_time", "last_over_time", "present_over_time", "mad_over_time",
  "acos", "acosh", "asin", "asinh", "atan", "atanh", "cos", "cosh", "sin", "sinh", "tan", "tanh", "deg", "rad", "pi",
];

/** The keywords of PromQL that a bracket can follow */
const PROMQL_KEYWORDS: readonly string[] = ["by", "without", "on", "ignoring", "group_left", "group_right", "bool", "offset", "and", "or", "unless"];

/** The functions, the aggregations and the stages of LogQL */
export const LOGQL_FUNCTIONS: readonly string[] = [
  "sum", "min", "max", "avg", "stddev", "stdvar", "count", "bottomk", "topk", "sort", "sort_desc",
  "rate", "count_over_time", "bytes_rate", "bytes_over_time", "absent_over_time", "rate_counter", "avg_over_time", "sum_over_time", "min_over_time", "max_over_time",
  "stdvar_over_time", "stddev_over_time", "quantile_over_time", "first_over_time", "last_over_time", "vector", "label_replace",
  "json", "logfmt", "regexp", "pattern", "unpack", "line_format", "label_format", "unwrap", "drop", "keep", "decolorize", "duration", "duration_seconds", "bytes",
];

/** The keywords of LogQL that a bracket can follow */
const LOGQL_KEYWORDS: readonly string[] = ["by", "without", "on", "ignoring", "group_left", "group_right", "bool", "offset", "and", "or", "unless"];

const OPEN: Readonly<Record<string, string>> = { "(": ")", "{": "}", "[": "]" };
const CLOSE: Readonly<Record<string, string>> = { ")": "(", "}": "{", "]": "[" };

/** The shape of a query: the problems of its brackets and quotes, and its text with no string and no comment */
interface Shape {
  readonly problems: QueryProblem[];
  /** The text with each string and comment as spaces, so the other checks do not read into them */
  readonly bare: string;
}

/** This function checks the brackets and the quotes of a query text, and gives the text with no string and no comment. */
const shapeOf = (text: string): Shape => {
  const problems: QueryProblem[] = [];
  const stack: { readonly char: string; readonly at: number }[] = [];
  let bare = "";
  let i = 0;
  while (i < text.length) {
    const char = text[i] as string;
    if (char === '"' || char === "'" || char === "`") {
      const start = i;
      i += 1;
      while (i < text.length && text[i] !== char) i += char !== "`" && text[i] === "\\" ? 2 : 1;
      if (i >= text.length) {
        problems.push({ at: start, message: `The quote ${char} at ${start + 1} does not close.` });
        bare += " ".repeat(text.length - start);
        break;
      }
      i += 1;
      bare += char + " ".repeat(i - start - 2) + char;
      continue;
    }
    if (char === "#") {
      const end = text.indexOf("\n", i);
      const stop = end < 0 ? text.length : end;
      bare += " ".repeat(stop - i);
      i = stop;
      continue;
    }
    if (Object.hasOwn(OPEN, char)) stack.push({ char, at: i });
    else if (Object.hasOwn(CLOSE, char)) {
      const top = stack.pop();
      if (top === undefined) problems.push({ at: i, message: `The bracket ${char} at ${i + 1} has no opening bracket.` });
      else if (top.char !== CLOSE[char]) {
        problems.push({ at: i, message: `The bracket ${char} at ${i + 1} closes the bracket ${top.char} at ${top.at + 1}.` });
        // The opening bracket stays open, so one wrong bracket gives one problem.
        stack.push(top);
      }
    }
    bare += char;
    i += 1;
  }
  for (const open of stack) problems.push({ at: open.at, message: `The bracket ${open.char} at ${open.at + 1} does not close.` });
  return { problems, bare };
};

/** The rule of one label matcher of PromQL and LogQL: a name, an operator and a quoted value */
const MATCHER = /^\s*[A-Za-z_][A-Za-z0-9_.]*\s*(=~|!~|!=|=)\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`)\s*$/;

/** This function gives the selectors `{...}` of a text with no string: the place and the inside of each. */
const selectorsOf = (text: string, bare: string): { readonly at: number; readonly inside: string }[] => {
  const out: { readonly at: number; readonly inside: string }[] = [];
  for (let i = 0; i < bare.length; i += 1) {
    if (bare[i] !== "{") continue;
    const end = bare.indexOf("}", i);
    if (end < 0) break;
    out.push({ at: i, inside: text.slice(i + 1, end) });
    i = end;
  }
  return out;
};

/** This function splits the inside of a selector at each comma outside a string. */
const splitMatchers = (inside: string): string[] => {
  const parts: string[] = [];
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < inside.length; i += 1) {
    const char = inside[i] as string;
    if (quote !== null) {
      if (char === "\\" && quote !== "`") i += 1;
      else if (char === quote) quote = null;
    } else if (char === '"' || char === "'" || char === "`") quote = char;
    else if (char === ",") {
      parts.push(inside.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(inside.slice(start));
  return parts.filter((part) => part.trim() !== "");
};

/** This function checks the matchers of each selector. */
const checkSelectors = (text: string, bare: string, problems: QueryProblem[]): number => {
  const selectors = selectorsOf(text, bare);
  for (const { at, inside } of selectors) {
    for (const part of splitMatchers(inside)) {
      if (!MATCHER.test(part)) problems.push({ at, message: `The matcher "${part.trim()}" is not a label, an operator (=, !=, =~ or !~) and a quoted value.` });
    }
  }
  return selectors.length;
};

/** This function finds each name before an opening bracket that is not a function or a keyword of the language. */
const checkFunctions = (bare: string, known: readonly string[], keywords: readonly string[], problems: QueryProblem[]): void => {
  const names = new Set([...known, ...keywords]);
  for (const match of bare.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
    const name = match[1] as string;
    const at = match.index;
    // A name after a dot or a pipe is a label or a stage, not a function.
    const before = bare.slice(0, at).trimEnd();
    if (before.endsWith(".")) continue;
    if (!names.has(name)) problems.push({ at, message: `The language has no function "${name}".` });
  }
};

/** The rule of a duration of a range, for example `5m` or `1h30m` */
const DURATION = /^(\d+(ms|s|m|h|d|w|y))+$/;

/** This function checks the range of each `[...]`. A subquery `[30m:1m]` has two durations. */
const checkRanges = (text: string, bare: string, problems: QueryProblem[]): void => {
  for (const match of bare.matchAll(/\[([^\]]*)\]/g)) {
    const inside = text.slice(match.index + 1, match.index + 1 + (match[1] as string).length).trim();
    const parts = inside.split(":");
    const good = parts.length <= 2 && DURATION.test(parts[0]?.trim() ?? "") && (parts.length === 1 || parts[1]?.trim() === "" || DURATION.test(parts[1]?.trim() ?? ""));
    if (!good) problems.push({ at: match.index, message: `The range [${inside}] is not a duration, for example [5m].` });
  }
};

/** This function gives the problems of a query in a language. A query with no problem gives an empty list. */
export const checkQuery = (lang: QueryLang, text: string): QueryProblem[] => {
  if (text.trim() === "") return [{ at: 0, message: "The query is empty." }];
  const { problems, bare } = shapeOf(text);
  if (problems.length > 0) return problems;
  if (lang === "traceql") {
    const at = text.length - text.trimStart().length;
    return text.trimStart().startsWith("{") ? [] : [{ at, message: "A TraceQL query starts with a span set in braces, for example { duration > 500ms }." }];
  }
  const selectors = checkSelectors(text, bare, problems);
  checkRanges(text, bare, problems);
  if (lang === "promql") checkFunctions(bare, PROMQL_FUNCTIONS, PROMQL_KEYWORDS, problems);
  else {
    checkFunctions(bare, LOGQL_FUNCTIONS, LOGQL_KEYWORDS, problems);
    if (selectors === 0) problems.push({ at: 0, message: 'A LogQL query needs a stream selector, for example {service="api"}.' });
  }
  return problems.sort((a, b) => a.at - b.at);
};

/** The fields of a condition of TraceQL that a filter of a list of traces has, by each form of their names */
const TRACE_FIELDS: ReadonlyMap<string, "service" | "name" | "duration" | "status"> = new Map([
  ["resource.service.name", "service"],
  [".service.name", "service"],
  ["service.name", "service"],
  ["name", "name"],
  ["span:name", "name"],
  ["duration", "duration"],
  ["span:duration", "duration"],
  ["traceDuration", "duration"],
  ["trace:duration", "duration"],
  ["status", "status"],
  ["span:status", "status"],
]);

/** The conditions of a list of traces that a TraceQL query gives. A text can name a variable as `$name`. */
export interface TraceConditions {
  readonly service?: string;
  readonly name?: string;
  /** True when the query takes only the spans with the status error */
  readonly failed?: boolean;
  /** The least duration, in whole milliseconds. A part of a millisecond rounds up. */
  readonly minMs?: number;
}

/** The answer of `traceFilter`: a filter, or the problems of the query */
export type TraceConditionsRead = { readonly filter: TraceConditions } | { readonly problems: QueryProblem[] };

/** The factor of each unit of a duration of TraceQL, to milliseconds */
const TO_MS: ReadonlyMap<string, number> = new Map([["ns", 1e-6], ["us", 1e-3], ["µs", 1e-3], ["ms", 1], ["s", 1000], ["m", 60_000], ["h", 3_600_000]]);

/** The problem of a query that is not one span set */
const NOT_ONE_SPAN_SET = "A filter of traces is one span set in braces, for example { duration > 500ms }.";

/** This function splits the inside of a span set at each `&&` outside a string, and it gives the place of each part. */
const conditionsOf = (inside: string, bare: string): { readonly at: number; readonly part: string }[] => {
  const out: { readonly at: number; readonly part: string }[] = [];
  let start = 0;
  for (let end = bare.indexOf("&&"); end >= 0; end = bare.indexOf("&&", start)) {
    out.push({ at: start, part: inside.slice(start, end) });
    start = end + 2;
  }
  out.push({ at: start, part: inside.slice(start) });
  return out;
};

/**
 * This function reads a TraceQL query as the filter of a list of traces: one span set `{ ... }` with conditions joined
 * by `&&`. The conditions are `resource.service.name = "..."`, `name = "..."`, `duration > 500ms` (or `>=`) and
 * `status = error`. Each other form gives a problem with its position, so a host does not run a query that it reads in part.
 */
export const traceFilter = (text: string): TraceConditionsRead => {
  const shape = shapeOf(text);
  if (shape.problems.length > 0) return { problems: shape.problems };
  const open = text.length - text.trimStart().length;
  const close = text.trimEnd().length - 1;
  const bare = shape.bare.slice(open + 1, close);
  if (text[open] !== "{" || text[close] !== "}" || close <= open || /[{}]/.test(bare)) return { problems: [{ at: open < text.length ? open : 0, message: NOT_ONE_SPAN_SET }] };
  const inside = text.slice(open + 1, close);
  if (inside.trim() === "") return { filter: {} };
  const pipe = bare.indexOf("|");
  if (pipe >= 0) return { problems: [{ at: open + 1 + pipe, message: "A filter of traces has only conditions joined by &&. It does not take || or a pipe." }] };
  const filter: { -readonly [Key in keyof TraceConditions]: TraceConditions[Key] } = {};
  const problems: QueryProblem[] = [];
  for (const { at: start, part } of conditionsOf(inside, bare)) {
    const at = open + 1 + start + (part.length - part.trimStart().length);
    const condition = /^\s*([A-Za-z_.:]+)\s*(=|>=|>)\s*("(?:[^"\\]|\\.)*"|[A-Za-z0-9_.µ$]+)\s*$/.exec(part);
    const [, key = "", op = "", raw = ""] = condition ?? [];
    const field = TRACE_FIELDS.get(key);
    if (field === undefined) {
      problems.push({ at, message: `A filter of traces does not have the condition "${part.trim()}". It has the service, the span name, a least duration and status = error.` });
      continue;
    }
    if ((field === "service" || field === "name") && op === "=" && raw.startsWith('"')) filter[field] = raw.slice(1, -1).replace(/\\(.)/g, "$1");
    else if (field === "status" && op === "=" && raw === "error") filter.failed = true;
    else if (field === "duration" && op !== "=") {
      const [, count, unit = ""] = /^(\d+(?:\.\d+)?)(ns|us|µs|ms|s|m|h)$/.exec(raw) ?? [];
      const factor = TO_MS.get(unit);
      if (factor === undefined) problems.push({ at, message: `The duration "${raw}" is not a number and a unit, for example 500ms.` });
      else filter.minMs = Math.ceil(Number(count) * factor);
    } else problems.push({ at, message: `A filter of traces does not have the condition "${part.trim()}". Use = with a quoted text, status = error or duration > 500ms.` });
  }
  return problems.length > 0 ? { problems } : { filter };
};
