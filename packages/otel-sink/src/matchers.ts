/**
 * The label matchers of the alert engine. A silence and a notification policy select the alert instances with them.
 */
import type { RE2JS } from "re2js";
import { MAX_PATTERN, MAX_PROGRAM } from "./logql.ts";
import { re2Of } from "./tables.ts";

/** A label matcher of a silence or of a notification policy. A missing label has the value "". */
export interface LabelMatcher {
  readonly label: string;
  /** `=` and `!=` compare the text. `=~` and `!~` match the whole value with an RE2 regular expression. */
  readonly op: "=" | "!=" | "=~" | "!~";
  readonly value: string;
}

/** This function gives the problems of a list of matchers. Each problem starts with `where`. */
export const matcherProblems = (where: string, matchers: readonly LabelMatcher[] | undefined): string[] =>
  (matchers ?? []).flatMap((m) => {
    if (m.label === "") return [`${where}: a matcher has no label`];
    if (m.op !== "=~" && m.op !== "!~") return [];
    const re = re2Of(m.value, MAX_PATTERN, MAX_PROGRAM);
    return typeof re === "string" ? [`${where}: ${re}`] : [];
  });

/**
 * The compiled regular expression of each matcher object. The engine matches the same matchers at each tick, for each
 * instance. Thus each matcher compiles once, also when the config has more patterns than the shared cache of `re2Of`.
 */
const matcherRe = new WeakMap<LabelMatcher, RE2JS | string>();

/** This function tells if one matcher selects a set of labels. A bad regular expression selects nothing. */
const matchOne = (labels: { readonly [name: string]: string }, m: LabelMatcher): boolean => {
  const value = labels[m.label] ?? "";
  if (m.op === "=") return value === m.value;
  if (m.op === "!=") return value !== m.value;
  let re = matcherRe.get(m);
  if (re === undefined) {
    re = re2Of(m.value, MAX_PATTERN, MAX_PROGRAM);
    matcherRe.set(m, re);
  }
  if (typeof re === "string") return false;
  return m.op === "=~" ? re.matches(value) : !re.matches(value);
};

/** This function tells if all the matchers select a set of labels. No matcher selects each set. */
export const matchesAll = (labels: { readonly [name: string]: string }, matchers: readonly LabelMatcher[] | undefined): boolean =>
  (matchers ?? []).every((m) => matchOne(labels, m));
