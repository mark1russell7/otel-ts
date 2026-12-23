/**
 * The retention rules of the store, as data. Each signal has a maximum age and a maximum size. The prune deletes the
 * rows past the age, then the oldest rows past the size. The sum of the sizes must be at most `HARD_LIMIT_BYTES`, so
 * no set of rules lets the store fill the disk.
 *
 * An event rule keeps the log records of some event names for longer than the logs. A log record whose event name
 * matches a rule goes to the events of that rule, with the age and the size of the rule.
 *
 * A metric rule does the same for the points of some metrics. For example, the memory of a computer can stay 30 days
 * while the other points stay 7 days.
 */

/** The three signals of the store */
export type Signal = "spans" | "logs" | "points";

/** The signals of the store, in a fixed order */
export const SIGNALS: readonly Signal[] = ["spans", "logs", "points"];

/** The rule of one signal */
export interface SignalRule {
  /** The maximum age of a row, in milliseconds. The age is from the time of the row, not from its arrival. */
  readonly maxAgeMs: number;
  /** The maximum size of the rows of the signal, in bytes, as the store counts them */
  readonly maxBytes: number;
}

/** The rule of the log records of some event names */
export interface EventRule extends SignalRule {
  /**
   * The event names of the rule: one name, for example `deploy.done`, or a prefix with a last `*`, for example
   * `deploy.*`. The pattern `*` matches each event name.
   */
  readonly pattern: string;
}

/** The rule of the points of some metrics */
export interface MetricRule extends SignalRule {
  /**
   * The metric names of the rule: one name, for example `host.memory.used`, or a prefix with a last `*`, for example
   * `host.memory.*`. The pattern `*` matches each metric. The name is the name of OTLP, not the name of PromQL.
   */
  readonly pattern: string;
}

/** The rules of the three signals, the rule of the profiles, the event rules and the metric rules */
export type RetentionRules = { readonly [signal in Signal]: SignalRule } & {
  /** The event rules. Default: none, and each log record has the rule of the logs. */
  readonly events?: readonly EventRule[] | undefined;
  /** The metric rules. Default: none, and each point has the rule of the points. */
  readonly metrics?: readonly MetricRule[] | undefined;
  /**
   * The rule of the profiles: each profile with its samples. Default: `profileRuleOf` gives 7 days and 192 MiB, or
   * less when the other rules leave less space under `HARD_LIMIT_BYTES`.
   */
  readonly profiles?: SignalRule | undefined;
};

/** This function gives the rule with that exact name, else the rule with the longest prefix of the name, else `undefined`. */
const ruleOf = <T extends { readonly pattern: string }>(rules: readonly T[], name: string): T | undefined => {
  let best: T | undefined;
  for (const rule of rules) {
    if (rule.pattern === name) return rule;
    if (!rule.pattern.endsWith("*")) continue;
    const prefix = rule.pattern.slice(0, -1);
    if (name.startsWith(prefix) && (best === undefined || prefix.length > best.pattern.length - 1)) best = rule;
  }
  return best;
};

/**
 * This function gives the event rule of an event name. It is the rule with that exact name, else the rule with the
 * longest prefix of the name, else `undefined`.
 */
export const eventRuleOf = (rules: readonly EventRule[], name: string): EventRule | undefined => ruleOf(rules, name);

/** This function gives the metric rule of the name of a metric, in the same way as `eventRuleOf`. */
export const metricRuleOf = (rules: readonly MetricRule[], name: string): MetricRule | undefined => ruleOf(rules, name);

const MiB = 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The upper limit of the sum of the sizes of all signals: 1 GiB */
export const HARD_LIMIT_BYTES: number = 1024 * MiB;

/** The default rules: 3 days and 256 MiB for spans and logs, 7 days and 128 MiB for metric points */
export const DEFAULT_RETENTION: RetentionRules = {
  spans: { maxAgeMs: 3 * DAY_MS, maxBytes: 256 * MiB },
  logs: { maxAgeMs: 3 * DAY_MS, maxBytes: 256 * MiB },
  points: { maxAgeMs: 7 * DAY_MS, maxBytes: 128 * MiB },
};

/**
 * The rule of the profiles when the rules give none: 7 days and 192 MiB. One busy service with a profile each minute
 * writes 23 to 30 MB a day (the workflow `Measure profiles`). Thus the size holds approximately 7 days of one service.
 */
export const DEFAULT_PROFILE_RULE: SignalRule = { maxAgeMs: 7 * DAY_MS, maxBytes: 192 * MiB };

/** The sum of the sizes of the three signals, the event rules and the metric rules, with no rule of the profiles */
const sizeOfOthers = (rules: RetentionRules): number =>
  [...SIGNALS.map((signal) => rules[signal]), ...(rules.events ?? []), ...(rules.metrics ?? [])].reduce((sum, rule) => sum + rule.maxBytes, 0);

/**
 * This function gives the rule of the profiles. It is the rule that the rules give. Else it is `DEFAULT_PROFILE_RULE`,
 * with a size of at most the space that the other rules leave under `HARD_LIMIT_BYTES`. Thus a set of rules from
 * before the profiles stays under the hard limit. When the other rules leave no space, the size is 0, and the store
 * keeps no profile.
 */
export const profileRuleOf = (rules: RetentionRules): SignalRule =>
  rules.profiles ?? { maxAgeMs: DEFAULT_PROFILE_RULE.maxAgeMs, maxBytes: Math.max(0, Math.min(DEFAULT_PROFILE_RULE.maxBytes, HARD_LIMIT_BYTES - sizeOfOthers(rules))) };

/** This function gives the problems of a set of rules. A store refuses rules with problems. */
export const retentionProblems = (rules: RetentionRules): string[] => {
  const problems: string[] = [];
  let total = 0;
  if (rules.profiles !== undefined) {
    const rule = rules.profiles;
    if (!Number.isFinite(rule.maxAgeMs) || rule.maxAgeMs <= 0) problems.push("profiles: maxAgeMs must be a positive finite number");
    if (!Number.isSafeInteger(rule.maxBytes) || rule.maxBytes <= 0) problems.push("profiles: maxBytes must be a positive whole number");
    else total += rule.maxBytes;
  }
  for (const signal of SIGNALS) {
    const rule = rules[signal] as SignalRule | undefined;
    if (rule === undefined) {
      problems.push(`${signal}: no rule`);
      continue;
    }
    if (!Number.isFinite(rule.maxAgeMs) || rule.maxAgeMs <= 0) problems.push(`${signal}: maxAgeMs must be a positive finite number`);
    if (!Number.isSafeInteger(rule.maxBytes) || rule.maxBytes <= 0) problems.push(`${signal}: maxBytes must be a positive whole number`);
    else total += rule.maxBytes;
  }
  for (const list of ["events", "metrics"] as const) {
    const patterns = new Set<string>();
    for (const [index, rule] of (rules[list] ?? []).entries()) {
      const at = `${list}[${index}]`;
      const pattern = (rule as Partial<EventRule | MetricRule>).pattern;
      if (typeof pattern !== "string" || pattern === "") problems.push(`${at}: pattern must be a name or a prefix with a last *`);
      else if (pattern.slice(0, -1).includes("*")) problems.push(`${at}: pattern "${pattern}" has a * that is not last`);
      else if (patterns.has(pattern)) problems.push(`${at}: pattern "${pattern}" is in two rules`);
      else patterns.add(pattern);
      if (!Number.isFinite(rule.maxAgeMs) || rule.maxAgeMs <= 0) problems.push(`${at}: maxAgeMs must be a positive finite number`);
      if (!Number.isSafeInteger(rule.maxBytes) || rule.maxBytes <= 0) problems.push(`${at}: maxBytes must be a positive whole number`);
      else total += rule.maxBytes;
    }
  }
  if (total > HARD_LIMIT_BYTES) problems.push(`the sum of maxBytes is ${total}, more than the hard limit ${HARD_LIMIT_BYTES}`);
  return problems;
};

/**
 * This function gives the rules of a JSON text, for example the file of `SINK_RETENTION`. Each signal that the text
 * does not give keeps its default rule. It throws on a text that is not a JSON object. The store examines the values.
 */
export const retentionOf = (json: string): RetentionRules => {
  const value: unknown = JSON.parse(json);
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new RangeError("the retention rules must be a JSON object");
  const given = value as Partial<RetentionRules>;
  if (given.events !== undefined && !Array.isArray(given.events)) throw new RangeError("events must be a list of event rules");
  if (given.metrics !== undefined && !Array.isArray(given.metrics)) throw new RangeError("metrics must be a list of metric rules");
  // A text with no rule of the profiles gives none: the store applies `profileRuleOf` to the other rules.
  return {
    spans: given.spans ?? DEFAULT_RETENTION.spans,
    logs: given.logs ?? DEFAULT_RETENTION.logs,
    points: given.points ?? DEFAULT_RETENTION.points,
    ...(given.events === undefined ? {} : { events: given.events }),
    ...(given.metrics === undefined ? {} : { metrics: given.metrics }),
    ...(given.profiles === undefined ? {} : { profiles: given.profiles }),
  };
};
