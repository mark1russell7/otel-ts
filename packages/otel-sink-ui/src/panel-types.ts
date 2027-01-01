/**
 * The catalog of the panel types of a dashboard. Each record has the id of the panel type of Grafana, its name, the
 * data that it reads, the JSON Schema (draft 2020-12) of its options and the default options. A page can show the
 * records in a picker, and a catalog of components can point at them. The catalog has no React.
 */

import { PROFILE_KIND_IDS } from "./profiles.ts";

/** The JSON Schema of a value, as plain data */
export type JsonSchema = Readonly<Record<string, unknown>>;

/** The ids of the panel types. Each id is the id of the panel type of Grafana. */
export const PANEL_TYPE_IDS = [
  "timeseries",
  "barchart",
  "stat",
  "gauge",
  "bargauge",
  "table",
  "piechart",
  "state-timeline",
  "status-history",
  "heatmap",
  "histogram",
  "xychart",
  "nodeGraph",
  "logs",
  "traces",
  "flamegraph",
  "alertlist",
  "dashlist",
  "text",
] as const;

/** The id of a panel type */
export type PanelTypeId = (typeof PANEL_TYPE_IDS)[number];

/** The panel types with a time axis from the start to the end of the range. Each one shows the events of a dashboard. */
export const TIME_PANEL_IDS = ["timeseries", "barchart", "state-timeline", "status-history", "heatmap"] as const;

/**
 * The data that a panel type reads: series from PromQL or a LogQL metric query, log records from LogQL, traces from
 * the trace search, a flame graph from the profiles, the alert rules of the sink, the dashboards of the page, or no
 * data.
 */
export type PanelData = "series" | "logs" | "traces" | "flame" | "alerts" | "dashboards" | "none";

/** One record of the catalog of the panel types */
export interface PanelType {
  readonly id: PanelTypeId;
  /** The name of the type, as the picker shows it */
  readonly name: string;
  /** The use of the type, in one sentence */
  readonly hint: string;
  readonly data: PanelData;
  /** The JSON Schema of the options of a panel of this type */
  readonly options: JsonSchema;
  /** The options of a new panel of this type */
  readonly defaults: Readonly<Record<string, unknown>>;
}

/** The status levels of a threshold. Each level shows with its word: OK, Warning or Bad. */
export const LEVELS = ["ok", "warn", "bad"] as const;

/** A status level */
export type Level = (typeof LEVELS)[number];

/** The ways to make one value of a series */
export const REDUCERS = ["last", "mean", "max", "min", "sum"] as const;

/** A way to make one value of a series */
export type Reducer = (typeof REDUCERS)[number];

const UNIT: JsonSchema = {
  type: "string",
  description: "The unit of the values, as an id of the units of Grafana, for example s, ms, bytes, percentunit or reqps",
};
const REDUCE: JsonSchema = { enum: REDUCERS, description: "The value of each series that the panel shows" };
const THRESHOLDS: JsonSchema = {
  type: "array",
  description: "From each value up, a value has the level of the step",
  items: { type: "object", required: ["value", "level"], additionalProperties: false, properties: { value: { type: "number" }, level: { enum: LEVELS } } },
};
const MAPPINGS: JsonSchema = {
  type: "array",
  description: "A value that is equal to `value` shows as `text`, with its level",
  items: {
    type: "object",
    required: ["value", "text"],
    additionalProperties: false,
    properties: { value: { type: "number" }, text: { type: "string" }, level: { enum: LEVELS } },
  },
};
const MIN: JsonSchema = { type: "number", description: "The smallest value of the scale" };
const MAX: JsonSchema = { type: "number", description: "The largest value of the scale" };
const LIMIT: JsonSchema = { type: "integer", minimum: 1, maximum: 1000, description: "The most rows of the panel" };

/** The states that an alert list keeps: the firing ones, the firing and pending ones, or each state */
export const ALERT_SHOWS = ["firing", "active", "all"] as const;

/** The orders of an alert list: the worst state first, by the title of the rule, or the newest state first */
export const ALERT_ORDERS = ["severity", "name", "newest"] as const;

/** This function gives the JSON Schema of an object of options with no other keys. */
const optionsSchema = (properties: Readonly<Record<string, JsonSchema>>): JsonSchema => ({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  additionalProperties: false,
  properties,
});

/** The records of the catalog, in the order of the picker */
export const PANEL_TYPES: readonly PanelType[] = [
  {
    id: "timeseries",
    name: "Time series",
    hint: "Lines of values over time",
    data: "series",
    options: optionsSchema({ unit: UNIT, fill: { type: "integer", minimum: 0, maximum: 100, description: "The opacity of the fill under a line, in percent" } }),
    defaults: { fill: 8 },
  },
  {
    id: "barchart",
    name: "Bar chart",
    hint: "Bars of values over time",
    data: "series",
    options: optionsSchema({ unit: UNIT, stacked: { type: "boolean", description: "True puts the bars of one time on top of each other" } }),
    defaults: { stacked: false },
  },
  {
    id: "stat",
    name: "Stat",
    hint: "One large value with its trend",
    data: "series",
    options: optionsSchema({ unit: UNIT, reduce: REDUCE, thresholds: THRESHOLDS, mappings: MAPPINGS, graph: { type: "boolean", description: "True draws the trend under the value" } }),
    defaults: { reduce: "last", graph: true },
  },
  {
    id: "gauge",
    name: "Gauge",
    hint: "One value on a dial from a minimum to a maximum",
    data: "series",
    options: optionsSchema({ unit: UNIT, reduce: REDUCE, thresholds: THRESHOLDS, min: MIN, max: MAX }),
    defaults: { reduce: "last", min: 0, max: 1 },
  },
  {
    id: "bargauge",
    name: "Bar gauge",
    hint: "One bar for each series, from a minimum to a maximum",
    data: "series",
    options: optionsSchema({
      unit: UNIT,
      reduce: REDUCE,
      thresholds: THRESHOLDS,
      min: MIN,
      max: MAX,
      orientation: { enum: ["horizontal", "vertical"], description: "The direction of the bars" },
      mode: { enum: ["basic", "gradient", "lcd"], description: "The style of the bars" },
    }),
    defaults: { reduce: "last", orientation: "horizontal", mode: "gradient" },
  },
  {
    id: "table",
    name: "Table",
    hint: "One row for each series, with its labels and its value",
    data: "series",
    options: optionsSchema({ unit: UNIT, reduce: REDUCE, sort: { enum: ["value", "name"], description: "The order of the rows" } }),
    defaults: { reduce: "last", sort: "value" },
  },
  {
    id: "piechart",
    name: "Pie chart",
    hint: "The share of each series in the sum",
    data: "series",
    options: optionsSchema({ unit: UNIT, reduce: REDUCE, donut: { type: "boolean", description: "True draws a ring, not a full disc" } }),
    defaults: { reduce: "last", donut: false },
  },
  {
    id: "state-timeline",
    name: "State timeline",
    hint: "The state of each series over time, as bands",
    data: "series",
    options: optionsSchema({ unit: UNIT, thresholds: THRESHOLDS, mappings: MAPPINGS }),
    defaults: { thresholds: [{ value: 0, level: "ok" }] },
  },
  {
    id: "status-history",
    name: "Status history",
    hint: "The state of each series over time, as cells",
    data: "series",
    options: optionsSchema({ unit: UNIT, thresholds: THRESHOLDS, mappings: MAPPINGS, columns: { type: "integer", minimum: 2, maximum: 120, description: "The most cells of a row" } }),
    defaults: { thresholds: [{ value: 0, level: "ok" }], columns: 24 },
  },
  {
    id: "heatmap",
    name: "Heatmap",
    hint: "One row of cells for each series, darker for a larger value",
    data: "series",
    options: optionsSchema({ unit: UNIT, columns: { type: "integer", minimum: 2, maximum: 240, description: "The most cells of a row" } }),
    defaults: { columns: 40 },
  },
  {
    id: "histogram",
    name: "Histogram",
    hint: "The count of the values in bins of the same width",
    data: "series",
    options: optionsSchema({ unit: UNIT, bins: { type: "integer", minimum: 2, maximum: 100, description: "The count of the bins" } }),
    defaults: { bins: 12 },
  },
  {
    id: "xychart",
    name: "XY chart",
    hint: "The values of one series against the values of the first series, at the same times",
    data: "series",
    options: optionsSchema({ unit: UNIT, xUnit: { ...UNIT, description: "The unit of the values of the first series, on the horizontal axis" } }),
    defaults: {},
  },
  {
    id: "nodeGraph",
    name: "Node graph",
    hint: "The calls between services, from series with a source label and a target label",
    data: "series",
    options: optionsSchema({
      unit: UNIT,
      reduce: REDUCE,
      source: { type: "string", description: "The label of the caller" },
      target: { type: "string", description: "The label of the called service" },
    }),
    defaults: { reduce: "last", source: "client", target: "server" },
  },
  {
    id: "logs",
    name: "Logs",
    hint: "The log records of a LogQL query, the newest first",
    data: "logs",
    options: optionsSchema({ limit: LIMIT, wrap: { type: "boolean", description: "True wraps a long body" }, time: { type: "boolean", description: "True shows the time of each record" } }),
    defaults: { limit: 100, wrap: false, time: true },
  },
  {
    id: "traces",
    name: "Traces",
    hint: "The traces of a search, with the duration of each one",
    data: "traces",
    options: optionsSchema({
      limit: LIMIT,
      name: { type: "string", description: "The name of the root span, or a prefix with a last *" },
      minMs: { type: "number", minimum: 0, description: "The least duration of a trace, in milliseconds" },
      failed: { type: "boolean", description: "True keeps only the traces with an error" },
    }),
    defaults: { limit: 20 },
  },
  {
    id: "flamegraph",
    name: "Flame graph",
    hint: "The profiles of the time range, as a flame graph: the CPU, the allocations or the heap in use",
    data: "flame",
    options: optionsSchema({ profile: { enum: PROFILE_KIND_IDS, description: "The kind of profile: cpu for the time on the processor, alloc for the allocated bytes, or inuse for the bytes alive at the end of a profile" } }),
    defaults: { profile: "cpu" },
  },
  {
    id: "alertlist",
    name: "Alert list",
    hint: "The alerts of the sink with their states, the worst first",
    data: "alerts",
    options: optionsSchema({
      limit: LIMIT,
      show: { enum: ALERT_SHOWS, description: "The states that the list keeps: firing, active (firing and pending) or all" },
      order: { enum: ALERT_ORDERS, description: "The order of the alerts" },
      name: { type: "string", description: "A part of the title of the rule" },
    }),
    defaults: { limit: 20, show: "active", order: "severity" },
  },
  {
    id: "dashlist",
    name: "Dashboard list",
    hint: "The dashboards of the page, the starred ones first",
    data: "dashboards",
    options: optionsSchema({
      limit: LIMIT,
      search: { type: "string", description: "The words of the title of a dashboard" },
      starred: { type: "boolean", description: "True keeps only the starred dashboards" },
      tags: { type: "array", items: { type: "string" }, description: "The tags that a dashboard must have" },
      folder: { type: "string", description: "The uid of a folder. The list keeps only the dashboards of the folder" },
    }),
    defaults: { limit: 20 },
  },
  {
    id: "text",
    name: "Text",
    hint: "A note in a small part of Markdown, with no query",
    data: "none",
    options: optionsSchema({
      content: { type: "string", maxLength: 20_000, description: "The text: headings, paragraphs, lists, code, strong, em and links" },
      mode: { enum: ["markdown", "plain"], description: "How the panel reads the text" },
    }),
    defaults: { content: "", mode: "markdown" },
  },
];

/** This function tells if a value is the id of a panel type. */
export const isPanelType = (value: unknown): value is PanelTypeId => (PANEL_TYPE_IDS as readonly unknown[]).includes(value);

/** This function gives the record of a panel type. */
export const panelType = (id: PanelTypeId): PanelType => {
  const found = PANEL_TYPES.find((type) => type.id === id);
  if (found === undefined) throw new Error(`The catalog has no panel type "${id}".`);
  return found;
};

/** This function gives the names of the options of a panel type, from the properties of its JSON Schema. */
export const optionNames = (id: PanelTypeId): readonly string[] => Object.keys((panelType(id).options["properties"] ?? {}) as Readonly<Record<string, unknown>>);
