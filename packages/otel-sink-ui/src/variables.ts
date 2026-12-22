/**
 * The variables of a dashboard, with no React and no browser API. The model follows the `templating` list of the JSON
 * model of a Grafana dashboard.
 *
 * - The kinds are `query`, `custom`, `constant`, `interval`, `textbox` and `adhoc`.
 * - A variable can take many values (`multi`), and it can have the value All (`includeAll`).
 * - The query of a variable can name other variables. These are chained variables: a variable loads after the variables
 *   that it names, and a change of a variable loads its dependents again.
 * - A query names a variable as `$name`, `${name}`, `${name:format}` or `[[name]]`. The formats are the formats of Grafana:
 *   `regex`, `pipe`, `csv`, `raw`, `text`, `glob`, `json`, `doublequote`, `singlequote` and `queryparam`.
 * - Ad hoc filters go into each selector with braces of each PromQL and LogQL query of the panels.
 * - Each value of each variable is in the link of the page as `var-<name>`. A multi value has one key for each value.
 */
import { stronglyConnectedComponents } from "@mark1russell7/collections/graph";
import { booleanOf, fieldOf, isRecord, numberOf, readArray, textOf } from "@mark1russell7/optional/read";
import { promqlParams, readPromql } from "./metrics.ts";
import { logqlParams, readLogql, type SinkParams, type SinkRoute, type TimeRange } from "./model.ts";

/** The kinds of a variable */
export const VARIABLE_KINDS = ["query", "custom", "constant", "interval", "textbox", "adhoc"] as const;

/** One kind of a variable */
export type VariableKind = (typeof VARIABLE_KINDS)[number];

/** The rule of one value of a variable: no quote, no space and no brace, so a value cannot change the form of a query. */
export const VARIABLE_VALUE: RegExp = /^[A-Za-z0-9_.:/@-]{0,120}$/;

/** The value All of a variable with `includeAll`. In the link, it is `var-<name>=$__all`. */
export const ALL = "$__all";

/** The rule of the text that a query gets for All, for example `.*` or `.+`: no quote, no space and no brace. */
export const ALL_VALUE: RegExp = /^[A-Za-z0-9_.:/@*+|-]{1,120}$/;

/** The rule of the name of a label of PromQL and LogQL. A query variable reads one label, and an ad hoc filter names one. */
export const LABEL_NAME: RegExp = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** The rule of the name of a variable: a letter, then letters, digits or `_`. A name that starts with `__` is a built-in name. */
export const VARIABLE_NAME: RegExp = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/** The operators of an ad hoc filter */
export const ADHOC_FILTER_OPS = ["=", "!=", "=~", "!~"] as const;

/** One operator of an ad hoc filter */
export type AdhocFilterOp = (typeof ADHOC_FILTER_OPS)[number];

/** One ad hoc filter: a label, an operator and a value */
export interface AdhocFilter {
  readonly key: string;
  readonly op: AdhocFilterOp;
  readonly value: string;
}

/** The value of a variable: a text, a list of texts (multi-value), or a list of ad hoc filters */
export type VariableValue = string | readonly string[] | readonly AdhocFilter[];

/** The most options of a variable, and the most values of a multi value */
export const OPTIONS_MAX = 200;

/** The most ad hoc filters of a variable */
export const FILTERS_MAX = 20;

/** The most copies of a repeated panel or row */
export const REPEAT_MAX = 50;

/** The longest regular expression of a query variable */
export const REGEX_MAX = 200;

/** The longest query of a query variable */
export const QUERY_MAX = 2000;

/** The choices of an interval variable when it gives none */
export const DEFAULT_INTERVALS: readonly string[] = ["1m", "10m", "30m", "1h", "6h", "12h", "1d", "7d"];

/** The value `auto` of an interval variable: the page calculates the interval from the time range. */
export const AUTO = "auto";

/** The formats of a value in a query, as `${name:format}` */
export const FORMATS = ["regex", "pipe", "csv", "raw", "text", "glob", "json", "doublequote", "singlequote", "queryparam"] as const;

/** One format of a value in a query */
export type ValueFormat = (typeof FORMATS)[number];

/** The query of a query variable: a PromQL or LogQL query and the label whose values are the options */
export interface VariableQuery {
  readonly lang: "promql" | "logql";
  /** The query text. It can be `label_values(<selector>, <label>)`, as in Grafana. It can name other variables. */
  readonly text: string;
  /** The label whose values are the options. A text `label_values(...)` gives it. */
  readonly label?: string | undefined;
}

/** A variable of a dashboard */
export interface DashboardVariable {
  readonly name: string;
  readonly kind: VariableKind;
  /** The text of the variable in the bar of the dashboard. With none, the bar shows the name. */
  readonly label?: string | undefined;
  /** `label` hides the text of the variable, and `variable` hides the variable from the bar. */
  readonly hide: "none" | "label" | "variable";
  /** True when the variable takes many values (`query`, `custom` and `interval`) */
  readonly multi: boolean;
  /** True when the variable has the value All (`query` and `custom`) */
  readonly includeAll: boolean;
  /** The text that a query gets for All, for example `.*`. With none, All gives each option. */
  readonly allValue?: string | undefined;
  /** The options of a `custom` or `interval` variable */
  readonly options: readonly string[];
  /** The query of a `query` variable */
  readonly query?: VariableQuery | undefined;
  /** A regular expression. Only the values that it matches are options. With a group, the option is the first group. */
  readonly regex?: string | undefined;
  /** The order of the options of a query variable */
  readonly sort: "none" | "asc" | "desc";
  /** `load` reads the options when the dashboard opens, and `range` also reads them at each change of the time range. */
  readonly refresh: "load" | "range";
  /** True when an `interval` variable has the option `auto` */
  readonly auto: boolean;
  /** The count of intervals in the time range for `auto` */
  readonly autoCount: number;
  /** The shortest interval of `auto`, in milliseconds */
  readonly autoMinMs: number;
  /** The value in the dashboard: the value when the link gives none */
  readonly current: VariableValue;
  /** The names of the variables that the query or the regular expression of this variable names */
  readonly deps: readonly string[];
}

/** The read of the variables of a dashboard: the variables, and the problem of each skipped part */
export interface VariablesRead {
  readonly variables: readonly DashboardVariable[];
  readonly problems: readonly string[];
}

const isText = (value: unknown): value is string => typeof value === "string";

/** This function tells if a value is an ad hoc filter with a good label, operator and value. */
export const isFilter = (value: unknown): value is AdhocFilter => {
  if (!isRecord(value)) return false;
  const { key, op, value: text } = value;
  return isText(key) && LABEL_NAME.test(key) && (ADHOC_FILTER_OPS as readonly unknown[]).includes(op) && isText(text) && VARIABLE_VALUE.test(text);
};

/** This function tells if a value of a variable is a list of ad hoc filters. An empty list is not. */
const isFilterList = (value: unknown): value is readonly AdhocFilter[] => Array.isArray(value) && value.length > 0 && value.every((item: unknown) => typeof item === "object");

/** The pattern of a reference to a variable: `$name`, `${name}`, `${name:format}` or `[[name]]` */
const REFERENCE = /\$([A-Za-z_][A-Za-z0-9_]*)|\$\{([A-Za-z_][A-Za-z0-9_]*)(?::([a-z]+))?\}|\[\[([A-Za-z_][A-Za-z0-9_]*)\]\]/g;

/** This function gives the names of the variables in a text. The built-in names `__*` are not in it. */
export const namesIn = (text: string): string[] => {
  const names = new Set<string>();
  for (const match of text.matchAll(REFERENCE)) {
    const name = match[1] ?? match[2] ?? match[4];
    if (name !== undefined && !name.startsWith("__")) names.add(name);
  }
  return [...names];
};

/** The units of an interval, in milliseconds */
const INTERVAL_UNITS: Readonly<Record<string, number>> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** This function gives the milliseconds of an interval text (a Grafana interval), for example 300000 for `5m`, or undefined. */
export const intervalMs = (text: string): number | undefined => {
  const match = /^(\d{1,9})(ms|s|m|h|d|w)$/.exec(text.trim());
  return match === null ? undefined : Number(match[1]) * (INTERVAL_UNITS[match[2] ?? ""] ?? 0);
};

/** The steps that `autoInterval` rounds up to */
const STEPS: readonly string[] = ["1s", "5s", "10s", "15s", "30s", "1m", "2m", "5m", "10m", "15m", "30m", "1h", "2h", "3h", "6h", "12h", "1d", "7d"];

/** This function gives an interval for a time range: the range over `count`, at least `minMs`, rounded up to a step. Grafana uses 30 and 10 seconds for `auto`. */
export const autoInterval = (rangeMs: number, count = 30, minMs = 10_000): string => {
  const want = Math.max(minMs, rangeMs / Math.max(1, count));
  return STEPS.find((step) => (intervalMs(step) ?? 0) >= want) ?? STEPS[STEPS.length - 1] ?? "7d";
};

/** This function reads a value of a variable from JSON: a text, a list of texts, or the ad hoc filters. A bad value gives undefined. */
const readValue = (value: unknown, kind: VariableKind, includeAll: boolean): VariableValue | undefined => {
  if (kind === "adhoc") return Array.isArray(value) ? value.map(filterOfJson).filter(isFilter).slice(0, FILTERS_MAX) : undefined;
  const good = (text: unknown): text is string => isText(text) && ((text === ALL && includeAll) || VARIABLE_VALUE.test(text));
  if (Array.isArray(value)) return value.filter(good).slice(0, OPTIONS_MAX);
  return good(value) ? value : undefined;
};

/** This function reads an ad hoc filter in the form of Grafana (`operator`) or of this model (`op`). */
const filterOfJson = (value: unknown): unknown => (isRecord(value) ? { key: value["key"], op: value["op"] ?? value["operator"], value: value["value"] } : value);

/** This function reads the options of a custom or interval variable: a text with commas, as in Grafana, or a list. */
const readOptions = (value: unknown): string[] | undefined => {
  const options = fieldOf(value, "options");
  const query = fieldOf(value, "query");
  const list = isText(query) && query.trim() !== "" ? query.split(",").map((item) => item.trim()) : readArray(options, (item) => (isRecord(item) ? item["value"] : item));
  return list?.filter((item): item is string => isText(item) && item !== "");
};

/** This function reads the query of a query variable: a text (Grafana), `{ query }` (Grafana) or `{ lang, text, label }`. */
const readVariableQuery = (value: unknown): VariableQuery | undefined => {
  const query = fieldOf(value, "query");
  const type = textOf(fieldOf(value, "datasource"), "type");
  const lang = textOf(query, "lang") ?? textOf(value, "lang") ?? (type === "loki" ? "logql" : "promql");
  const text = isText(query) ? query : (textOf(query, "text") ?? textOf(query, "query"));
  if (text === undefined || (lang !== "promql" && lang !== "logql")) return undefined;
  const label = textOf(query, "label");
  return { lang, text, ...(label === undefined ? {} : { label }) };
};

/** This function reads the sort of Grafana (0 none, an odd number up, an even number down) or a text. */
const readSort = (value: unknown): DashboardVariable["sort"] => {
  const sort = fieldOf(value, "sort");
  if (sort === "asc" || sort === "desc" || sort === "none") return sort;
  if (typeof sort !== "number" || sort <= 0) return "none";
  return sort % 2 === 1 ? "asc" : "desc";
};

/** This function reads the refresh of Grafana (2 on each change of the time range) or a text. */
const readRefresh = (value: unknown): DashboardVariable["refresh"] => {
  const refresh = fieldOf(value, "refresh");
  return refresh === 2 || refresh === "range" ? "range" : "load";
};

/** This function reads the shortest interval of `auto` in milliseconds, in the form of this model, or gives 10 s. */
const autoMinOf = (value: unknown): number => {
  const ms = numberOf(value, "autoMinMs");
  return ms === undefined || !Number.isFinite(ms) || ms < 1 ? 10_000 : Math.round(ms);
};

/** This function reads the hide of Grafana (1 the label, 2 the variable) or a text. */
const readHide = (value: unknown): DashboardVariable["hide"] => {
  const hide = fieldOf(value, "hide");
  if (hide === 1 || hide === "label") return "label";
  if (hide === 2 || hide === "variable") return "variable";
  return "none";
};

/** This function gives the query and the label of a query variable. A text `label_values(<selector>, <label>)` becomes a query that counts the series by the label. */
export const variableQueryText = (query: VariableQuery): { readonly text: string; readonly label: string } | { readonly problem: string } => {
  const match = /^\s*label_values\(\s*(?:(.+?)\s*,\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*$/s.exec(query.text);
  if (match !== null) {
    const label = match[2] ?? "";
    const selector = match[1] ?? `{${label}=~".+"}`;
    const inner = query.lang === "logql" ? `count_over_time(${selector}[$__range])` : selector;
    return { text: `count by (${label}) (${inner})`, label };
  }
  if (query.label === undefined || !LABEL_NAME.test(query.label)) return { problem: "a query variable needs the label of its options, or a query label_values(selector, label)" };
  return { text: query.text, label: query.label };
};

/** This function gives the problems of the settings of one variable, with no attention to the other variables. */
export const variableProblems = (variable: DashboardVariable): string[] => {
  const out: string[] = [];
  const at = `the variable ${variable.name}`;
  if (variable.kind === "custom" && variable.options.length === 0) out.push(`${at} is a custom list with no option`);
  if (variable.kind === "query") {
    const query = variable.query;
    if (query === undefined || query.text.trim() === "" || query.text.length > QUERY_MAX) out.push(`${at} is a query variable with no query of ${QUERY_MAX} characters or less`);
    else {
      const read = variableQueryText(query);
      if ("problem" in read) out.push(`${at}: ${read.problem}`);
    }
  }
  if (variable.regex !== undefined) {
    if (variable.regex.length > REGEX_MAX) out.push(`${at} has a regular expression of more than ${REGEX_MAX} characters`);
    else {
      try {
        new RegExp(variable.regex);
      } catch {
        out.push(`${at} has a regular expression that is not correct`);
      }
    }
  }
  return out;
};

/**
 * This function reads one variable, or gives the problem of the value. It reads the form of Grafana and the form that
 * it gives (`kind`, `autoCount`, `autoMinMs` and the value in `current`), so a saved dashboard keeps its variables.
 */
const readVariable = (value: unknown, index: number): DashboardVariable | string => {
  const name = textOf(value, "name");
  const kind = textOf(value, "type") ?? textOf(value, "kind");
  const where = name === undefined ? `variable ${index + 1}` : `the variable ${name}`;
  if (!isRecord(value)) return `variable ${index + 1} is not an object`;
  if (name === undefined || !VARIABLE_NAME.test(name)) return `${where} has a name that a query cannot name: use a letter, then letters, digits or _`;
  if (!(VARIABLE_KINDS as readonly unknown[]).includes(kind)) return `${where} has the type ${JSON.stringify(kind)}, which is not a kind of variable`;
  const type = kind as VariableKind;
  const listKind = type === "query" || type === "custom" || type === "interval";
  const multi = listKind && booleanOf(value, "multi") === true;
  const includeAll = (type === "query" || type === "custom") && booleanOf(value, "includeAll") === true;
  const allText = textOf(value, "allValue");
  if (allText !== undefined && allText !== "" && !ALL_VALUE.test(allText)) return `${where} has a value for All with a character that a query cannot take`;
  const options = (type === "custom" || type === "interval" ? (readOptions(value) ?? []) : []).filter((option) => VARIABLE_VALUE.test(option)).slice(0, OPTIONS_MAX);
  const query = type === "query" ? readVariableQuery(value) : undefined;
  const regex = textOf(value, "regex");
  const current = fieldOf(value, "current");
  const currentValue = isRecord(current) ? current["value"] : current;
  const given = type === "adhoc" ? readValue(fieldOf(value, "filters") ?? current, type, false) : readValue(currentValue, type, includeAll);
  // The value of a constant is its query in Grafana, and its current value in the form of this model.
  const fixed = readValue(fieldOf(value, "query"), type, false) ?? (type === "constant" ? readValue(currentValue, type, false) : undefined);
  const fallback: VariableValue = type === "constant" || type === "textbox" ? (fixed ?? "") : type === "adhoc" || multi ? [] : "";
  const label = textOf(value, "label");
  const variable: DashboardVariable = {
    name,
    kind: type,
    ...(label === undefined || label === "" ? {} : { label: label.slice(0, 60) }),
    hide: type === "constant" ? "variable" : readHide(value),
    multi,
    includeAll,
    ...(allText === undefined || allText === "" ? {} : { allValue: allText }),
    options,
    ...(query === undefined ? {} : { query }),
    ...(regex === undefined || regex === "" ? {} : { regex }),
    sort: readSort(value),
    refresh: readRefresh(value),
    auto: type === "interval" && booleanOf(value, "auto") === true,
    autoCount: Math.max(1, Math.min(1000, Math.round(numberOf(value, "auto_count") ?? numberOf(value, "autoCount") ?? 30))),
    autoMinMs: intervalMs(textOf(value, "auto_min") ?? "") ?? autoMinOf(value),
    current: type === "constant" ? fallback : (given ?? fallback),
    deps: [],
  };
  const problems = variableProblems(variable);
  return problems.length > 0 ? (problems[0] ?? where) : variable;
};

/**
 * This function reads the variables of a dashboard: the list `templating.list` of the JSON model of Grafana, or a list
 * `templating`. It skips each variable that it cannot read and each variable in a loop of names, and it gives the
 * problem of each one. The variables keep the order of the list.
 */
export const readVariables = (dashboard: unknown): VariablesRead => {
  const templating = fieldOf(dashboard, "templating");
  const items = readArray(Array.isArray(templating) ? templating : fieldOf(templating, "list"), (one) => one) ?? [];
  const problems: string[] = [];
  const read: DashboardVariable[] = [];
  for (const [index, item] of items.entries()) {
    const variable = readVariable(item, index);
    if (typeof variable === "string") problems.push(variable);
    else if (read.some((one) => one.name === variable.name)) problems.push(`the variable ${variable.name} comes two times, and the reader keeps the first`);
    else read.push(variable);
  }
  const names = new Set(read.map((variable) => variable.name));
  const withDeps = read.map((variable) => ({ ...variable, deps: namesIn(`${variable.query?.text ?? ""} ${variable.regex ?? ""}`).filter((name) => names.has(name)) }));
  const byName = new Map(withDeps.map((variable) => [variable.name, variable]));
  const looped = new Set<string>();
  for (const component of stronglyConnectedComponents(withDeps.map((variable) => variable.name), (name) => byName.get(name)?.deps ?? [])) {
    const first = component[0];
    if (first === undefined) continue;
    if (component.length > 1 || (byName.get(first)?.deps ?? []).includes(first)) {
      for (const name of component) looped.add(name);
      problems.push(`the variables ${component.join(", ")} name each other in a loop, so the reader skips them`);
    }
  }
  return { variables: withDeps.filter((variable) => !looped.has(variable.name)), problems };
};

/** This function gives the names of the variables in the order of their loads: each variable after the variables that it names. */
export const loadOrder = (variables: readonly DashboardVariable[]): string[] => {
  const byName = new Map(variables.map((variable) => [variable.name, variable]));
  return stronglyConnectedComponents(variables.map((variable) => variable.name), (name) => byName.get(name)?.deps ?? []).flat();
};

/** This function gives the names of the variables that change when a variable changes: each variable whose query names it, at each depth. */
export const dependents = (variables: readonly Pick<DashboardVariable, "name" | "deps">[], name: string): Set<string> => {
  const out = new Set<string>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const variable of variables) {
      if (out.has(variable.name) || variable.name === name) continue;
      if (variable.deps.some((dep) => dep === name || out.has(dep))) {
        out.add(variable.name);
        grew = true;
      }
    }
  }
  return out;
};

/** This function gives the options of a `custom` or `interval` variable. A query variable gets its options from the sink. */
export const staticOptions = (variable: Pick<DashboardVariable, "kind" | "options" | "auto">): string[] => {
  if (variable.kind === "custom") return [...variable.options];
  if (variable.kind === "interval") return [...(variable.auto ? [AUTO] : []), ...(variable.options.length > 0 ? variable.options : DEFAULT_INTERVALS)];
  return [];
};

/**
 * This function gives the options of a query variable from the answer of the sink: the values of the label in the
 * series, each one time. A value that a query cannot take is not an option. A regular expression keeps only the values
 * that it matches, or their first group. An answer that is not a series answer throws an error that tells the fix.
 */
export const optionsOfAnswer = (answer: unknown, label: string, regex?: string, sort: DashboardVariable["sort"] = "asc"): string[] => {
  const result = readPromql(answer) ?? readLogql(answer);
  if (result === undefined) throw new Error("The answer of the sink is not a PromQL or LogQL answer.");
  if (result.kind !== "series") throw new Error(`This query gives log records. A query variable needs a metric query, for example count by (${label}) (count_over_time({${label}=~".+"}[1h])).`);
  let rule: RegExp | undefined;
  try {
    rule = regex === undefined || regex === "" ? undefined : new RegExp(regex);
  } catch {
    rule = undefined;
  }
  const found = new Set<string>();
  for (const series of result.series) {
    const value = series.labels[label];
    if (value === undefined) continue;
    let option = value;
    if (rule !== undefined) {
      const match = rule.exec(value);
      if (match === null) continue;
      option = match[1] ?? match[0];
    }
    if (option !== "" && VARIABLE_VALUE.test(option)) found.add(option);
    if (found.size >= OPTIONS_MAX) break;
  }
  const list = [...found];
  if (sort === "asc") list.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  if (sort === "desc") list.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  return list;
};

/** This function gives the value of a variable that fits its options: the value if it fits, else the value of the dashboard, All or the first option. */
export const fitValue = (variable: Pick<DashboardVariable, "kind" | "multi" | "includeAll" | "current">, value: VariableValue, options: readonly string[]): VariableValue => {
  if (variable.kind === "adhoc" || variable.kind === "textbox" || variable.kind === "constant") return value;
  // A variable with no option yet keeps its value, so a link does not lose it.
  if (options.length === 0) return value;
  const fits = (item: string): boolean => (item === ALL && variable.includeAll) || options.includes(item);
  const listOf = (one: VariableValue): string[] => (Array.isArray(one) ? (one as readonly unknown[]).filter(isText) : isText(one) ? [one] : []);
  const pick = (list: readonly string[]): VariableValue => (variable.multi ? (list.includes(ALL) ? [ALL] : list) : (list[0] ?? ""));
  const kept = listOf(value).filter(fits);
  if (kept.length > 0) return pick(kept);
  const wanted = listOf(variable.current).filter(fits);
  if (wanted.length > 0) return pick(wanted);
  if (variable.includeAll) return variable.multi ? [ALL] : ALL;
  const first = options[0] ?? "";
  return variable.multi ? [first] : first;
};

/** The value of a variable for a query: one text, a list of texts, or the raw text of All */
export type FillValue = string | readonly string[] | { readonly raw: string };

/** The values of a fill: the value of each variable for a query, by its name */
export type FillValues = Readonly<Record<string, FillValue | VariableValue>>;

/** This function gives the value of a variable for a query: All becomes the text `allValue` or the list of the options, and `auto` becomes an interval. */
export const fillValue = (variable: Pick<DashboardVariable, "kind" | "allValue" | "autoCount" | "autoMinMs">, value: VariableValue, options: readonly string[], rangeMs: number): FillValue => {
  if (variable.kind === "adhoc") return "";
  const list = Array.isArray(value) ? (value as readonly unknown[]).filter(isText) : isText(value) ? [value] : [];
  if (list.includes(ALL)) {
    if (variable.allValue !== undefined) return { raw: variable.allValue };
    const each = options.filter((option) => option !== ALL);
    return each.length > 0 ? each : { raw: ".*" };
  }
  const auto = (item: string): string => (variable.kind === "interval" && item === AUTO ? autoInterval(rangeMs, variable.autoCount, variable.autoMinMs) : item);
  return Array.isArray(value) ? list.map(auto) : auto(list[0] ?? "");
};

/** This function writes a list of values with a format of Grafana. The default of a list is `regex`: `(a|b)`. */
const formatList = (values: readonly string[], format: string | undefined, name: string): string => {
  switch (format) {
    case "csv":
    case "raw":
      return values.join(",");
    case "pipe":
      return values.join("|");
    case "text":
      return values.join(" + ");
    case "glob":
      return values.length === 1 ? (values[0] ?? "") : `{${values.join(",")}}`;
    case "json":
      return JSON.stringify(values);
    case "doublequote":
      return values.map((value) => `"${value}"`).join(",");
    case "singlequote":
      return values.map((value) => `'${value}'`).join(",");
    case "queryparam":
      return values.map((value) => `var-${name}=${encodeURIComponent(value)}`).join("&");
    default:
      // No value matches each value, as All does, so a matcher =~"$name" keeps its form.
      if (values.length === 0) return ".*";
      return values.length === 1 ? (values[0] ?? "") : `(${values.join("|")})`;
  }
};

/** This function writes one value with a format of Grafana. A format of a list puts the value in a list of one. */
const formatOne = (value: string, format: string | undefined, name: string): string => {
  if (format === "json") return JSON.stringify(value);
  if (format === "doublequote" || format === "singlequote" || format === "queryparam") return formatList([value], format, name);
  return value;
};

/**
 * This function puts the values of the variables into a text: `$name`, `${name}`, `${name:format}` and `[[name]]`
 * become the value of `name`.
 * - A list of values becomes `(a|b)`, or the text of another format of Grafana.
 * - A value outside the rule `VARIABLE_VALUE`, or a raw value of All outside the rule `ALL_VALUE`, changes nothing.
 * - A name with no value stays as it is.
 */
export const fillVariables = (text: string, values: FillValues): string =>
  text.replace(REFERENCE, (whole, plain: string | undefined, braced: string | undefined, format: string | undefined, square: string | undefined) => {
    const name = plain ?? braced ?? square ?? "";
    if (!Object.hasOwn(values, name)) return whole;
    const value = values[name];
    if (value === undefined) return whole;
    if (isRecord(value)) {
      const raw = value["raw"];
      return isText(raw) && ALL_VALUE.test(raw) ? raw : whole;
    }
    if (Array.isArray(value)) {
      if (isFilterList(value)) return whole;
      const list = value as readonly unknown[];
      if (!list.every((item): item is string => isText(item) && VARIABLE_VALUE.test(item))) return whole;
      return formatList(list, format, name);
    }
    return isText(value) && VARIABLE_VALUE.test(value) ? formatOne(value, format, name) : whole;
  });

/** This function puts the values into a title: a list becomes `a, b`, and All becomes `All`. */
export const fillTitle = (text: string, values: FillValues): string =>
  text.replace(REFERENCE, (whole, plain: string | undefined, braced: string | undefined, _format: string | undefined, square: string | undefined) => {
    const name = plain ?? braced ?? square ?? "";
    if (!Object.hasOwn(values, name)) return whole;
    const value = values[name];
    if (isRecord(value)) return "All";
    if (Array.isArray(value)) return isFilterList(value) ? "" : (value as readonly unknown[]).map((item) => (item === ALL ? "All" : String(item))).join(", ");
    return value === ALL ? "All" : isText(value) ? value : whole;
  });

/** This function gives the built-in values of a time range: `__range`, `__range_s`, `__range_ms`, `__interval`, `__interval_ms`, `__rate_interval`, `__from` and `__to`. */
export const builtinValues = (range: TimeRange): Record<string, string> => {
  const rangeMs = Math.max(0, range.toMs - range.fromMs);
  // The sink takes a step of the range over 100, and 1 second or more. `__interval` is that step, rounded up to a step of `autoInterval`.
  const interval = autoInterval(rangeMs, 100, 1000);
  const ms = intervalMs(interval) ?? 1000;
  const seconds = Math.max(1, Math.round(rangeMs / 1000));
  return {
    __range: `${seconds}s`,
    __range_s: String(seconds),
    __range_ms: String(Math.round(rangeMs)),
    __interval: interval,
    __interval_ms: String(ms),
    // Grafana takes 4 times the scrape interval, and at least the interval and one scrape. The sink has no scrape, so this uses 15 seconds.
    __rate_interval: `${Math.max(ms + 15_000, 60_000) / 1000}s`,
    __from: String(Math.floor(range.fromMs)),
    __to: String(Math.ceil(range.toMs)),
  };
};

/** This function gives the text of ad hoc filters as matchers: `key="value"`, joined with commas. A bad filter is not in it. */
export const filterMatchers = (filters: readonly AdhocFilter[]): string => filters.filter(isFilter).map((filter) => `${filter.key}${filter.op}"${filter.value}"`).join(",");

/**
 * This function puts ad hoc filters into each selector with braces of a PromQL or LogQL query, for example `x{a="b"}`
 * becomes `x{a="b",k="v"}`. It does not look in a string. A metric name with no braces gets no filter: write `up{}`.
 */
export const applyFilters = (text: string, filters: readonly AdhocFilter[]): string => {
  const matchers = filterMatchers(filters);
  if (matchers === "") return text;
  let out = "";
  let quote: string | undefined;
  let depth = 0;
  let inner = "";
  const put = (chars: string): void => {
    if (depth > 0) inner += chars;
    else out += chars;
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] ?? "";
    if (quote !== undefined) {
      put(char);
      if (char === "\\" && quote !== "`" && i + 1 < text.length) {
        put(text[i + 1] ?? "");
        i += 1;
      } else if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      put(char);
      continue;
    }
    if (char === "{") {
      depth += 1;
      if (depth === 1) {
        inner = "";
        continue;
      }
    }
    if (char === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0) {
        const kept = inner.trim().replace(/,\s*$/, "");
        out += `{${kept === "" ? matchers : `${kept},${matchers}`}}`;
        continue;
      }
    }
    put(char);
  }
  return depth > 0 ? `${out}{${inner}` : out;
};

/** This function gives each ad hoc filter of the values of the variables of the kind `adhoc`. */
export const adhocFilters = (variables: readonly Pick<DashboardVariable, "name" | "kind">[], values: Readonly<Record<string, VariableValue>>): AdhocFilter[] =>
  variables
    .filter((variable) => variable.kind === "adhoc")
    .flatMap((variable) => {
      const value = values[variable.name];
      return Array.isArray(value) ? (value as readonly unknown[]).filter(isFilter) : [];
    });

/** The request of the options of a query variable to the query function: the route and its params */
export interface VariableRequest {
  readonly route: Extract<SinkRoute, "promql" | "logql">;
  readonly params: SinkParams;
  /** The label whose values are the options */
  readonly label: string;
}

/** This function gives the request of the options of a query variable, with the values of the variables that it names, or undefined for another kind. */
export const variableRequest = (variable: DashboardVariable, values: FillValues, range: TimeRange): VariableRequest | undefined => {
  if (variable.kind !== "query" || variable.query === undefined) return undefined;
  const read = variableQueryText(variable.query);
  if ("problem" in read) return undefined;
  const query = fillVariables(read.text, { ...builtinValues(range), ...values });
  if (variable.query.lang === "promql") return { route: "promql", params: promqlParams({ range, query }), label: read.label };
  return { route: "logql", params: logqlParams({ range, query }), label: read.label };
};

/** The values and the options of the variables of a dashboard, by the name of each variable */
export interface VariableState {
  readonly values: Readonly<Record<string, VariableValue>>;
  readonly options: Readonly<Record<string, readonly string[]>>;
}

/** This function gives the first state of the variables: the value of the link, else the value of the dashboard, and the static options. */
export const initialState = (variables: readonly DashboardVariable[], link: Readonly<Record<string, VariableValue>> = {}): VariableState => ({
  values: Object.fromEntries(variables.map((variable) => [variable.name, variable.kind === "constant" ? variable.current : (link[variable.name] ?? variable.current)])),
  options: Object.fromEntries(variables.map((variable) => [variable.name, staticOptions(variable)])),
});

/** This function gives the value of each variable for a query, with the built-in values of the time range. */
export const fillValuesOf = (variables: readonly DashboardVariable[], state: VariableState, range: TimeRange): Record<string, FillValue | VariableValue> => {
  const rangeMs = Math.max(0, range.toMs - range.fromMs);
  return {
    ...builtinValues(range),
    ...Object.fromEntries(variables.filter((variable) => variable.kind !== "adhoc").map((variable) => [variable.name, fillValue(variable, state.values[variable.name] ?? variable.current, state.options[variable.name] ?? [], rangeMs)])),
  };
};

/** The load of the options of a query variable. It gets the request, and it gives the options or throws. */
export type OptionsLoad = (variable: DashboardVariable, request: VariableRequest) => Promise<readonly string[]>;

/**
 * This function loads the options of the variables in `names`, each after the variables that it names, and fits the
 * value of each variable to its options. A failed load keeps the old options, and `onError` gets the error.
 */
export const resolveVariables = async (
  variables: readonly DashboardVariable[],
  state: VariableState,
  names: ReadonlySet<string>,
  range: TimeRange,
  load: OptionsLoad,
  onError?: (variable: DashboardVariable, error: unknown) => void,
): Promise<VariableState> => {
  const byName = new Map(variables.map((variable) => [variable.name, variable]));
  const values: Record<string, VariableValue> = { ...state.values };
  const options: Record<string, readonly string[]> = { ...state.options };
  for (const name of loadOrder(variables)) {
    const variable = byName.get(name);
    if (variable === undefined || !names.has(name)) continue;
    if (variable.kind === "query") {
      const request = variableRequest(variable, fillValuesOf(variables, { values, options }, range), range);
      if (request !== undefined) {
        try {
          options[name] = await load(variable, request);
        } catch (error) {
          onError?.(variable, error);
        }
      }
    } else options[name] = staticOptions(variable);
    values[name] = fitValue(variable, values[name] ?? variable.current, options[name] ?? []);
  }
  return { values, options };
};

/** The prefix of the key of a variable in a link */
export const LINK_PREFIX = "var-";

/** The text of an ad hoc filter in the link: `key|op|value`, as Grafana writes it */
export const filterText = (filter: AdhocFilter): string => `${filter.key}|${filter.op}|${filter.value}`;

/** This function reads an ad hoc filter of the link, or gives undefined. */
export const filterOfText = (text: string): AdhocFilter | undefined => {
  const [key, op, value, ...rest] = text.split("|");
  if (rest.length > 0) return undefined;
  const filter = { key, op, value };
  return isFilter(filter) ? filter : undefined;
};

/** This function reads the value of a variable from the keys of a link. With no good value in the link, it gives undefined. A constant has no key. */
export const valueOfParams = (variable: Pick<DashboardVariable, "name" | "kind" | "multi" | "includeAll">, params: URLSearchParams): VariableValue | undefined => {
  if (variable.kind === "constant") return undefined;
  const all = params.getAll(`${LINK_PREFIX}${variable.name}`);
  if (all.length === 0) return undefined;
  if (variable.kind === "adhoc") return all.flatMap((text) => filterOfText(text) ?? []).slice(0, FILTERS_MAX);
  const good = all.filter((text) => (text === ALL && variable.includeAll) || VARIABLE_VALUE.test(text));
  if (good.length === 0) return undefined;
  if (variable.multi) return good.includes(ALL) ? [ALL] : good.filter((text) => text !== "").slice(0, OPTIONS_MAX);
  return good[0];
};

/** This function writes the value of a variable into the keys of a link: one key for each value, or one empty key for no value. A constant has no key. */
export const paramsOfValue = (params: URLSearchParams, variable: Pick<DashboardVariable, "name" | "kind">, value: VariableValue | undefined): void => {
  if (variable.kind === "constant" || value === undefined) return;
  const key = `${LINK_PREFIX}${variable.name}`;
  params.delete(key);
  const list: readonly unknown[] = Array.isArray(value) ? value : [value];
  const texts = variable.kind === "adhoc" ? list.filter(isFilter).map(filterText) : list.map(String);
  // An empty list keeps one empty key, so the link does not give the value of the dashboard back.
  if (texts.length === 0) params.set(key, "");
  for (const text of texts) params.append(key, text);
};

/** This function reads the value of each variable from the search part of a link. A variable with no good value is not in the result. */
export const readVariableLink = (variables: readonly DashboardVariable[], search: string): Record<string, VariableValue> => {
  const params = new URLSearchParams(search);
  return Object.fromEntries(variables.flatMap((variable) => {
    const value = valueOfParams(variable, params);
    return value === undefined ? [] : [[variable.name, value] as const];
  }));
};

/** This function writes the value of each variable into the search part of a link. It keeps each other key of the link. */
export const writeVariableLink = (search: string, variables: readonly DashboardVariable[], values: Readonly<Record<string, VariableValue>>): string => {
  const params = new URLSearchParams(search);
  for (const variable of variables) paramsOfValue(params, variable, values[variable.name]);
  return params.toString();
};

/** This function gives the values of a variable for a repeat: the picked values, with All as each option, and no empty value. */
export const repeatValuesOf = (value: VariableValue | undefined, options: readonly string[]): string[] => {
  if (value === undefined || isFilterList(value)) return [];
  const list = Array.isArray(value) ? (value as readonly unknown[]).filter(isText) : isText(value) ? [value] : [];
  const each = list.includes(ALL) ? options.filter((option) => option !== ALL) : list.filter((item) => item !== "");
  return [...new Set(each)].slice(0, REPEAT_MAX);
};

/** This function gives the service of the traces and the flame graph panels: the one value of the variable `service`, or the empty text for All or many values. */
export const serviceOf = (values: FillValues): string => {
  const value = values["service"];
  if (isText(value)) return value === ALL ? "" : value;
  if (Array.isArray(value) && value.length === 1 && isText(value[0]) && value[0] !== ALL) return value[0];
  return "";
};
