/**
 * The sample dashboard of the demo, the screenshots and the tests. It has one panel of each panel type, and each query
 * runs on the sample data of `sampleQuery`. It has three open rows and one folded row. The time series has a legend
 * table and a tooltip of all series, and the table has transformations and an override.
 */

import type { DashboardSource } from "./list-panels.ts";

/** This function gives the sample dashboards of a page, for the dashboard list panel. */
export const sampleDashboards = (): DashboardSource => ({
  list: async () => [
    { uid: "runtime", title: "Node.js runtime", tags: ["nodejs", "runtime"], folder: "ops", starred: true },
    { uid: "postgres", title: "Postgres", tags: ["db"], folder: "ops-db", starred: false },
    { uid: "checkout", title: "Checkout", tags: ["shop"], starred: false },
  ],
  folders: async () => [
    { uid: "ops", title: "Operations" },
    { uid: "ops-db", title: "Databases", parent: "ops" },
  ],
});

/** This function gives one panel of the sample dashboard. */
const panel = (id: string, type: string, title: string, gridPos: { x: number; y: number; w: number; h: number }, query?: string, options: Record<string, unknown> = {}, lang = "promql"): Record<string, unknown> => ({
  id,
  type,
  title,
  gridPos,
  ...(query === undefined ? {} : { query: { lang, text: query } }),
  options,
});

const UTILIZATION = "max by (service) (nodejs_eventloop_utilization)";
const DELAY = "max by (service) (nodejs_eventloop_delay_max)";
const LOAD_LEVELS = [
  { value: 0, level: "ok" },
  { value: 0.4, level: "warn" },
  { value: 0.6, level: "bad" },
];

/** The sample dashboard, as data. It is the JSON form that `readDashboard` reads. */
export const sampleDashboard = (): Record<string, unknown> => ({
  title: "Node.js runtime",
  variables: { service: "checkout" },
  refreshMs: 0,
  panels: [
    panel("note", "text", "About", { x: 0, y: 0, w: 8, h: 5 }, undefined, {
      mode: "markdown",
      content: "## The runtime of each service\n\nThe panels read the **sample data**: three services and their `nodejs` metrics.\n\n- Fold a row with its title.\n- See the [OpenTelemetry metrics](https://opentelemetry.io/docs/specs/semconv/runtime/nodejs-metrics/).",
    }),
    panel("busy", "stat", "Busiest event loop", { x: 8, y: 0, w: 5, h: 5 }, "max(nodejs_eventloop_utilization)", { unit: "percentunit", reduce: "last", thresholds: LOAD_LEVELS }),
    panel("mean", "gauge", "Mean utilization", { x: 13, y: 0, w: 5, h: 5 }, "avg(nodejs_eventloop_utilization)", { unit: "percentunit", min: 0, max: 1, thresholds: LOAD_LEVELS }),
    panel("each", "bargauge", "Utilization of each service", { x: 18, y: 0, w: 6, h: 5 }, UTILIZATION, { unit: "percentunit", min: 0, max: 1, thresholds: LOAD_LEVELS, mode: "gradient" }),
    { type: "row", id: "loop", title: "Event loop", y: 5, collapsed: false },
    panel("delay", "timeseries", "Largest event loop delay", { x: 0, y: 6, w: 12, h: 8 }, DELAY, {
      unit: "s",
      legend: { showLegend: true, displayMode: "table", placement: "bottom", calcs: ["mean", "max"] },
      tooltip: { mode: "multi", sort: "desc" },
    }),
    panel("active", "barchart", "Active event loop time each second", { x: 12, y: 6, w: 12, h: 8 }, 'sum by (service) (rate(nodejs_eventloop_time{nodejs_eventloop_state="active"}[5m]))', {
      unit: "s",
      stacked: true,
    }),
    panel("states", "state-timeline", "Load of each service", { x: 0, y: 14, w: 12, h: 6 }, UTILIZATION, { unit: "percentunit", thresholds: LOAD_LEVELS }),
    panel("history", "status-history", "Delay of each service", { x: 12, y: 14, w: 12, h: 6 }, DELAY, {
      unit: "s",
      columns: 20,
      thresholds: [
        { value: 0, level: "ok" },
        { value: 0.02, level: "warn" },
        { value: 0.05, level: "bad" },
      ],
    }),
    { type: "row", id: "memory", title: "Memory", y: 20, collapsed: false },
    {
      ...panel("heap", "table", "Heap in use", { x: 0, y: 21, w: 8, h: 8 }, "max by (service, v8js_heap_space_name) (v8js_memory_heap_used)", { reduce: "last", sort: "value" }),
      // The transformations of Grafana: one row for each series with its labels, the largest first, with no name field.
      transformations: [
        { id: "reduce", options: { calcs: ["lastNotNull", "max"], labels: true } },
        { id: "organize", options: { exclude: ["Field"], rename: { v8js_heap_space_name: "space" }, order: [] } },
        { id: "sortBy", options: { field: "Last", desc: true } },
      ],
      fieldConfig: { defaults: { unit: "bytes" }, overrides: [{ matcher: { id: "byName", options: "Max" }, properties: [{ id: "displayName", value: "Largest" }] }] },
    },
    panel("share", "piechart", "Heap of each service", { x: 8, y: 21, w: 8, h: 8 }, "sum by (service) (v8js_memory_heap_used)", { unit: "bytes", donut: true }),
    panel("spaces", "nodeGraph", "Heap spaces of each service", { x: 16, y: 21, w: 8, h: 8 }, "max by (service, v8js_heap_space_name) (v8js_memory_heap_used)", {
      unit: "bytes",
      source: "service",
      target: "v8js_heap_space_name",
    }),
    panel("heat", "heatmap", "Heap of each space", { x: 0, y: 29, w: 12, h: 7 }, "v8js_memory_heap_used", { unit: "bytes", columns: 30 }),
    panel("spread", "histogram", "Spread of the event loop delay", { x: 12, y: 29, w: 12, h: 7 }, DELAY, { unit: "s", bins: 12 }),
    { type: "row", id: "signals", title: "Logs, traces and profiles", y: 36, collapsed: false },
    panel("logs", "logs", "Log records", { x: 0, y: 37, w: 12, h: 8 }, '{service=~".+"}', { limit: 50, time: true }, "logql"),
    panel("traces", "traces", "Slowest traces", { x: 12, y: 37, w: 12, h: 8 }, undefined, { limit: 10 }),
    panel("flame", "flamegraph", "CPU profiles", { x: 0, y: 45, w: 12, h: 8 }),
    panel("xy", "xychart", "Utilization against the first service", { x: 12, y: 45, w: 12, h: 8 }, UTILIZATION, { unit: "percentunit", xUnit: "percentunit" }),
    panel("alerts", "alertlist", "Alerts", { x: 0, y: 53, w: 12, h: 6 }, undefined, { show: "all", order: "severity", limit: 10 }),
    panel("boards", "dashlist", "Dashboards", { x: 12, y: 53, w: 12, h: 6 }, undefined, { limit: 10 }),
    {
      type: "row",
      id: "folded",
      title: "Folded row",
      y: 59,
      collapsed: true,
      panels: [panel("folded-delay", "timeseries", "Delay, in a folded row", { x: 0, y: 60, w: 24, h: 8 }, DELAY, { unit: "s" })],
    },
  ],
});
