// The reader of the screenshot gate: from the DOM of the frame page, the facts of the demo and the problems. It has no
// browser and no file, so a test can give it a DOM.
import { textLayoutProblems, type TextLayout } from "@mark1russell7/site-pages";
import type { ViewLink } from "../src/link.ts";
import { SPLIT_MIN_WIDTH } from "../src/panes.ts";
import { PANEL_TYPE_IDS, TIME_PANEL_IDS } from "../src/panel-types.ts";

/**
 * The views that the gate shows. They are the logs, the trace search and one trace with the details of one span. They
 * are also the series of a LogQL metric query, the problem of a refused LogQL query and the open list of the recent
 * queries. The metrics view shows the series of a PromQL query, and the problem of a refused PromQL query. The saved
 * view "TraceQL" shows the traces of a TraceQL query, and the problem of a refused TraceQL query. The view "link" opens
 * a shareable link. The view "split" opens the link of a split view: two panes on a wide screen, and one pane on a
 * phone. The view "service-graph" shows the service graph of the saved view "Service graph". The view "dashboard" opens
 * the sample dashboard, with one panel of each panel type.
 */
export type GateView =
  | "logs"
  | "traces"
  | "trace"
  | "logql"
  | "logql-problem"
  | "recent"
  | "metrics"
  | "promql-problem"
  | "traceql"
  | "traceql-problem"
  | "profiles"
  | "link"
  | "split"
  | "service-graph"
  | "dashboard";

/**
 * The shareable link that the view "link" opens: the logs of one service in the last 6 hours, and a TraceQL query of
 * the traces tab. It names no saved view.
 */
export const GATE_LINK = { tab: "logs", service: "checkout", range: "6h", traceql: "{ status = error }" } as const;

/** The split view that the view "split" opens: the logs in the left pane, and one metric in the right pane */
export const GATE_SPLIT: ViewLink = { tab: "logs", split: { tab: "metrics", promql: "max by (service) (nodejs_eventloop_delay_max)" } };

/**
 * The keys that the URL of the view "link" holds after the page opens it. The page keeps the keys of the link, and it
 * adds the saved view "TraceQL" of its TraceQL query. Only a page that writes its view into the URL adds that key.
 */
const LINK_URL: Readonly<Record<string, string>> = { ...GATE_LINK, saved: "traceql" };

/** A part that a view must show, and the problem when it does not */
interface GatePart {
  readonly re: RegExp;
  readonly missing: string;
}

/**
 * The parts of the full record that the open span of the trace view shows: the marks of its events, its resource and
 * its links. The trace also shows the spans of other traces that link to it.
 */
const TRACE_PARTS: readonly GatePart[] = [
  { re: /data-event-mark=/g, missing: "the waterfall shows no event mark" },
  { re: /data-testid="context"/g, missing: "the span details show no context keys" },
  { re: /data-testid="resource"/g, missing: "the span details show no resource" },
  { re: /data-testid="span-links"/g, missing: "the span details show no links" },
  { re: /data-testid="linked-by"/g, missing: "the trace shows no spans that link to it" },
];

/** The parts of the page that open the view of the link: the tab, the service and the time range of the link */
const LINK_PARTS: readonly GatePart[] = [
  { re: /data-tab="logs"/g, missing: "the page did not open the tab of the link" },
  { re: /data-service="checkout"/g, missing: "the page did not open the service of the link" },
  { re: /data-range="6h"/g, missing: "the page did not open the time range of the link" },
];

/** The parts of the metrics view that each of its states shows: the view and its metric picker */
const METRIC_PARTS: readonly GatePart[] = [
  { re: /data-view="metrics"/g, missing: "the metrics view did not render" },
  { re: /data-testid="metric-picker"/g, missing: "the metrics view shows no metric picker" },
];

/**
 * The parts of the series of a picked metric: the unit of the metric, and the smallest, largest and last values of each
 * series in the legend
 */
const METRIC_SERIES_PARTS: readonly GatePart[] = [
  ...METRIC_PARTS,
  { re: /data-testid="series-unit"/g, missing: "the series of a picked metric show no unit" },
  { re: /data-series-stats=/g, missing: "the legend shows no smallest, largest and last values" },
];

/** The parts of the full record of a metric point: the open details of the newest point, and the resource in them */
const POINT_PARTS: readonly GatePart[] = [
  { re: /<li data-point=/g, missing: "the metrics view shows no metric point" },
  { re: /data-testid="point-details"/g, missing: "the details of the newest point are not open" },
  { re: /data-testid="resource"/g, missing: "the point details show no resource" },
];

/** The parts of each result of a TraceQL query: the first matched spans, and the fields of `select` */
const TRACEQL_PARTS: readonly GatePart[] = [
  { re: /data-set-span=/g, missing: "the TraceQL results show no matched span" },
  { re: /data-selected=/g, missing: "the matched spans show no field of select" },
];

/** The parts of the sample dashboard: a drawn panel of each panel type, no failed panel, and the events on the time panels */
const DASHBOARD_PARTS: readonly GatePart[] = [
  ...PANEL_TYPE_IDS.map((type) => ({ re: new RegExp(`data-type="${type}" data-state="done"`, "g"), missing: `the panel of the type ${type} did not draw` })),
  // The mark is in the panel of the type: no other panel starts between the two.
  ...TIME_PANEL_IDS.map((type) => ({ re: new RegExp(`data-type="${type}" data-state="done"(?:(?!data-panel=)[\\s\\S])*?data-mark=`, "g"), missing: `the panel of the type ${type} shows no mark of an event` })),
];

/**
 * The facts that the gate counts in each view. `records` counts the rows of the view, and `charts` counts its chart or
 * its open details. Each text is the problem when a count is 0. `parts` are the other parts that the view must show.
 */
const COUNTS: Readonly<
  Record<GateView, { readonly records: RegExp; readonly charts: RegExp; readonly noRecords: string; readonly noCharts: string; readonly parts?: readonly GatePart[] }>
> = {
  logs: { records: /<li data-severity=/g, charts: /class="u-over"/g, noRecords: "the logs view shows no record", noCharts: "the log volume chart did not render" },
  traces: { records: /<li [^>]*data-trace=/g, charts: /data-view="traces"/g, noRecords: "the trace search shows no trace", noCharts: "the traces view did not render" },
  trace: { records: /role="treeitem"/g, charts: /data-testid="span-details"/g, noRecords: "the waterfall shows no span", noCharts: "the span details are not open", parts: TRACE_PARTS },
  logql: { records: /<li [^>]*data-series=/g, charts: /class="u-over"/g, noRecords: "the LogQL view shows no series", noCharts: "the LogQL series chart did not render" },
  "logql-problem": { records: /<mark[ >]/g, charts: /data-testid="logql-problem"/g, noRecords: "the LogQL problem has no mark at its position", noCharts: "the LogQL view shows no problem" },
  metrics: { records: /<li [^>]*data-series=/g, charts: /class="u-over"/g, noRecords: "the metrics view shows no series", noCharts: "the metrics chart did not render", parts: [...METRIC_SERIES_PARTS, ...POINT_PARTS] },
  recent: { records: /<li [^>]*data-recent-query=/g, charts: /class="u-over"/g, noRecords: "the query box shows no recent query", noCharts: "the LogQL series chart did not render" },
  "promql-problem": {
    records: /<mark[ >]/g,
    charts: /data-testid="promql-problem"/g,
    noRecords: "the PromQL problem has no mark at its position",
    noCharts: "the metrics view shows no problem",
    parts: METRIC_PARTS,
  },
  traceql: { records: /<li [^>]*data-trace=/g, charts: /data-testid="span-set"/g, noRecords: "the TraceQL view shows no trace", noCharts: "the TraceQL view shows no span set", parts: TRACEQL_PARTS },
  "traceql-problem": { records: /<mark[ >]/g, charts: /data-testid="traceql-problem"/g, noRecords: "the TraceQL problem has no mark at its position", noCharts: "the TraceQL view shows no problem" },
  profiles: { records: /role="treeitem"/g, charts: /aria-label="Flame graph"/g, noRecords: "the flame graph shows no function", noCharts: "the flame graph did not render" },
  "service-graph": {
    records: /<tr [^>]*data-row=/g,
    charts: /<g [^>]*data-edge=/g,
    noRecords: "the service graph shows no edge in its table",
    noCharts: "the service graph draws no edge",
    parts: [{ re: /<g [^>]*data-node=/g, missing: "the service graph draws no service" }],
  },
  link: { records: /<li data-severity=/g, charts: /class="u-over"/g, noRecords: "the logs of the link show no record", noCharts: "the log volume of the link did not render", parts: LINK_PARTS },
  dashboard: { records: /data-state="done"/g, charts: /data-section=/g, noRecords: "the dashboard shows no drawn panel", noCharts: "the dashboard shows no section", parts: DASHBOARD_PARTS },
  split: { records: /<li data-severity=/g, charts: /class="u-over"/g, noRecords: "the left pane shows no record", noCharts: "the log volume of the left pane did not render" },
};

/** The facts of one screenshot of the demo, and the GATE lines of its catcher */
export interface GateRead {
  /** The rows of the view: log records, traces, spans or series */
  readonly records: number;
  /** The charts of the logs view or of the metrics view, or the open span details of one trace */
  readonly charts: number;
  readonly tabs: number;
  readonly viewport: number;
  readonly page: number;
  readonly lines: readonly string[];
  readonly problems: readonly string[];
}

/** The one refusal that the gate accepts: zod tests eval once, catches the refusal and does not use eval. */
const ACCEPTED = /^GATE csp script-src eval$/;

/** This function reads the result of the text probe from its field of the report. A field with no result gives `undefined`. */
function layoutOf(field: string): TextLayout | undefined {
  if (field === "") return undefined;
  return JSON.parse(decodeURIComponent(field)) as TextLayout;
}

/**
 * This function reads the DOM of the frame page (`--dump-dom`). It reads the copy of the demo DOM in its template, and
 * the report element of the catcher in that copy. `name` starts each problem, `width` is the width of the screen, and
 * `view` is the view that the demo shows.
 */
export function readGate(top: string, name: string, width: number, view: GateView = "logs"): GateRead {
  // Only the copy of the demo DOM in the template. The template also holds the search part of the URL of the demo.
  const template = /<template id="demo-dom"(?: data-url="([^"]*)")?>([\s\S]*)<\/template>/.exec(top);
  const dom = template?.[2] ?? "";
  const url = new URLSearchParams((template?.[1] ?? "").replaceAll("&amp;", "&"));
  const count = (re: RegExp): number => (dom.match(re) ?? []).length;
  const expect = COUNTS[view];
  const records = count(expect.records);
  const charts = count(expect.charts);
  const tabs = count(/role="tab"/g);
  // Only the report element: the source of the catcher has the word GATE too.
  const reportTag = /<pre id="gate-report"([^>]*)>([^<]*)<\/pre>/.exec(dom);
  const attr = (key: string): string => new RegExp(`data-${key}="([^"]*)"`).exec(reportTag?.[1] ?? "")?.[1] ?? "";
  // A line can end in "\r" on Windows: trim each line before the compare.
  const lines = [...new Set((reportTag?.[2] ?? "").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("GATE ")))];
  const viewport = Number(attr("viewport"));
  const client = Number(attr("client"));
  const page = Number(attr("page"));
  const problems: string[] = [];
  if (reportTag === null) problems.push(`${name}: the demo has no report of the catcher`);
  if (viewport !== width) problems.push(`${name}: the screen is ${viewport} px wide, not ${width} px`);
  if (page > client) problems.push(`${name}: the page is ${page} px wide, wider than its screen of ${client} px (${attr("over").replaceAll("&gt;", ">")})`);
  const layout = layoutOf(attr("layout"));
  if (layout === undefined) problems.push(`${name}: the report has no read of the text probe`);
  else for (const problem of textLayoutProblems(layout)) problems.push(`${name}: ${problem}`);
  if (attr("wide") !== "") problems.push(`${name}: a form control is wider than its box: ${attr("wide")}`);
  if (records === 0) problems.push(`${name}: ${expect.noRecords}`);
  if (charts === 0) problems.push(`${name}: ${expect.noCharts}`);
  // The dashboard has no tabs of the views.
  if (tabs < 4 && view !== "dashboard") problems.push(`${name}: the tabs did not render`);
  if (view === "dashboard" && count(/data-state="failed"/g) > 0) problems.push(`${name}: a panel of the dashboard failed`);
  for (const part of expect.parts ?? []) if (count(part.re) === 0) problems.push(`${name}: ${part.missing}`);
  if (view === "split") {
    const right = count(/data-pane="right"/g);
    if (width < SPLIT_MIN_WIDTH && right > 0) problems.push(`${name}: a screen of ${width} px shows two panes`);
    if (width >= SPLIT_MIN_WIDTH && (right === 0 || count(/<li [^>]*data-series=/g) === 0)) problems.push(`${name}: the right pane shows no metric series`);
  }
  if (view === "link") for (const [key, value] of Object.entries(LINK_URL)) if (url.get(key) !== value) problems.push(`${name}: the URL of the page does not hold ${key}=${value}`);
  for (const line of lines) if (!ACCEPTED.test(line)) problems.push(`${name}: ${line}`);
  return { records, charts, tabs, viewport, page, lines, problems };
}
