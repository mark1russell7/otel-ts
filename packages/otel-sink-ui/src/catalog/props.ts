/**
 * The props of the catalog components of the views, and the start state that they give to a view. It has no React and
 * no Grafana, so a host reads it in Node.js.
 */
import { isRecord } from "@mark1russell7/optional/read";
import { RANGE_PRESETS, TAB_IDS, type SavedView, type TabId } from "../model.ts";
import { PROFILE_KIND_IDS, type ProfileKindId } from "../profiles.ts";

/** The props that each view takes. A prop that a view does not list is not a prop of that view. */
export interface SinkCommonProps {
  /** The name of the view. It is the title and the name of the region for a person who does not see the view. */
  readonly label?: string | undefined;
  /** The service whose telemetry the view shows. The default is all services. */
  readonly service?: string | undefined;
  /** The id of a time range preset of `RANGE_PRESETS`, for example `6h`. The default is `1h`. */
  readonly range?: string | undefined;
  /** The start of an absolute range, in milliseconds since the epoch. It takes the place of `range`, and it needs `to`. */
  readonly from?: number | undefined;
  /** The end of an absolute range, in milliseconds since the epoch. It needs `from`. */
  readonly to?: number | undefined;
}

/** The props of the logs view. */
export interface SinkLogsProps extends SinkCommonProps {
  /** The LogQL query. With it, the view opens in its LogQL mode and runs the query. */
  readonly logql?: string | undefined;
}

/** The props of the traces view. */
export interface SinkTracesProps extends SinkCommonProps {
  /** The TraceQL query. With it, the view opens the saved view "TraceQL" and runs the query. */
  readonly traceql?: string | undefined;
  /** The saved view: the search, the TraceQL view, the shape of the traces or the service graph. */
  readonly saved?: SavedView | undefined;
  /** The trace that the view opens: 32 hexadecimal digits. Another block can set it from the event `pick`. */
  readonly trace?: string | undefined;
  /** The span of that trace whose details are open: 16 hexadecimal digits. */
  readonly span?: string | undefined;
}

/** The props of the metrics view. */
export interface SinkMetricsProps extends SinkCommonProps {
  /** The PromQL query that the view runs first. */
  readonly promql?: string | undefined;
}

/** The props of the profiles view. */
export interface SinkProfilesProps extends SinkCommonProps {
  /** The kind of profile that the view opens first: `cpu`, `alloc` or `inuse`. The default is the CPU. */
  readonly profile?: ProfileKindId | undefined;
}

/** The props of the alerts view. An alert rule is not of one service, so it has no prop `service`. */
export interface SinkAlertsProps extends Omit<SinkCommonProps, "service"> {}

/** The props of a view, by the id of the view. */
export interface SinkPropsOf {
  readonly logs: SinkLogsProps;
  readonly traces: SinkTracesProps;
  readonly metrics: SinkMetricsProps;
  readonly profiles: SinkProfilesProps;
  readonly alerts: SinkAlertsProps;
}

/** The names of the props of each view, in the order of their documentation. */
export const SINK_PROP_NAMES: { readonly [V in TabId]: readonly (keyof SinkPropsOf[V] & string)[] } = {
  logs: ["label", "service", "range", "from", "to", "logql"],
  traces: ["label", "service", "range", "from", "to", "traceql", "saved", "trace", "span"],
  metrics: ["label", "service", "range", "from", "to", "promql"],
  profiles: ["label", "service", "range", "from", "to", "profile"],
  alerts: ["label", "range", "from", "to"],
};

/** The first state that the props give to a view. A field that the props do not set is absent. */
export interface SinkStart {
  readonly service?: string;
  readonly range?: string;
  readonly from?: number;
  readonly to?: number;
  readonly logql?: string;
  readonly promql?: string;
  readonly traceql?: string;
  readonly saved?: SavedView;
  readonly trace?: string;
  readonly span?: string;
  readonly profile?: ProfileKindId;
}

/** A prop that the view cannot use: its name and the reason in words. */
export interface SinkPropProblem {
  readonly prop: string;
  readonly reason: string;
}

const TRACE_ID = /^[0-9a-f]{32}$/i;
const SPAN_ID = /^[0-9a-f]{16}$/i;
const SAVED: readonly SavedView[] = ["search", "traceql", "shape", "coverage", "service-graph"];

/** The default name of each view. */
export const SINK_LABELS: { readonly [V in TabId]: string } = {
  logs: "Logs",
  traces: "Traces",
  metrics: "Metrics",
  profiles: "Profiles",
  alerts: "Alerts",
};

/** This function gives the name of a view: the prop `label` when it is a text, else the default name. */
export const labelOf = (view: TabId, props: unknown): string => {
  try {
    const label = isRecord(props) ? props["label"] : undefined;
    return typeof label === "string" && label !== "" ? label : SINK_LABELS[view];
  } catch {
    return SINK_LABELS[view];
  }
};

/**
 * This function reads the props of a view into its first state. It never throws. A prop of a wrong type or value, and a
 * prop that the view does not list, is not in the state: `problems` has it, so the host can write a log record. An
 * absolute range needs `from` and `to`, with `from` before `to`.
 */
export const startOf = (view: TabId, props: unknown): { readonly start: SinkStart; readonly problems: readonly SinkPropProblem[] } => {
  try {
    return readStart(view, props);
  } catch {
    return { start: {}, problems: [{ prop: "", reason: "the props cannot be read" }] };
  }
};

const readStart = (view: TabId, props: unknown): { readonly start: SinkStart; readonly problems: readonly SinkPropProblem[] } => {
  const problems: SinkPropProblem[] = [];
  const start: { -readonly [K in keyof SinkStart]: SinkStart[K] } = {};
  if (props === undefined || props === null) return { start, problems };
  if (!isRecord(props)) return { start, problems: [{ prop: "", reason: "the props are not an object" }] };
  const known: readonly string[] = SINK_PROP_NAMES[view];
  for (const name of Object.keys(props)) if (!known.includes(name)) problems.push({ prop: name, reason: `the ${view} view has no prop ${name}` });
  const text = (name: "service" | "logql" | "promql" | "traceql"): void => {
    const value = props[name];
    if (value === undefined) return;
    if (typeof value === "string" && value !== "") start[name] = value;
    else problems.push({ prop: name, reason: "expected a text with at least one character" });
  };
  const id = (name: "trace" | "span", pattern: RegExp, digits: number): void => {
    const value = props[name];
    if (value === undefined) return;
    if (typeof value === "string" && pattern.test(value)) start[name] = value.toLowerCase();
    else problems.push({ prop: name, reason: `expected ${digits} hexadecimal digits` });
  };
  if (view === "logs") text("logql");
  if (view === "metrics") text("promql");
  if (view === "traces") {
    text("traceql");
    id("trace", TRACE_ID, 32);
    id("span", SPAN_ID, 16);
    const saved = props["saved"];
    if (saved !== undefined) {
      if (SAVED.includes(saved as SavedView)) start.saved = saved as SavedView;
      else problems.push({ prop: "saved", reason: `expected one of ${SAVED.join(", ")}` });
    }
  }
  if (view === "profiles" && props["profile"] !== undefined) {
    const kind = PROFILE_KIND_IDS.find((one) => one === props["profile"]);
    if (kind !== undefined) start.profile = kind;
    else problems.push({ prop: "profile", reason: `expected one of ${PROFILE_KIND_IDS.join(", ")}` });
  }
  if (view !== "alerts") text("service");
  const range = props["range"];
  if (range !== undefined) {
    if (RANGE_PRESETS.some((preset) => preset.id === range)) start.range = range as string;
    else problems.push({ prop: "range", reason: `expected one of ${RANGE_PRESETS.map((preset) => preset.id).join(", ")}` });
  }
  const from = props["from"];
  const to = props["to"];
  if (from !== undefined || to !== undefined) {
    if (typeof from === "number" && typeof to === "number" && Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && to > from) {
      start.from = from;
      start.to = to;
    } else problems.push({ prop: "from", reason: "expected `from` and `to` as whole milliseconds, with `from` before `to`" });
  }
  return { start, problems };
};

/** The views, in the order of the tab bar. */
export const SINK_VIEWS: readonly TabId[] = TAB_IDS;
