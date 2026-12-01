/**
 * The retention rules of the store, as data. Each signal has a maximum age and a maximum size. The prune deletes the
 * rows past the age, then the oldest rows past the size. The sum of the sizes must be at most `HARD_LIMIT_BYTES`, so
 * no set of rules lets the store fill the disk.
 *
 * An event rule keeps the log records of some event names for longer than the logs. A log record whose event name
 * matches a rule goes to the events of that rule, with the age and the size of the rule.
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

/** The rules of the three signals, and the event rules */
export type RetentionRules = { readonly [signal in Signal]: SignalRule } & {
  /** The event rules. Default: none, and each log record has the rule of the logs. */
  readonly events?: readonly EventRule[] | undefined;
};

/**
 * This function gives the event rule of an event name. It is the rule with that exact name, else the rule with the
 * longest prefix of the name, else `undefined`.
 */
export const eventRuleOf = (rules: readonly EventRule[], name: string): EventRule | undefined => {
  let best: EventRule | undefined;
  for (const rule of rules) {
    if (rule.pattern === name) return rule;
    if (!rule.pattern.endsWith("*")) continue;
    const prefix = rule.pattern.slice(0, -1);
    if (name.startsWith(prefix) && (best === undefined || prefix.length > best.pattern.length - 1)) best = rule;
  }
  return best;
};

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

/** This function gives the problems of a set of rules. A store refuses rules with problems. */
export const retentionProblems = (rules: RetentionRules): string[] => {
  const problems: string[] = [];
  let total = 0;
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
  const patterns = new Set<string>();
  for (const [index, rule] of (rules.events ?? []).entries()) {
    const at = `events[${index}]`;
    const pattern = (rule as Partial<EventRule>).pattern;
    if (typeof pattern !== "string" || pattern === "") problems.push(`${at}: pattern must be a name or a prefix with a last *`);
    else if (pattern.slice(0, -1).includes("*")) problems.push(`${at}: pattern "${pattern}" has a * that is not last`);
    else if (patterns.has(pattern)) problems.push(`${at}: pattern "${pattern}" is in two rules`);
    else patterns.add(pattern);
    if (!Number.isFinite(rule.maxAgeMs) || rule.maxAgeMs <= 0) problems.push(`${at}: maxAgeMs must be a positive finite number`);
    if (!Number.isSafeInteger(rule.maxBytes) || rule.maxBytes <= 0) problems.push(`${at}: maxBytes must be a positive whole number`);
    else total += rule.maxBytes;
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
  return {
    spans: given.spans ?? DEFAULT_RETENTION.spans,
    logs: given.logs ?? DEFAULT_RETENTION.logs,
    points: given.points ?? DEFAULT_RETENTION.points,
    ...(given.events === undefined ? {} : { events: given.events }),
  };
};
