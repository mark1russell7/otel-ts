/**
 * The model of the alerts tab. The route `alerts` of the sink gives the alert rules with the state of each instance, the
 * silences and the contact points. The route `events` with the name `otel_sink.alert.state` gives the state history.
 * The model reads both answers and gives the order and the texts of the view.
 *
 * A reader leaves out a row that it cannot read, and it counts that row, because a firing instance can be one of them.
 * An answer of another shape gives undefined. Thus a page does not show a fault of the read as a sink with no alert.
 */
import { arrayOf, booleanOf, numberOf, recordOf, textOf } from "@mark1russell7/optional/read";
import { formatOnScale, quantity, type Scale } from "@mark1russell7/quantity";

/** The states of an alert instance, the worst first */
export const ALERT_STATES = ["error", "alerting", "recovering", "pending", "nodata", "normal"] as const;
/** The state of an alert instance */
export type AlertState = (typeof ALERT_STATES)[number];

/** The state of a rule: the worst state of its instances, or `unknown` when the answer does not tell it */
export type AlertRuleState = AlertState | "unknown";

/** The states of a rule, the worst first. A rule with an unknown state can fire, so it comes before a pending one. */
const RULE_STATES: readonly AlertRuleState[] = ["error", "alerting", "recovering", "unknown", "pending", "nodata", "normal"];

/** The name of the event that the sink writes at each change of the state of an instance. It is also the attribute with the new state. */
export const ALERT_CHANGE_EVENT = "otel_sink.alert.state";

/** One instance of a rule: one series of its query */
export interface AlertInstance {
  readonly instance: string;
  readonly labels: { readonly [name: string]: string };
  readonly state: AlertState;
  /** The start of the state, in milliseconds since the epoch */
  readonly sinceMs: number;
  readonly value: number | null;
  readonly error: string | null;
  /** The ids of the silences that stop its notices now */
  readonly silencedBy: readonly string[];
  readonly contactPoints: readonly string[];
}

/** One alert rule and its instances */
export interface AlertRuleRow {
  readonly id: string;
  readonly title: string;
  readonly language: string;
  readonly query: string;
  /** The text of the condition, for example `last > 5 for 2m` */
  readonly condition: string;
  readonly severity: string;
  readonly evaluatedMs: number | null;
  /**
   * The worst state of its instances, or `normal` with no instance. It is `unknown` when the reader cannot read an instance
   * and the worst state of the others sends no notice. It is also `unknown` for a rule with no evaluation yet.
   */
  readonly state: AlertRuleState;
  readonly instances: readonly AlertInstance[];
  /** The count of the instances that the reader cannot read */
  readonly unread: number;
}

/** One silence */
export interface SilenceRow {
  readonly id: string;
  readonly comment: string;
  /** The text of the matchers, for example `team="core"` */
  readonly matchers: string;
  readonly startsMs: number;
  readonly endsMs: number;
  readonly active: boolean;
  /** The person who added the silence at run time, or undefined for a silence of the config */
  readonly createdBy: string | undefined;
}

/** The answer of the route `alerts` */
export interface AlertsRecord {
  readonly rules: readonly AlertRuleRow[];
  /** The count of the rules that the reader cannot read */
  readonly unread: number;
  readonly silences: readonly SilenceRow[];
  readonly contactPoints: readonly { readonly name: string; readonly kind: string }[];
}

/** One change of a state in the history */
export interface AlertChange {
  readonly timeMs: number;
  readonly rule: string;
  readonly instance: string;
  readonly from: string;
  readonly to: string;
  readonly value: number | null;
}

const isState = (value: string | undefined): value is AlertState => (ALERT_STATES as readonly string[]).includes(value ?? "");

/** The rank of a state: 0 for the worst */
export const stateRank = (state: AlertRuleState): number => RULE_STATES.indexOf(state);

/** This function counts the rows of a list of an answer, also the rows that no reader can read. */
const rowCount = (answer: unknown, key: string): number => arrayOf(answer, key, (row) => ({ row }))?.length ?? 0;

/** This function tells if a state sends notices. As in the engine of the sink, a rule with no data sends a notice. */
export const isFiring = (state: AlertState): boolean => state === "alerting" || state === "recovering" || state === "nodata" || state === "error";

const labelsOf = (value: unknown, key: string): Record<string, string> =>
  Object.fromEntries(Object.entries(recordOf(value, key) ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string"));

const textsOf = (value: unknown, key: string): readonly string[] => arrayOf(value, key, (item) => (typeof item === "string" ? item : undefined)) ?? [];

/**
 * The scale of the times of the tab, for `formatOnScale` of `@mark1russell7/quantity`: whole seconds, then two whole
 * units from 1 minute, for example `45 s`, `1 h 30 min` or `1 day 2 h`.
 */
export const ALERT_TIME_SCALE: Scale = { steps: [{ unit: "s", digits: 0 }], compound: { units: ["d", "h", "min", "s"], parts: 2 } };

/** This function gives the text of a length of time on the scale of the tab, for example `1 h 30 min`. A negative length gives `0 s`. */
export const alertTimeText = (ms: number): string => formatOnScale(quantity(Math.max(0, ms), "ms"), ALERT_TIME_SCALE);

const readInstance = (value: unknown): AlertInstance | undefined => {
  const instance = textOf(value, "instance");
  const state = textOf(value, "state");
  const sinceMs = numberOf(value, "sinceMs");
  if (instance === undefined || !isState(state) || sinceMs === undefined) return undefined;
  return {
    instance,
    labels: labelsOf(value, "labels"),
    state,
    sinceMs,
    value: numberOf(value, "value") ?? null,
    error: textOf(value, "error") ?? null,
    silencedBy: textsOf(value, "silencedBy"),
    contactPoints: textsOf(value, "contactPoints"),
  };
};

const readRule = (value: unknown): AlertRuleRow | undefined => {
  const rule = recordOf(value, "rule");
  const id = textOf(rule, "id");
  if (id === undefined) return undefined;
  const query = recordOf(rule, "query");
  const condition = recordOf(rule, "condition");
  const pendingMs = numberOf(rule, "pendingMs") ?? 0;
  const instances = [...(arrayOf(value, "instances", readInstance) ?? [])].sort((a, b) => stateRank(a.state) - stateRank(b.state) || b.sinceMs - a.sinceMs);
  const unread = rowCount(value, "instances") - instances.length;
  const evaluatedMs = numberOf(value, "evaluatedMs") ?? null;
  const worst = instances[0]?.state;
  // An instance that the reader left out can fire, and a rule with no evaluation has no state yet. Neither one is normal.
  const hidden = unread > 0 || (worst === undefined && evaluatedMs === null);
  const op = textOf(condition, "op") ?? "?";
  const threshold = numberOf(condition, "threshold");
  return {
    id,
    title: textOf(rule, "title") ?? id,
    language: textOf(query, "language") ?? "promql",
    query: textOf(query, "text") ?? "",
    condition: `${textOf(rule, "reduce") ?? "last"} ${op} ${threshold ?? "?"}${pendingMs > 0 ? ` for ${alertTimeText(pendingMs)}` : ""}`,
    severity: textOf(rule, "severity") ?? "moderate",
    evaluatedMs,
    state: hidden && (worst === undefined || !isFiring(worst)) ? "unknown" : (worst ?? "normal"),
    instances,
    unread,
  };
};

const matcherText = (value: unknown): string | undefined => {
  const label = textOf(value, "label");
  const op = textOf(value, "op");
  if (label === undefined || op === undefined) return undefined;
  return `${label}${op}${JSON.stringify(textOf(value, "value") ?? "")}`;
};

const readSilence = (value: unknown): SilenceRow | undefined => {
  const id = textOf(value, "id");
  const startsMs = numberOf(value, "startsMs");
  const endsMs = numberOf(value, "endsMs");
  if (id === undefined || startsMs === undefined || endsMs === undefined) return undefined;
  return {
    id,
    comment: textOf(value, "comment") ?? "",
    matchers: (arrayOf(value, "matchers", matcherText) ?? []).join(", "),
    startsMs,
    endsMs,
    active: booleanOf(value, "active") ?? false,
    createdBy: textOf(value, "createdBy"),
  };
};

/**
 * This function decodes the answer of the route `alerts`. It leaves out a rule with no id, an instance with no state and
 * a silence with no time. It counts the rules and the instances that it leaves out. The rules come in the order of their
 * worst state, then in the order of the answer. An answer with no list of rules gives undefined.
 */
export const readAlerts = (value: unknown): AlertsRecord | undefined => {
  const rules = arrayOf(value, "rules", readRule);
  if (rules === undefined) return undefined;
  return {
    rules: [...rules].sort((a, b) => stateRank(a.state) - stateRank(b.state)),
    unread: rowCount(value, "rules") - rules.length,
    silences: arrayOf(value, "silences", readSilence) ?? [],
    contactPoints:
      arrayOf(value, "contactPoints", (point) => {
        const name = textOf(point, "name");
        return name === undefined ? undefined : { name, kind: textOf(point, "kind") ?? "" };
      }) ?? [],
  };
};

/**
 * This function decodes the answer of the route `events` for the name `ALERT_CHANGE_EVENT`, in the order of the answer. It
 * leaves out an event with no rule or no state. An answer that is not a list gives undefined.
 */
export const readAlertChanges = (value: unknown): readonly AlertChange[] | undefined =>
  arrayOf({ rows: value }, "rows", (row): AlertChange | undefined => {
    const timeMs = numberOf(row, "timeMs");
    const attributes = recordOf(row, "attributes");
    const rule = textOf(attributes, "otel_sink.alert.rule");
    const to = textOf(attributes, ALERT_CHANGE_EVENT);
    if (timeMs === undefined || rule === undefined || to === undefined) return undefined;
    return {
      timeMs,
      rule,
      instance: textOf(attributes, "otel_sink.alert.instance") ?? "",
      from: textOf(attributes, "otel_sink.alert.previous") ?? "",
      to,
      value: numberOf(attributes, "otel_sink.alert.value") ?? null,
    };
  });

/** The counts of the instances of all the rules (the firing, the pending and the silenced firing ones), and of the rules with an unknown state */
export interface AlertCounts {
  readonly firing: number;
  readonly pending: number;
  readonly silenced: number;
  readonly unknown: number;
}

/** This function counts the instances of all the rules by their state, and the rules with an unknown state. */
export const alertCounts = (record: Pick<AlertsRecord, "rules">): AlertCounts => {
  const all = record.rules.flatMap((rule) => rule.instances);
  return {
    firing: all.filter((one) => isFiring(one.state)).length,
    pending: all.filter((one) => one.state === "pending").length,
    silenced: all.filter((one) => isFiring(one.state) && one.silencedBy.length > 0).length,
    unknown: record.rules.filter((rule) => rule.state === "unknown").length,
  };
};

/** This function gives the text of the labels of an instance with no `alertname`, for example `service="api", team="core"` */
export const labelsText = (labels: { readonly [name: string]: string }): string =>
  Object.entries(labels)
    .filter(([name]) => name !== "alertname")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => `${name}=${JSON.stringify(value)}`)
    .join(", ");
