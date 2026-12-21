/**
 * The checks of the query of a panel, with no React and no browser API. A panel has a query in one of three languages:
 * PromQL for metrics, LogQL for logs and TraceQL for traces. `checkQuery` finds the problems of a query before a run,
 * each with its position in the query: brackets and quotes that do not close, label matchers that are not correct,
 * ranges that are not durations, functions that the language does not have, a LogQL query with no stream selector and
 * a TraceQL query with no span set. The sink does the full parse: a query with no problem here can still fail there.
 */
import { PROMQL_EXAMPLES } from "./metrics.ts";
import { LOGQL_EXAMPLES, type QueryExample } from "./model.ts";
import { TRACEQL_EXAMPLES } from "./traceql.ts";

/** The query languages of a panel */
export const QUERY_LANGS = ["promql", "logql", "traceql"] as const;

/** One language of `QUERY_LANGS` */
export type QueryLang = (typeof QUERY_LANGS)[number];

/** The name of each language */
export const LANG_TITLES: Readonly<Record<QueryLang, string>> = { promql: "PromQL (metrics)", logql: "LogQL (logs)", traceql: "TraceQL (traces)" };

/** The example queries of each language, for the buttons of the query editor */
export const QUERY_SNIPPETS: Readonly<Record<QueryLang, readonly QueryExample[]>> = { promql: PROMQL_EXAMPLES, logql: LOGQL_EXAMPLES, traceql: TRACEQL_EXAMPLES };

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
