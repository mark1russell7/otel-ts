/**
 * The alert rules of the sink, as data, and the engine that evaluates them. A rule is a saved query of the sink (PromQL,
 * LogQL or a measure of the SLOs) with a reducer, a threshold and a pending time. Each series of the answer is one instance of the rule, with its
 * own state:
 *
 * - `normal`: the value does not pass the threshold.
 * - `pending`: the value passes the threshold for a time shorter than the pending time.
 * - `alerting`: the value passes the threshold for the pending time or longer.
 * - `recovering`: the value does not pass the threshold any more, but the rule keeps it firing for `keepFiringMs`.
 * - `nodata`: the query gives no series. The option `noData` of the rule selects this state.
 * - `error`: the query cannot run. The option `onError` of the rule selects this state.
 *
 * Each change of a state is a log record with the event name `otel_sink.alert.state` in the store. Thus the events read
 * of the sink gives the state history, and a chart shows it as events. Each notice is a log record with the event name
 * `otel_sink.alert.notification`, with the values of CAP 1.2. A delivery service (for example the notify procedures)
 * reads these events, or gets each notice from the option `onNotification`. The sink sends nothing on the network.
 *
 * Silences, contact points and the tree of notification policies are data too. A silence stops the notices of the
 * instances that its matchers select, for its time. It does not stop the state history. The config gives silences, and
 * a person adds silences at run time (`./silences.ts`).
 * Each time is in milliseconds since the epoch, and each duration is in milliseconds.
 */
import type { DatabaseSync } from "node:sqlite";
import { isRecord } from "@mark1russell7/optional/read";
import { errorType } from "@mark1russell7/otel-ts/error-kind";
import { canonicalJson, sha256Hex } from "@mark1russell7/rigor-generators";
import { context, SpanStatusCode, trace } from "@opentelemetry/api";
import type { CoverageCheck } from "./coverage-check.ts";
import { COVERAGE_MEASURES, coverageSeries, isCoverageMeasure } from "./coverage-series.ts";
import { logql, MAX_POINTS, type SeriesView } from "./logql.ts";
import { matcherProblems, matchesAll, type LabelMatcher } from "./matchers.ts";
import { promql } from "./promql.ts";
import { budget, type BudgetView, type Slo } from "./slo.ts";
import { BURN_RULES, type BurnAlert } from "./slo-crossing.ts";
import { silencesOf, storedSilences, type Silence, type StoredSilence } from "./silences.ts";
import { ALL_LOGS, jsonPathOf, nanosOf, pointCount } from "./tables.ts";
import type { LogRow } from "./otlp.ts";

/** The event name of each change of the state of an alert instance */
export const ALERT_STATE_EVENT = "otel_sink.alert.state";
/** The event name of each notice of an alert instance to a contact point */
export const ALERT_NOTIFICATION_EVENT = "otel_sink.alert.notification";
/** The service name of the records of the alert engine */
export const ALERT_SERVICE = "otel-sink";

/** The attribute keys of the records of the alert engine */
export const ALERT_ATTRIBUTES = {
  rule: "otel_sink.alert.rule",
  instance: "otel_sink.alert.instance",
  labels: "otel_sink.alert.labels",
  state: "otel_sink.alert.state",
  previous: "otel_sink.alert.previous",
  value: "otel_sink.alert.value",
  activeMs: "otel_sink.alert.active_ms",
  silenced: "otel_sink.alert.silenced",
  error: "otel_sink.alert.error",
  operation: "otel_sink.alert.operation",
  contactPoint: "otel_sink.alert.contact_point",
  severity: "otel_sink.alert.severity",
  delivery: "otel_sink.alert.delivery",
} as const;

/**
 * The measures of a rule with the language `slo`. Each SLO with a value is one series, with the labels `slo` and `service`:
 *
 * - `burn.fast` and `burn.slow`: the smaller burn rate of the two windows of the burn alert (`BURN_RULES`).
 * - `spent`: the share of the error budget that the window of the SLO spent.
 * - `difference`: the absolute difference of the good share of the sink and the good share that the service reports.
 */
export const SLO_MEASURES = ["burn.fast", "burn.slow", "spent", "difference"] as const;
/** A measure of a rule with the language `slo` */
export type SloMeasure = (typeof SLO_MEASURES)[number];

/** The query of a rule: a saved query of the sink */
export interface AlertQuery {
  /**
   * The language of the query. `slo` reads the error budgets of the SLOs of the sink, and `coverage` reads the newest
   * check of the coverage. The two read no window of points.
   */
  readonly language: "promql" | "logql" | "slo" | "coverage";
  /**
   * The text of the query. A LogQL query must be a metric query, for example
   * `sum(count_over_time({service="a"} |= "error" [5m]))`. The text of the language `slo` is one of `SLO_MEASURES`,
   * and the text of the language `coverage` is one of `COVERAGE_MEASURES`.
   */
  readonly text: string;
  /** The window of each evaluation, in milliseconds, up to the time of the evaluation. The default is 5 minutes, the maximum `MAX_ALERT_RANGE_MS`. */
  readonly rangeMs?: number | undefined;
  /** The step of the series of each evaluation, in milliseconds. The default is one minute, but at most `rangeMs`. */
  readonly stepMs?: number | undefined;
  /** The id of the saved query of a page that this query comes from, when it comes from one. The engine does not read it. */
  readonly savedQuery?: string | undefined;
}

/** The reducers of the points of a series in the window: each gives one value, or null for a series with no point */
export const REDUCERS = ["last", "min", "max", "mean", "sum", "count"] as const;
/** The reducer of the points of a series in the window */
export type Reducer = (typeof REDUCERS)[number];

/** The comparisons of a value with the threshold */
export const COMPARISONS = [">", ">=", "<", "<=", "==", "!="] as const;
/** The comparison of a value with the threshold */
export type Comparison = (typeof COMPARISONS)[number];

/** The CAP 1.2 severity of the notices of a rule, in lower case as in the alerts home */
export type AlertSeverity = "extreme" | "severe" | "moderate" | "minor" | "unknown";

/** The states of an alert instance */
export const ALERT_STATES = ["normal", "pending", "alerting", "recovering", "nodata", "error"] as const;
/** The state of an alert instance */
export type AlertState = (typeof ALERT_STATES)[number];

/** An alert rule, as data */
export interface AlertRule {
  /** The id of the rule, unique in its list: letters, digits, `.`, `_` and `-` */
  readonly id: string;
  /** The title of the rule: the headline of its notices */
  readonly title: string;
  readonly query: AlertQuery;
  /** The reducer of the points of each series. The default is `last`. */
  readonly reduce?: Reducer | undefined;
  /** The condition of a firing instance: the reduced value, the comparison and the threshold */
  readonly condition: { readonly op: Comparison; readonly threshold: number };
  /** The time that the condition must hold before the instance fires. 0 fires at the first evaluation. */
  readonly pendingMs: number;
  /** The time that an instance keeps firing after the condition stops. The default is 0. */
  readonly keepFiringMs?: number | undefined;
  /**
   * The state when the query gives no series: `nodata` (the default), `alerting` (a firing condition), `normal` (no
   * firing condition) or `keep` (each instance keeps its state).
   */
  readonly noData?: "nodata" | "alerting" | "normal" | "keep" | undefined;
  /** The state when the query cannot run: `error` (the default, it fires), `alerting` (a firing condition) or `keep`. */
  readonly onError?: "error" | "alerting" | "keep" | undefined;
  /** The labels of the rule. They go on each instance, over the labels of the series. */
  readonly labels?: { readonly [name: string]: string } | undefined;
  /** The CAP severity of the notices. The default is `moderate`. */
  readonly severity?: AlertSeverity | undefined;
}

/**
 * A contact point: a named target of notices. The kind names the delivery service, for example `ntfy` or `pushover`. The
 * settings are not secret, for example a topic. A secret is a name of a secret of the delivery service, never its value.
 */
export interface ContactPoint {
  readonly name: string;
  readonly kind: string;
  readonly settings?: { readonly [key: string]: string } | undefined;
}

/**
 * A notification policy: a node of a tree. A notice goes to the first child whose matchers select the instance, and to
 * the next children too when that child has `continue`. With no such child, it goes to the contact point of the node.
 * A child with no contact point takes the contact point of its parent, and the same for `repeatIntervalMs`.
 */
export interface NotificationPolicy {
  readonly matchers?: readonly LabelMatcher[] | undefined;
  readonly contactPoint?: string | undefined;
  /** The time between two notices of a firing instance to one contact point. The default of the root is 4 hours. */
  readonly repeatIntervalMs?: number | undefined;
  readonly continue?: boolean | undefined;
  readonly routes?: readonly NotificationPolicy[] | undefined;
}

/** The alert rules, the contact points, the policy tree and the silences of a sink */
export interface AlertingConfig {
  readonly rules: readonly AlertRule[];
  readonly contactPoints?: readonly ContactPoint[] | undefined;
  /** The root of the policy tree. It must have a contact point when the config has a contact point. */
  readonly policy?: NotificationPolicy | undefined;
  readonly silences?: readonly Silence[] | undefined;
}

/** The repeat interval of the root policy when it gives none: 4 hours, as in Grafana */
export const DEFAULT_REPEAT_MS: number = 4 * 60 * 60 * 1000;
/** The window of an evaluation when the query gives none: 5 minutes */
export const DEFAULT_RANGE_MS: number = 5 * 60 * 1000;
/** The step of an evaluation when the query gives none: 1 minute */
export const DEFAULT_STEP_MS: number = 60 * 1000;
/** The most series of one evaluation. More series are an error of the rule. */
export const MAX_SERIES = 500;
/** The largest window of an evaluation: 12 hours. The engine evaluates each rule at each tick, so a long window costs much each time. */
export const MAX_ALERT_RANGE_MS: number = 12 * 60 * 60 * 1000;
/** The time limit of the evaluation of one rule when the options give none: 10 seconds */
export const DEFAULT_RULE_TIMEOUT_MS = 10_000;
/** The time limit of the evaluations of one tick when the options give none: 30 seconds */
export const DEFAULT_TICK_BUDGET_MS = 30_000;
/** The time that the view shows a silence of the store after its end: 7 days */
const ENDED_SILENCE_VIEW_MS = 7 * 24 * 60 * 60 * 1000;

/** The wait before the engine sends a notice again after its first failed delivery: 30 seconds. Each next wait is two times longer. */
export const FIRST_RESEND_MS = 30_000;

/** The most deliveries of the notice of an end. After the last one, the engine drops the notice. */
export const MAX_CANCEL_TRIES = 8;

/** The most records of states and notices that wait for the store when it takes no write. The oldest records go first. */
export const MAX_UNWRITTEN = 10_000;

/** The time limit of one delivery of a notice when the options give none: 10 seconds */
export const DEFAULT_DELIVERY_TIMEOUT_MS = 10_000;
/** The most state events of one read of the restore. The restore reads page after page, so it reads each instance. */
export const RESTORE_PAGE = 1000;

const ID = /^[A-Za-z0-9._-]{1,128}$/;

const durationProblem = (name: string, value: number | undefined, positive = false): string[] =>
  value === undefined || (Number.isFinite(value) && (positive ? value > 0 : value >= 0)) ? [] : [`${name} must be a finite number ${positive ? "above" : "of at least"} 0`];

const policyProblems = (policy: NotificationPolicy, names: ReadonlySet<string>, path: string): string[] => [
  ...matcherProblems(path, policy.matchers),
  ...(policy.contactPoint === undefined || names.has(policy.contactPoint) ? [] : [`${path}: no contact point ${policy.contactPoint}`]),
  ...durationProblem(`${path}: repeatIntervalMs`, policy.repeatIntervalMs, true),
  ...(policy.routes ?? []).flatMap((child, index) => policyProblems(child, names, `${path}.routes[${index}]`)),
];

const isMeasure = (text: string): text is SloMeasure => (SLO_MEASURES as readonly string[]).includes(text);

/** This function gives the problems of the query of a rule with the language `slo`. A rule that no SLO can answer is a problem. */
const sloQueryProblems = (where: string, text: string, slos: readonly Slo[]): string[] => {
  if (!isMeasure(text)) return [`${where}: the text of an slo query must be one of ${SLO_MEASURES.join(", ")}`];
  if (slos.length === 0) return [`${where}: the sink has no SLOs`];
  return text === "difference" && slos.every((slo) => slo.reported === undefined) ? [`${where}: no SLO has a reported share`] : [];
};

/** This function gives the problems of the query of a rule with the language `coverage`. A rule with no check to read is a problem. */
const coverageQueryProblems = (where: string, text: string, hasCoverage: boolean): string[] => {
  if (!isCoverageMeasure(text)) return [`${where}: the text of a coverage query must be one of ${COVERAGE_MEASURES.join(", ")}`];
  return hasCoverage ? [] : [`${where}: the sink has no gate of the coverage`];
};

/**
 * This function gives the problems of an alerting config. An empty list means that the engine can run it. `slos` is the
 * list of the SLOs of the sink, for the rules with the language `slo`. `hasCoverage` tells if the sink checks a gate of
 * the coverage, for the rules with the language `coverage`.
 */
export const alertingProblems = (config: AlertingConfig, slos: readonly Slo[] = [], hasCoverage = false): string[] => {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const rule of config.rules) {
    const where = `rule ${rule.id}`;
    if (!ID.test(rule.id)) problems.push(`${where}: the id must have 1 to 128 letters, digits, ".", "_" or "-"`);
    if (ids.has(rule.id)) problems.push(`${where}: the id is not unique`);
    ids.add(rule.id);
    if (rule.title.trim() === "") problems.push(`${where}: the title is empty`);
    if (rule.query.language === "slo") problems.push(...sloQueryProblems(where, rule.query.text, slos));
    else if (rule.query.language === "coverage") problems.push(...coverageQueryProblems(where, rule.query.text, hasCoverage));
    else if (rule.query.language !== "promql" && rule.query.language !== "logql") problems.push(`${where}: the language must be promql, logql, slo or coverage`);
    else if (rule.query.text.trim() === "") problems.push(`${where}: the query is empty`);
    problems.push(...durationProblem(`${where}: rangeMs`, rule.query.rangeMs, true), ...durationProblem(`${where}: stepMs`, rule.query.stepMs, true));
    const rangeMs = rule.query.rangeMs ?? DEFAULT_RANGE_MS;
    if (rangeMs > MAX_ALERT_RANGE_MS) problems.push(`${where}: rangeMs must be at most ${MAX_ALERT_RANGE_MS} (12 hours)`);
    else if (rangeMs > 0 && (rule.query.stepMs ?? 1) > 0 && pointCount(0, rangeMs, Math.min(rule.query.stepMs ?? DEFAULT_STEP_MS, rangeMs)) > MAX_POINTS)
      problems.push(`${where}: stepMs must give at most ${MAX_POINTS} points in rangeMs`);
    problems.push(...durationProblem(`${where}: pendingMs`, rule.pendingMs), ...durationProblem(`${where}: keepFiringMs`, rule.keepFiringMs));
    if (rule.reduce !== undefined && !REDUCERS.includes(rule.reduce)) problems.push(`${where}: no reducer ${rule.reduce}`);
    if (!COMPARISONS.includes(rule.condition.op)) problems.push(`${where}: no comparison ${rule.condition.op}`);
    if (!Number.isFinite(rule.condition.threshold)) problems.push(`${where}: the threshold must be a finite number`);
  }
  const names = new Set<string>();
  for (const point of config.contactPoints ?? []) {
    if (point.name === "" || names.has(point.name)) problems.push(`contact point ${point.name}: the name must be unique and not empty`);
    names.add(point.name);
  }
  if (config.policy !== undefined) problems.push(...policyProblems(config.policy, names, "policy"));
  if (names.size > 0 && config.policy?.contactPoint === undefined) problems.push("policy: the root needs a contact point");
  const silenceIds = new Set<string>();
  for (const silence of config.silences ?? []) {
    const where = `silence ${silence.id}`;
    if (silence.id === "" || silenceIds.has(silence.id)) problems.push(`${where}: the id must be unique and not empty`);
    silenceIds.add(silence.id);
    if (silence.matchers.length === 0) problems.push(`${where}: a silence needs at least one matcher`);
    if (!(silence.endsMs > silence.startsMs)) problems.push(`${where}: the end must be after the start`);
    problems.push(...matcherProblems(where, silence.matchers));
  }
  return problems;
};

/**
 * This function reads an alerting config from JSON text, for example the file of `SINK_ALERTS`. It throws a `RangeError`
 * for a value that is not an object with a list of rules. `alertEngine` checks the rest with `alertingProblems`.
 */
export const alertingOf = (json: string): AlertingConfig => {
  const value: unknown = JSON.parse(json);
  if (!isRecord(value) || !Array.isArray(value["rules"])) throw new RangeError("the alerting config must be a JSON object with a list of rules");
  return value as unknown as AlertingConfig;
};

/** This function gives one value of the points of a series, or null with no point. */
export const reduce = (values: readonly number[], reducer: Reducer): number | null => {
  const finite = values.filter((value) => !Number.isNaN(value));
  if (reducer === "count") return finite.length;
  if (finite.length === 0) return null;
  if (reducer === "last") return finite[finite.length - 1]!;
  if (reducer === "min") return Math.min(...finite);
  if (reducer === "max") return Math.max(...finite);
  const sum = finite.reduce((total, value) => total + value, 0);
  return reducer === "sum" ? sum : sum / finite.length;
};

/** This function tells if a value passes the threshold of a condition. */
export const breaches = (value: number, condition: AlertRule["condition"]): boolean => {
  const t = condition.threshold;
  switch (condition.op) {
    case ">":
      return value > t;
    case ">=":
      return value >= t;
    case "<":
      return value < t;
    case "<=":
      return value <= t;
    case "==":
      return value === t;
    case "!=":
      return value !== t;
  }
};

/** One target of the notices of an instance: a contact point and its repeat interval */
export interface RouteTarget {
  readonly contactPoint: string;
  readonly repeatIntervalMs: number;
}

/** This function gives the contact points of a set of labels from the policy tree, in the order of the tree, each one once. */
export const routesOf = (labels: { readonly [name: string]: string }, policy: NotificationPolicy | undefined): RouteTarget[] => {
  if (policy?.contactPoint === undefined) return [];
  const walk = (node: NotificationPolicy, parent: RouteTarget): RouteTarget[] => {
    const own: RouteTarget = { contactPoint: node.contactPoint ?? parent.contactPoint, repeatIntervalMs: node.repeatIntervalMs ?? parent.repeatIntervalMs };
    const found: RouteTarget[] = [];
    for (const child of node.routes ?? []) {
      if (!matchesAll(labels, child.matchers)) continue;
      found.push(...walk(child, own));
      if (child.continue !== true) break;
    }
    return found.length > 0 ? found : [own];
  };
  const all = walk(policy, { contactPoint: policy.contactPoint, repeatIntervalMs: policy.repeatIntervalMs ?? DEFAULT_REPEAT_MS });
  return all.filter((target, index) => all.findIndex((other) => other.contactPoint === target.contactPoint) === index);
};

/** One observation of an instance at an evaluation */
export type Observation =
  | { readonly kind: "value"; readonly value: number }
  /** The query gave no point for the series of this instance */
  | { readonly kind: "absent" }
  /** The query gave no series: the instance of the rule labels */
  | { readonly kind: "nodata" }
  /** The query cannot run: the instance of the rule labels */
  | { readonly kind: "error"; readonly message: string };

/** The state of one alert instance */
export interface InstanceState {
  readonly state: AlertState;
  /** The time of the start of the state */
  readonly sinceMs: number;
  /** The time of the start of the active period (`pending`, then `alerting` and `recovering`), or null when not active */
  readonly activeMs: number | null;
  /** The last value, or null when the last observation had no value */
  readonly value: number | null;
  /** The error of the last evaluation, when the query cannot run */
  readonly error?: string | undefined;
}

/**
 * This function tells if a state sends notices: `alerting`, `recovering`, `nodata` and `error`. As in Grafana, a rule
 * whose query gives no series sends a notice by default. The option `noData` of the rule selects another state.
 */
export const isFiring = (state: AlertState): boolean => state === "alerting" || state === "recovering" || state === "nodata" || state === "error";

/**
 * This function gives the next state of an instance from its state and one observation at the time `nowMs`. It is pure.
 * A state that does not change keeps its `sinceMs`.
 */
export const nextState = (rule: AlertRule, previous: InstanceState | undefined, observation: Observation, nowMs: number): InstanceState => {
  const before: InstanceState = previous ?? { state: "normal", sinceMs: nowMs, activeMs: null, value: null };
  const to = (state: AlertState, activeMs: number | null, value: number | null, error?: string): InstanceState => ({
    state,
    sinceMs: state === before.state ? before.sinceMs : nowMs,
    activeMs,
    value,
    ...(error === undefined ? {} : { error }),
  });
  let breach: boolean;
  let value: number | null = null;
  if (observation.kind === "nodata") {
    const mode = rule.noData ?? "nodata";
    if (mode === "keep") return previous ?? before;
    if (mode === "nodata") return to("nodata", null, null);
    breach = mode === "alerting";
  } else if (observation.kind === "error") {
    const mode = rule.onError ?? "error";
    if (mode === "keep") return previous ?? before;
    if (mode === "error") return to("error", before.state === "error" ? before.activeMs : nowMs, null, observation.message);
    breach = true;
  } else if (observation.kind === "absent") {
    breach = false;
  } else {
    value = observation.value;
    breach = breaches(observation.value, rule.condition);
  }
  const active = before.state === "pending" || before.state === "alerting" || before.state === "recovering";
  if (breach) {
    if (before.state === "alerting" || before.state === "recovering") return to("alerting", before.activeMs, value);
    const start = active && before.activeMs !== null ? before.activeMs : nowMs;
    return to(nowMs - start >= rule.pendingMs ? "alerting" : "pending", start, value);
  }
  const keep = rule.keepFiringMs ?? 0;
  if (before.state === "alerting" && keep > 0) return to("recovering", before.activeMs, value);
  if (before.state === "recovering" && nowMs - before.sinceMs < keep) return to("recovering", before.activeMs, value);
  return to("normal", null, value);
};

/** The CAP 1.2 values of a notice, in lower case as in the alerts home */
export interface CapValues {
  readonly status: "actual";
  /** `alert` for a new firing instance, `update` for a repeat, `cancel` for its end */
  readonly msgType: "alert" | "update" | "cancel";
  readonly category: "system";
  readonly certainty: "observed";
  readonly severity: AlertSeverity;
  /** `immediate` for a firing instance, `past` for its end */
  readonly urgency: "immediate" | "past";
  /** The event of CAP: the title of the rule */
  readonly event: string;
  readonly headline: string;
}

/** One notice of an instance to a contact point */
export interface AlertNotification {
  readonly atMs: number;
  readonly rule: string;
  readonly instance: string;
  readonly labels: { readonly [name: string]: string };
  readonly state: AlertState;
  readonly value: number | null;
  readonly contactPoint: string;
  readonly cap: CapValues;
}

/** One instance of a rule, for the rules page */
export interface InstanceView extends InstanceState {
  readonly instance: string;
  readonly labels: { readonly [name: string]: string };
  /** The ids of the silences that stop its notices now */
  readonly silencedBy: readonly string[];
  /** The contact points of its notices */
  readonly contactPoints: readonly string[];
}

/** One rule and its instances, for the rules page */
export interface RuleView {
  readonly rule: AlertRule;
  /** The time of the last evaluation, or null before the first one */
  readonly evaluatedMs: number | null;
  /** The duration of the last evaluation, in milliseconds */
  readonly durationMs: number | null;
  readonly instances: readonly InstanceView[];
}

/** One silence, for the rules page */
export interface SilenceView extends Silence {
  /** True between the start and the end of the silence */
  readonly active: boolean;
  /** The id of the principal that added the silence at run time. A silence of the config has none, and no write can end it. */
  readonly createdBy?: string | undefined;
  readonly createdMs?: number | undefined;
}

/** The answer of `GET /api/alerts`: the rules with their instances, the silences, the contact points and the policy */
export interface AlertsView {
  readonly rules: readonly RuleView[];
  /** The silences of the config, then the silences of the store: each one that did not end, or that ended in the last 7 days */
  readonly silences: readonly SilenceView[];
  readonly contactPoints: readonly ContactPoint[];
  readonly policy: NotificationPolicy | null;
}

/** The counts of the alert engine after its start, for the metrics of the sink */
export interface AlertCounts {
  /** The instances in each state now */
  readonly instances: { readonly [state in AlertState]: number };
  /**
   * The evaluations of the rules: `ok` when the query ran, `error` when it cannot run, `timeout` when it took more than
   * the time limit of a rule, and `skipped` for a rule that a tick did not evaluate because the tick used its time budget
   */
  readonly evaluations: { readonly ok: number; readonly error: number; readonly timeout: number; readonly skipped: number };
  /** The notices by CAP message type, and the notices that a silence stopped */
  readonly notifications: { readonly alert: number; readonly update: number; readonly cancel: number; readonly silenced: number; readonly failed: number };
}

/** The result of one tick of the engine */
export interface TickResult {
  /** The changes of a state, as rows of the store */
  readonly changes: number;
  readonly notifications: readonly AlertNotification[];
  /** The ids of the rules that the tick did not evaluate, because the tick used its time budget. The next tick starts with them. */
  readonly skipped: readonly string[];
}

/** The context of one delivery of a notice */
export interface DeliveryContext {
  /** This signal aborts when the delivery passes its time limit. The engine then counts the delivery as failed. */
  readonly signal: AbortSignal;
  /** The contact point of the notice, with its kind and its settings: what a delivery service needs to send the notice */
  readonly contactPoint: ContactPoint;
}

/** The options of the alert engine */
export interface AlertEngineOptions {
  /**
   * This function gets each notice. A throw counts as a failed delivery: the engine goes on, and the event records it.
   * The engine sends the notice again at a later tick, after a wait that grows from `FIRST_RESEND_MS`. Thus a contact
   * point can get a notice two times when it took the first one and its answer did not come.
   * The notices of one contact point go one after another, and the contact points go in parallel. With no function, the
   * event of the notice has the delivery `none`.
   */
  readonly onNotification?: ((notice: AlertNotification, context: DeliveryContext) => void | Promise<void>) | undefined;
  /** The window of the read of the newest states at the first tick, after a restart. The default is 7 days. */
  readonly restoreMs?: number | undefined;
  /**
   * The time limit of the evaluation of one rule, in milliseconds. The default is `DEFAULT_RULE_TIMEOUT_MS`. The query
   * of the store is synchronous, so the engine cannot stop it. A rule that passes the limit gets the outcome `timeout`:
   * the engine does not use its answer, and the rule goes to the state of its option `onError`.
   */
  readonly ruleTimeoutMs?: number | undefined;
  /**
   * The time budget of the evaluations of one tick, in milliseconds. The default is `DEFAULT_TICK_BUDGET_MS`. When a tick
   * passes it, the engine skips the next rules, and the next tick starts with the first skipped rule. Each tick
   * evaluates one rule at least.
   */
  readonly tickBudgetMs?: number | undefined;
  /**
   * The time limit of one delivery, in milliseconds. The default is `DEFAULT_DELIVERY_TIMEOUT_MS`. A late delivery
   * fails, and the next notices of its contact point in the same tick fail with no call. Thus one stuck contact point
   * costs one time limit for each tick, and the loop goes on.
   */
  readonly deliveryTimeoutMs?: number | undefined;
  /** The monotonic clock of the time limits, in milliseconds. The default is `performance.now`. A test gives a fake clock. */
  readonly elapsed?: (() => number) | undefined;
  /** The SLOs of the sink, for the rules with the language `slo` */
  readonly slos?: readonly Slo[] | undefined;
  /**
   * This function gives the newest check of the coverage, or null before the first check, for the rules with the
   * language `coverage`. With no function, such a rule is a problem of the config.
   */
  readonly coverage?: (() => CoverageCheck | null) | undefined;
}

/** The labels of an instance: the series labels, then the rule labels, then `alertname` */
export const instanceLabels = (rule: AlertRule, series: { readonly [name: string]: string }): Record<string, string> => ({
  ...series,
  ...rule.labels,
  alertname: rule.id,
});

/** The id of an instance: the first 16 hex digits of the SHA-256 of the canonical JSON of its labels */
export const instanceIdOf = (labels: { readonly [name: string]: string }): string => sha256Hex(canonicalJson(labels, { form: "json" })).slice(0, 16);

const tracer = () => trace.getTracer("@mark1russell7/otel-sink");

/** This function gives the value of a measure from the budget of an SLO, or null with no measure. */
const measureOf = (view: BudgetView, measure: SloMeasure): number | null => {
  if (measure === "spent") return view.spent;
  if (measure === "difference") return view.reported?.difference ?? null;
  const alert: BurnAlert = measure === "burn.fast" ? "fast" : "slow";
  const windows = BURN_RULES.find((rule) => rule.alert === alert);
  const long = windows === undefined ? null : view.burn[windows.long];
  const short = windows === undefined ? null : view.burn[windows.short];
  return typeof long === "number" && typeof short === "number" ? Math.min(long, short) : null;
};

/** This function gives one series for each SLO with a value of the measure. The series has one point, at the time `nowMs`. */
const sloSeries = (db: DatabaseSync, text: string, slos: readonly Slo[], nowMs: number): readonly SeriesView[] => {
  if (!isMeasure(text)) throw new Error(`no SLO measure ${text}`);
  return slos.flatMap((slo) => {
    const value = measureOf(budget(db, slo, nowMs), text);
    return value === null ? [] : [{ labels: { slo: slo.id, service: slo.service }, points: [{ timeMs: nowMs, value }] }];
  });
};

/**
 * This function runs the query of a rule at the time `nowMs` and gives the series. It throws for a query that cannot run.
 * `slos` is the list of the SLOs of the sink, for a query with the language `slo`. `coverage` is the newest check of the
 * coverage, for a query with the language `coverage`.
 */
export const ruleSeries = (db: DatabaseSync, rule: AlertRule, nowMs: number, slos: readonly Slo[] = [], coverage: CoverageCheck | null = null): readonly SeriesView[] => {
  if (rule.query.language === "slo") return sloSeries(db, rule.query.text, slos, nowMs);
  if (rule.query.language === "coverage") {
    if (!isCoverageMeasure(rule.query.text)) throw new Error(`no coverage measure ${rule.query.text}`);
    const series = coverageSeries(coverage, rule.query.text, nowMs);
    if (series.length > MAX_SERIES) throw new Error(`the check of the coverage gives more than ${MAX_SERIES} series`);
    return series;
  }
  const rangeMs = rule.query.rangeMs ?? DEFAULT_RANGE_MS;
  const stepMs = Math.min(rule.query.stepMs ?? DEFAULT_STEP_MS, rangeMs);
  const window = { sinceMs: nowMs - rangeMs, untilMs: nowMs, limit: MAX_SERIES + 1, query: rule.query.text, stepMs };
  if (rule.query.language === "promql") {
    const answer = promql(db, window, nowMs);
    if (answer.truncated) throw new Error(`the query gives more than ${MAX_SERIES} series`);
    return answer.series;
  }
  const answer = logql(db, window, nowMs);
  if (answer.kind !== "series") throw new Error("a LogQL rule needs a metric query, not a log query");
  if (answer.truncated) throw new Error(`the query gives more than ${MAX_SERIES} series`);
  return answer.series;
};

const SEVERITY_NUMBER: Readonly<Record<AlertState, number>> = { normal: 9, pending: 9, alerting: 13, recovering: 13, nodata: 13, error: 17 };

interface Instance {
  labels: Record<string, string>;
  state: InstanceState;
  /** The last notice to each contact point that has an open notice */
  sent: Map<string, LastSend>;
}

/** The last notice of an instance to one contact point */
interface LastSend {
  readonly atMs: number;
  /** True when the contact point got a notice of this firing */
  readonly got: boolean;
  /** The failed deliveries after the last one that worked */
  readonly failures: number;
  /** True for the notice of the end */
  readonly ending: boolean;
}

/** The wait before the engine sends a notice again, after the count of failed deliveries: 30 s, then two times more after each one */
const resendMs = (failures: number): number => FIRST_RESEND_MS * 2 ** (failures - 1);

interface RuleRun {
  instances: Map<string, Instance>;
  evaluatedMs: number | null;
  durationMs: number | null;
}

/** The error of an evaluation or a delivery that passed its time limit */
class AlertTimeoutError extends Error {
  override readonly name = "AlertTimeoutError";
}

/** One state event of the restore: the newest state event of one instance */
interface StateRow {
  readonly timeMs: number;
  readonly attributes: { readonly [key: string]: unknown };
}

/**
 * This function gives the newest state event of each instance from `sinceMs`, in the order of the instance ids. It reads
 * `RESTORE_PAGE` instances at a time, after the last id of the page before. Thus it reads each instance, with no limit.
 */
function* newestStates(db: DatabaseSync, sinceMs: number): Generator<StateRow> {
  const path = jsonPathOf(ALERT_ATTRIBUTES.instance);
  // With one MAX() in the select, SQLite takes the other columns from the row of the maximum: the newest event of each instance.
  const page = db.prepare(
    `SELECT json_extract(attributes, ?) AS id, MAX(time_ns) / 1000000 AS timeMs, attributes FROM ${ALL_LOGS}
     WHERE event_name = ? AND time_ns >= ? AND json_extract(attributes, ?) > ? GROUP BY id ORDER BY id LIMIT ?`,
  );
  let after = "";
  for (;;) {
    const rows = page.all(path, ALERT_STATE_EVENT, nanosOf(sinceMs), path, after, RESTORE_PAGE);
    for (const row of rows) yield { timeMs: Number(row["timeMs"]), attributes: JSON.parse(String(row["attributes"])) as StateRow["attributes"] };
    if (rows.length < RESTORE_PAGE) return;
    after = String(rows[rows.length - 1]!["id"]);
  }
}

/** The newest notice of one instance to one contact point, from the events of the store */
interface NoticeRow {
  readonly timeMs: number;
  readonly attributes: { readonly [key: string]: unknown };
}

/** This function gives the newest notice event of each instance and contact point from `sinceMs`. */
function* newestNotices(db: DatabaseSync, sinceMs: number): Generator<NoticeRow> {
  const rows = db
    .prepare(
      `SELECT MAX(time_ns) / 1000000 AS timeMs, attributes FROM ${ALL_LOGS}
       WHERE event_name = ? AND time_ns >= ? GROUP BY json_extract(attributes, ?), json_extract(attributes, ?)`,
    )
    .iterate(ALERT_NOTIFICATION_EVENT, nanosOf(sinceMs), jsonPathOf(ALERT_ATTRIBUTES.instance), jsonPathOf(ALERT_ATTRIBUTES.contactPoint));
  for (const row of rows) yield { timeMs: Number(row["timeMs"]), attributes: JSON.parse(String(row["attributes"])) as NoticeRow["attributes"] };
}

/** The alert engine of a sink */
export interface AlertEngine {
  readonly config: AlertingConfig;
  /** This method evaluates each rule at the time `nowMs`, writes the changes and the notices to the store and sends the notices. */
  tick(nowMs: number): Promise<TickResult>;
  /** This method gives the rules with their instances, for the rules page. */
  view(nowMs: number): AlertsView;
  /** This method gives the counts for the metrics of the sink. */
  counts(): AlertCounts;
}

/** The store part that the engine uses: the connection for the queries and the insert of rows */
export interface AlertStore {
  readonly db: DatabaseSync;
  insert(rows: { readonly logs: readonly LogRow[] }): void;
  /** The wait before an insert, when the store has one: no other write of the store holds the write lock after it */
  writable?(): Promise<void>;
}

/**
 * This function makes the alert engine of a config. It throws a `RangeError` with the problems of a bad config. The
 * engine keeps the state of each instance in memory. At its first tick, it reads the newest state of each instance from
 * the events of the store. Thus a restart does not send the notices of a firing instance again, and it sends a notice
 * that failed before the restart.
 */
export const alertEngine = (config: AlertingConfig, store: () => AlertStore, options: AlertEngineOptions = {}): AlertEngine => {
  const problems = alertingProblems(config, options.slos, options.coverage !== undefined);
  if (problems.length > 0) throw new RangeError(`the alerting config has problems: ${problems.join("; ")}`);
  const runs = new Map<string, RuleRun>(config.rules.map((rule) => [rule.id, { instances: new Map(), evaluatedMs: null, durationMs: null }]));
  const evaluations = { ok: 0, error: 0, timeout: 0, skipped: 0 };
  const notices = { alert: 0, update: 0, cancel: 0, silenced: 0, failed: 0 };
  let restored = false;
  /** The records of the ticks whose write failed. The next tick writes them first, so the state history has no hole. */
  let unwritten: readonly LogRow[] = [];

  const contactPoints = new Map<string, ContactPoint>((config.contactPoints ?? []).map((point) => [point.name, point]));
  let known = new Map<string, StoredSilence["matchers"]>();
  /**
   * The silences of the config, then the silences of the store that did not end before `fromMs`. The matchers of a
   * silence do not change. Thus each read uses the matchers of the read before it, and each pattern compiles one time.
   */
  const silencesFrom = (db: DatabaseSync, fromMs: number): readonly (Silence | StoredSilence)[] => {
    const stored = storedSilences(db, fromMs).map((one) => ({ ...one, matchers: known.get(one.id) ?? one.matchers }));
    known = new Map(stored.map((one) => [one.id, one.matchers]));
    return [...(config.silences ?? []), ...stored];
  };

  const elapsed = options.elapsed ?? (() => performance.now());
  const ruleTimeoutMs = options.ruleTimeoutMs ?? DEFAULT_RULE_TIMEOUT_MS;
  const tickBudgetMs = options.tickBudgetMs ?? DEFAULT_TICK_BUDGET_MS;
  const deliveryTimeoutMs = options.deliveryTimeoutMs ?? DEFAULT_DELIVERY_TIMEOUT_MS;
  /** The index of the first rule of the next tick: the first rule that the last tick skipped */
  let nextRule = 0;

  const restore = (db: DatabaseSync, nowMs: number): void => {
    const sinceMs = nowMs - (options.restoreMs ?? 7 * 24 * 60 * 60 * 1000);
    const last = new Map<string, NoticeRow>();
    /** The contact points whose notice of the end failed a short time ago, by instance */
    const openEnds = new Map<string, NoticeRow[]>();
    for (const row of newestNotices(db, sinceMs)) {
      const instance = String(row.attributes[ALERT_ATTRIBUTES.instance]);
      last.set(`${instance} ${String(row.attributes[ALERT_ATTRIBUTES.contactPoint])}`, row);
      // An older one had its last try before the restart, or its news is too old.
      const open = row.attributes[ALERT_ATTRIBUTES.operation] === "cancel" && row.attributes[ALERT_ATTRIBUTES.delivery] === "failed" && nowMs - row.timeMs < resendMs(MAX_CANCEL_TRIES);
      if (open && contactPoints.has(String(row.attributes[ALERT_ATTRIBUTES.contactPoint]))) openEnds.set(instance, [...(openEnds.get(instance) ?? []), row]);
    }
    for (const row of newestStates(db, sinceMs)) {
      const a = row.attributes;
      const run = runs.get(String(a[ALERT_ATTRIBUTES.rule]));
      const state = String(a[ALERT_ATTRIBUTES.state]) as AlertState;
      const id = String(a[ALERT_ATTRIBUTES.instance]);
      const ends = openEnds.get(id) ?? [];
      if (run === undefined || !ALERT_STATES.includes(state) || (state === "normal" && ends.length === 0)) continue;
      let labels: Record<string, string>;
      try {
        labels = JSON.parse(String(a[ALERT_ATTRIBUTES.labels])) as Record<string, string>;
      } catch {
        continue;
      }
      const active = a[ALERT_ATTRIBUTES.activeMs];
      const value = a[ALERT_ATTRIBUTES.value];
      const instance: Instance = {
        labels,
        state: { state, sinceMs: row.timeMs, activeMs: typeof active === "number" ? active : null, value: typeof value === "number" ? value : null },
        sent: new Map(),
      };
      if (isFiring(state)) {
        for (const { contactPoint } of routesOf(labels, config.policy)) {
          const notice = last.get(`${id} ${contactPoint}`);
          const operation = notice?.attributes[ALERT_ATTRIBUTES.operation];
          const failed = notice?.attributes[ALERT_ATTRIBUTES.delivery] === "failed";
          // The notice of the end of an earlier firing, or a silence at the firing: this firing sent nothing yet.
          if (operation === "cancel" || (notice === undefined && a[ALERT_ATTRIBUTES.silenced] !== undefined)) continue;
          // Each other firing instance sent its notice before the restart: the next one is a repeat after its interval.
          instance.sent.set(contactPoint, { atMs: notice?.timeMs ?? row.timeMs, got: !failed || operation === "update", failures: failed ? 1 : 0, ending: false });
        }
      } else {
        for (const end of ends) instance.sent.set(String(end.attributes[ALERT_ATTRIBUTES.contactPoint]), { atMs: end.timeMs, got: true, failures: 1, ending: true });
      }
      run.instances.set(id, instance);
    }
  };

  const observe = (db: DatabaseSync, rule: AlertRule, nowMs: number): Map<string, { labels: Record<string, string>; observation: Observation }> => {
    const out = new Map<string, { labels: Record<string, string>; observation: Observation }>();
    const ruleLabels = instanceLabels(rule, {});
    return tracer().startActiveSpan("otel_sink.alert.evaluate", { attributes: { [ALERT_ATTRIBUTES.rule]: rule.id } }, (span) => {
      const started = elapsed();
      try {
        const series = ruleSeries(db, rule, nowMs, options.slos, options.coverage?.() ?? null);
        const tookMs = elapsed() - started;
        if (tookMs > ruleTimeoutMs) throw new AlertTimeoutError(`the evaluation took ${Math.round(tookMs)} ms, more than the limit of ${ruleTimeoutMs} ms`);
        evaluations.ok++;
        if (series.length === 0) out.set(instanceIdOf(ruleLabels), { labels: ruleLabels, observation: { kind: "nodata" } });
        for (const one of series) {
          const labels = instanceLabels(rule, one.labels);
          const value = reduce(
            one.points.map((point) => point.value),
            rule.reduce ?? "last",
          );
          out.set(instanceIdOf(labels), { labels, observation: value === null ? { kind: "absent" } : { kind: "value", value } });
        }
        span.setAttribute("otel_sink.alert.series", series.length);
      } catch (error) {
        if (error instanceof AlertTimeoutError) evaluations.timeout++;
        else evaluations.error++;
        const message = error instanceof Error ? error.message : String(error);
        span.recordException(error instanceof Error ? error : message);
        span.setStatus({ code: SpanStatusCode.ERROR, message });
        span.setAttribute("error.type", errorType(error));
        out.set(instanceIdOf(ruleLabels), { labels: ruleLabels, observation: { kind: "error", message } });
      } finally {
        span.end();
      }
      return out;
    });
  };

  const stateRow = (rule: AlertRule, id: string, instance: Instance, previous: AlertState, silenced: readonly string[], nowMs: number): LogRow => ({
    timeNs: BigInt(Math.floor(nowMs)) * 1_000_000n,
    service: ALERT_SERVICE,
    severity: SEVERITY_NUMBER[instance.state.state],
    body: `${rule.title}: ${previous} to ${instance.state.state}`,
    traceId: null,
    spanId: null,
    eventName: ALERT_STATE_EVENT,
    attributes: JSON.stringify({
      [ALERT_ATTRIBUTES.rule]: rule.id,
      [ALERT_ATTRIBUTES.instance]: id,
      [ALERT_ATTRIBUTES.labels]: canonicalJson(instance.labels, { form: "json" }),
      [ALERT_ATTRIBUTES.state]: instance.state.state,
      [ALERT_ATTRIBUTES.previous]: previous,
      ...(instance.state.value === null ? {} : { [ALERT_ATTRIBUTES.value]: instance.state.value }),
      ...(instance.state.activeMs === null ? {} : { [ALERT_ATTRIBUTES.activeMs]: instance.state.activeMs }),
      ...(instance.state.error === undefined ? {} : { [ALERT_ATTRIBUTES.error]: instance.state.error }),
      [ALERT_ATTRIBUTES.severity]: rule.severity ?? "moderate",
      ...(silenced.length === 0 ? {} : { [ALERT_ATTRIBUTES.silenced]: silenced.join(",") }),
    }),
  });

  const noticeRow = (notice: AlertNotification, delivery: "sent" | "failed" | "none", error?: string): LogRow => ({
    timeNs: BigInt(Math.floor(notice.atMs)) * 1_000_000n,
    service: ALERT_SERVICE,
    severity: notice.cap.msgType === "cancel" ? 9 : 13,
    body: notice.cap.headline,
    traceId: null,
    spanId: null,
    eventName: ALERT_NOTIFICATION_EVENT,
    attributes: JSON.stringify({
      [ALERT_ATTRIBUTES.rule]: notice.rule,
      [ALERT_ATTRIBUTES.instance]: notice.instance,
      [ALERT_ATTRIBUTES.labels]: canonicalJson(notice.labels, { form: "json" }),
      [ALERT_ATTRIBUTES.state]: notice.state,
      [ALERT_ATTRIBUTES.operation]: notice.cap.msgType,
      [ALERT_ATTRIBUTES.contactPoint]: notice.contactPoint,
      [ALERT_ATTRIBUTES.severity]: notice.cap.severity,
      [ALERT_ATTRIBUTES.delivery]: delivery,
      ...(notice.value === null ? {} : { [ALERT_ATTRIBUTES.value]: notice.value }),
      ...(error === undefined ? {} : { [ALERT_ATTRIBUTES.error]: error }),
    }),
  });

  const noticeOf = (rule: AlertRule, id: string, instance: Instance, contactPoint: string, msgType: CapValues["msgType"], nowMs: number): AlertNotification => {
    const value = instance.state.value === null ? "" : ` (value ${instance.state.value})`;
    const what =
      msgType === "cancel"
        ? "resolved"
        : instance.state.state === "error"
          ? `cannot run: ${instance.state.error ?? "error"}`
          : instance.state.state === "nodata"
            ? "no data"
            : "firing";
    return {
      atMs: nowMs,
      rule: rule.id,
      instance: id,
      labels: instance.labels,
      state: instance.state.state,
      value: instance.state.value,
      contactPoint,
      cap: {
        status: "actual",
        msgType,
        category: "system",
        certainty: "observed",
        severity: rule.severity ?? "moderate",
        urgency: msgType === "cancel" ? "past" : "immediate",
        event: rule.title,
        headline: `${rule.title}: ${what}${value}`,
      },
    };
  };

  /**
   * The notices of one instance after its step, per contact point. A cancel goes to each contact point that had a notice,
   * also when its delivery failed: the contact point can have it. A notice that failed goes again after its wait.
   */
  const noticesOf = (rule: AlertRule, id: string, instance: Instance, silenced: boolean, nowMs: number): AlertNotification[] => {
    const out: AlertNotification[] = [];
    if (!isFiring(instance.state.state)) {
      for (const [contactPoint, last] of instance.sent) {
        if (last.ending && nowMs - last.atMs < resendMs(last.failures)) continue;
        instance.sent.set(contactPoint, { ...last, atMs: nowMs, failures: last.ending ? last.failures : 0, ending: true });
        out.push(noticeOf(rule, id, instance, contactPoint, "cancel", nowMs));
      }
      return out;
    }
    for (const target of routesOf(instance.labels, config.policy)) {
      const known = instance.sent.get(target.contactPoint);
      // A new firing after an end starts with an alert, also when the notice of the end did not go out.
      const last = known?.ending === true ? undefined : known;
      if (last !== undefined && nowMs - last.atMs < (last.failures === 0 ? target.repeatIntervalMs : Math.min(resendMs(last.failures), target.repeatIntervalMs))) continue;
      if (silenced) {
        notices.silenced++;
        continue;
      }
      instance.sent.set(target.contactPoint, { atMs: nowMs, got: last?.got ?? false, failures: last?.failures ?? 0, ending: false });
      out.push(noticeOf(rule, id, instance, target.contactPoint, last?.got === true ? "update" : "alert", nowMs));
    }
    return out;
  };

  /** This function keeps the result of a delivery: a notice that failed stays open, and the engine sends it again. */
  const settle = (instance: Instance, contactPoint: string, failed: boolean): void => {
    const last = instance.sent.get(contactPoint);
    if (last === undefined) return;
    if (last.ending && (!failed || last.failures + 1 >= MAX_CANCEL_TRIES)) instance.sent.delete(contactPoint);
    else instance.sent.set(contactPoint, failed ? { ...last, failures: last.failures + 1 } : { ...last, got: true, failures: 0 });
  };

  /** This function delivers one notice with the time limit. It gives the error, or undefined for a delivery that worked. */
  const deliver = async (notice: AlertNotification): Promise<{ error?: string; late?: boolean }> => {
    const send = options.onNotification;
    const contactPoint = contactPoints.get(notice.contactPoint);
    // The check of the config refuses a policy with an unknown contact point.
    if (send === undefined || contactPoint === undefined) return {};
    // The work of the host is in this span, so a request of the host continues its trace.
    const span = tracer().startSpan("otel_sink.alert.deliver", {
      attributes: { [ALERT_ATTRIBUTES.rule]: notice.rule, [ALERT_ATTRIBUTES.contactPoint]: notice.contactPoint, [ALERT_ATTRIBUTES.operation]: notice.cap.msgType },
    });
    const fail = (error: Error): void => {
      span.recordException(error);
      span.setAttribute("error.type", errorType(error));
      span.setStatus({ code: SpanStatusCode.ERROR, message: error.message });
    };
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), deliveryTimeoutMs);
    });
    try {
      const done = context.with(trace.setSpan(context.active(), span), async () => send(notice, { signal: controller.signal, contactPoint }));
      if ((await Promise.race([done, late])) === "late") {
        const error = new AlertTimeoutError(`the delivery took more than ${deliveryTimeoutMs} ms`);
        controller.abort(error);
        // The late answer of the host is no unhandled rejection.
        done.catch(() => undefined);
        fail(error);
        return { error: error.message, late: true };
      }
      return {};
    } catch (thrown) {
      const error = thrown instanceof Error ? thrown : new Error(String(thrown));
      fail(error);
      return { error: error.message };
    } finally {
      span.end();
      clearTimeout(timer);
    }
  };

  /**
   * This function delivers the notices of a tick. The notices of one contact point go in their order, and the contact
   * points go in parallel. After a late delivery, the next notices of that contact point fail with no call.
   */
  const deliverAll = async (all: readonly AlertNotification[]): Promise<(string | undefined)[]> => {
    const errors: (string | undefined)[] = all.map(() => undefined);
    const byPoint = new Map<string, number[]>();
    all.forEach((notice, index) => byPoint.set(notice.contactPoint, [...(byPoint.get(notice.contactPoint) ?? []), index]));
    await Promise.all(
      [...byPoint.values()].map(async (indexes) => {
        let stuck = false;
        for (const index of indexes) {
          if (stuck) {
            errors[index] = "not sent: an earlier delivery to the contact point passed its time limit in this tick";
            continue;
          }
          const result = await deliver(all[index]!);
          errors[index] = result.error;
          stuck = result.late === true;
        }
      }),
    );
    return errors;
  };

  return {
    config,
    async tick(nowMs) {
      const opened = store();
      if (!restored) {
        restore(opened.db, nowMs);
        restored = true;
      }
      // One read for each tick: each rule of the tick sees the same silences.
      const silences = silencesFrom(opened.db, nowMs);
      const rows: LogRow[] = [];
      const sent: AlertNotification[] = [];
      /** The instance of each notice, in the order of the notices */
      const from: Instance[] = [];
      /** The instances with nothing to keep when no notice of them is open after the deliveries */
      const ended: { readonly run: RuleRun; readonly id: string; readonly instance: Instance }[] = [];
      const skipped: string[] = [];
      let changes = 0;
      const tickStarted = elapsed();
      const count = config.rules.length;
      const first = count === 0 ? 0 : nextRule % count;
      nextRule = first;
      for (let k = 0; k < count; k++) {
        const rule = config.rules[(first + k) % count]!;
        if (k > 0 && elapsed() - tickStarted >= tickBudgetMs) {
          // The tick used its budget: the rest wait for the next tick, which starts with them.
          for (let j = k; j < count; j++) skipped.push(config.rules[(first + j) % count]!.id);
          evaluations.skipped += count - k;
          nextRule = (first + k) % count;
          break;
        }
        const run = runs.get(rule.id)!;
        const started = performance.now();
        const seen = observe(opened.db, rule, nowMs);
        const ids = new Set([...run.instances.keys(), ...seen.keys()]);
        // A query that cannot run, or no series with `noData: keep`, says nothing of the known series: each keeps its state.
        const kinds = [...seen.values()].map((one) => one.observation.kind);
        const blind = kinds.includes("error") || (kinds.includes("nodata") && rule.noData === "keep");
        for (const id of ids) {
          const known = run.instances.get(id);
          const observed = seen.get(id);
          if (blind && observed === undefined) continue;
          const instance: Instance = known ?? { labels: observed!.labels, state: { state: "normal", sinceMs: nowMs, activeMs: null, value: null }, sent: new Map() };
          const previous = known?.state.state ?? "normal";
          instance.state = nextState(rule, known?.state, observed?.observation ?? { kind: "absent" }, nowMs);
          const silenced = silencesOf(instance.labels, silences, nowMs);
          if (instance.state.state !== previous) {
            rows.push(stateRow(rule, id, instance, previous, silenced, nowMs));
            changes++;
          }
          for (const notice of noticesOf(rule, id, instance, silenced.length > 0, nowMs)) {
            sent.push(notice);
            from.push(instance);
          }
          run.instances.set(id, instance);
          if (instance.state.state === "normal" && observed === undefined) ended.push({ run, id, instance });
        }
        run.evaluatedMs = nowMs;
        run.durationMs = performance.now() - started;
      }
      const errors = await deliverAll(sent);
      sent.forEach((notice, index) => {
        const error = errors[index];
        if (error === undefined) notices[notice.cap.msgType]++;
        else notices.failed++;
        settle(from[index]!, notice.contactPoint, error !== undefined);
        rows.push(noticeRow(notice, error !== undefined ? "failed" : options.onNotification === undefined ? "none" : "sent", error));
      });
      // A normal instance with no series and no open notice has nothing to keep.
      for (const { run, id, instance } of ended) if (instance.sent.size === 0) run.instances.delete(id);
      unwritten = [...unwritten, ...rows].slice(-MAX_UNWRITTEN);
      if (unwritten.length > 0) {
        await opened.writable?.();
        opened.insert({ logs: unwritten });
        unwritten = [];
      }
      return { changes, notifications: sent, skipped };
    },
    view(nowMs) {
      const silences = silencesFrom(store().db, nowMs - ENDED_SILENCE_VIEW_MS);
      return {
        rules: config.rules.map((rule) => {
          const run = runs.get(rule.id)!;
          return {
            rule,
            evaluatedMs: run.evaluatedMs,
            durationMs: run.durationMs,
            instances: [...run.instances.entries()].map(([instance, one]) => ({
              ...one.state,
              instance,
              labels: one.labels,
              silencedBy: silencesOf(one.labels, silences, nowMs),
              contactPoints: routesOf(one.labels, config.policy).map((target) => target.contactPoint),
            })),
          };
        }),
        silences: silences.map((s) => ({ ...s, active: s.startsMs <= nowMs && nowMs < s.endsMs })),
        contactPoints: config.contactPoints ?? [],
        policy: config.policy ?? null,
      };
    },
    counts() {
      const instances = Object.fromEntries(ALERT_STATES.map((state) => [state, 0])) as Record<AlertState, number>;
      for (const run of runs.values()) for (const one of run.instances.values()) instances[one.state.state]++;
      return { instances, evaluations: { ...evaluations }, notifications: { ...notices } };
    },
  };
};
