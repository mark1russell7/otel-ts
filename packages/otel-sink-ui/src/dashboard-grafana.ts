/**
 * The import and the export of the JSON model of a Grafana dashboard, with no React and no I/O.
 *
 * - A dashboard and a Grafana dashboard have the same grid of 24 columns, panel type ids and rows. Thus a panel keeps
 *   its place, its type and its row.
 * - The query of a panel is the first query (`targets`) of a Prometheus or a Loki data source. The unit, the
 *   minimum, the maximum, the thresholds and the value names go to `fieldConfig.defaults`, as in Grafana.
 * - A field config with overrides or with the field options of the panel editor, the transformations, the legend and
 *   the tooltip import and export in the form of Grafana, as the panel editor keeps them.
 * - The variables are the `templating` list. The auto refresh is `refresh`, and the time range is `time`.
 * - A panel of a library panel imports its model from `__elements`, as in the export of Grafana for an other instance.
 * - The import gives a report: the words of each part that it does not keep.
 */
import { fieldOf, isRecord, numberOf, readArray, recordOf, textOf } from "@mark1russell7/optional/read";
import { isRow, readDashboard, type Dashboard, type DashboardItem, type DashboardPanel, type DashboardRow, type PanelQuery } from "./dashboard.ts";
import { intervalText, type LibraryPanel } from "./dashboard-manage.ts";
import { intervalMs } from "./variables.ts";
import { RANGE_PRESETS } from "./model.ts";
import { PROFILE_KINDS, profileKindOf, type ProfileKindId } from "./profiles.ts";
import { isPanelType, panelType, type Level, type PanelTypeId } from "./panel-types.ts";

/** The schema version of the JSON model that the export writes */
export const GRAFANA_SCHEMA_VERSION = 39;

/** The panel types of Grafana that import as another panel type */
export const GRAFANA_TYPE_ALIASES: Readonly<Record<string, PanelTypeId>> = {
  graph: "timeseries",
  singlestat: "stat",
  "grafana-singlestat-panel": "stat",
  "table-old": "table",
  "grafana-piechart-panel": "piechart",
  "heatmap-new": "heatmap",
  "grafana-polystat-panel": "stat",
  "flame-graph": "flamegraph",
  "node-graph": "nodeGraph",
  trend: "xychart",
};

/** The data sources of the export: a variable of the input of the import of Grafana for each kind */
const SOURCES = {
  prometheus: { type: "prometheus", uid: "${DS_PROMETHEUS}", label: "Prometheus" },
  loki: { type: "loki", uid: "${DS_LOKI}", label: "Loki" },
  tempo: { type: "tempo", uid: "${DS_TEMPO}", label: "Tempo" },
  pyroscope: { type: "grafana-pyroscope-datasource", uid: "${DS_PYROSCOPE}", label: "Pyroscope" },
} as const;

type SourceKind = keyof typeof SOURCES;

/** The color of each level in the thresholds of the export */
const LEVEL_COLOR: Readonly<Record<Level, string>> = { ok: "green", warn: "orange", bad: "red" };

/** The calculation of Grafana of each reduce, and back */
const CALC_OF_REDUCE: Readonly<Record<string, string>> = { last: "lastNotNull", mean: "mean", max: "max", min: "min", sum: "sum" };
const REDUCE_OF_CALC: Readonly<Record<string, string>> = { lastNotNull: "last", last: "last", mean: "mean", max: "max", min: "min", sum: "sum" };

/** The options that go to `fieldConfig.defaults`, not to `options` */
const FIELD_OPTIONS = ["unit", "min", "max", "thresholds", "mappings"] as const;

/** The field options of the panel editor that the options of the first dashboards do not have */
const EDITOR_FIELD_OPTIONS = ["decimals", "displayName", "noValue"] as const;

/** The options of each type that have another name or place in Grafana. The export and the import change them both ways. */
interface OptionMap {
  readonly name: string;
  /** This function gives the Grafana field and value of the option. */
  readonly out: (value: unknown) => readonly [string, unknown];
  /** This function reads the option back from the Grafana options, or gives undefined. */
  readonly back: (options: Readonly<Record<string, unknown>>) => unknown;
}

const renamed = (name: string, grafana: string): OptionMap => ({ name, out: (value) => [grafana, value], back: (options) => options[grafana] });
const flag = (name: string, grafana: string, on: string, off: string): OptionMap => ({
  name,
  out: (value) => [grafana, value === true ? on : off],
  back: (options) => (options[grafana] === on ? true : options[grafana] === off ? false : undefined),
});

/** The option `show` of an alert list as the state filter of Grafana. Grafana keeps an error and a missing value with the firing states. */
const ALERT_STATE_FILTER: OptionMap = {
  name: "show",
  out: (value) => ["stateFilter", { firing: true, error: true, noData: true, pending: value !== "firing", normal: value === "all" }],
  back: (options) => {
    const filter = options["stateFilter"];
    return isRecord(filter) ? (filter["normal"] === true || filter["inactive"] === true ? "all" : filter["pending"] === true ? "active" : "firing") : undefined;
  },
};

/** The orders of the alert list of Grafana: 1 and 2 by the title, 3 by the importance, 4 and 5 by the time */
const ALERT_SORT: Readonly<Record<string, number>> = { name: 1, severity: 3, newest: 5 };
const ALERT_SORT_ORDER: OptionMap = {
  name: "order",
  out: (value) => ["sortOrder", ALERT_SORT[String(value)] ?? 3],
  back: (options) => Object.keys(ALERT_SORT).find((order) => ALERT_SORT[order] === options["sortOrder"]),
};

/**
 * The option `starred` of a dashboard list. Grafana shows the starred dashboards and the dashboards of the search as two
 * lists, each with its own switch. Thus only the list of the starred ones, with no list of the search, is `starred`.
 */
const STARRED_ONLY: OptionMap = {
  name: "starred",
  out: (value) => ["showStarred", value === true],
  back: (options) => (options["showStarred"] === true && options["showSearch"] !== true ? true : undefined),
};

/** The renamed options of each panel type */
const OPTION_MAPS: Partial<Readonly<Record<PanelTypeId, readonly OptionMap[]>>> = {
  barchart: [flag("stacked", "stacking", "normal", "none")],
  stat: [flag("graph", "graphMode", "area", "none")],
  bargauge: [renamed("mode", "displayMode")],
  piechart: [flag("donut", "pieType", "donut", "pie")],
  histogram: [renamed("bins", "bucketCount")],
  logs: [renamed("wrap", "wrapLogMessage"), renamed("time", "showTime")],
  alertlist: [renamed("limit", "maxItems"), renamed("name", "alertName"), ALERT_STATE_FILTER, ALERT_SORT_ORDER],
  dashlist: [renamed("limit", "maxItems"), renamed("search", "query"), STARRED_ONLY, renamed("folder", "folderUID")],
};

/** The result of an import */
export interface GrafanaImport {
  /** The dashboard */
  readonly dashboard: Dashboard;
  /** The uid of the Grafana dashboard, when it has one */
  readonly uid?: string | undefined;
  readonly tags: readonly string[];
  /** The time range of the Grafana dashboard: a preset id of the range picker, when `time.from` is one of them */
  readonly range?: string | undefined;
  /** The library panels of `__elements` */
  readonly library: readonly LibraryPanel[];
  /** The words of each part that the import did not keep */
  readonly report: readonly string[];
}

/** The extra parts of an export */
export interface GrafanaExportOptions {
  readonly uid?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  /** The id of a preset of the range picker, for example `6h`. The default is `1h`. */
  readonly range?: string | undefined;
  /** The version of the dashboard */
  readonly version?: number | undefined;
  /** The library panels of the linked panels. The export puts each one in `__elements`. */
  readonly library?: readonly LibraryPanel[] | undefined;
}

/** This function gives the kind of a Grafana data source, from its type or its uid, or undefined. */
const sourceKind = (source: unknown): SourceKind | undefined => {
  const words = isRecord(source) ? `${textOf(source, "type") ?? ""} ${textOf(source, "uid") ?? ""}` : typeof source === "string" ? source : "";
  if (/loki/i.test(words)) return "loki";
  if (/tempo|jaeger|zipkin/i.test(words)) return "tempo";
  if (/pyroscope|phlare|parca/i.test(words)) return "pyroscope";
  if (/prom|mimir|cortex|thanos|victoria/i.test(words)) return "prometheus";
  return undefined;
};

/** This function gives the level of a Grafana color: red is bad, green and blue are OK, each other color is a warning. */
const levelOfColor = (color: string | undefined): Level => {
  const text = (color ?? "").toLowerCase();
  if (/red|#(?:f2495c|e02f44|c4162a|d44a3a)/.test(text)) return "bad";
  if (/green|blue|#(?:73bf69|56a64b|37872d|299c46|5794f2)/.test(text) || text === "") return "ok";
  return "warn";
};

/**
 * This function gives a Grafana query in the form of a panel query. `${name:format}` and `[[name]]` become `${name}`.
 * The interval variables of Grafana (`$__rate_interval`, `$__interval`, `$__range`) become `5m`, because the sink has no
 * such variables. It gives the words of each change for the report.
 */
export const queryOfGrafana = (query: string): { readonly text: string; readonly changed: readonly string[] } => {
  const changed: string[] = [];
  const text = query
    .replace(/\$\{?__(?:rate_interval|interval|range|auto)(?:_ms|_s)?\}?/g, (whole) => {
      changed.push(`${whole} is 5m`);
      return "5m";
    })
    .replace(/\$\{(\w+):[^}]*\}/g, (whole, name: string) => {
      changed.push(`${whole} is \${${name}}`);
      return `\${${name}}`;
    })
    .replace(/\[\[(\w+)(?::[^\]]*)?\]\]/g, (whole, name: string) => {
      changed.push(`${whole} is \${${name}}`);
      return `\${${name}}`;
    });
  return { text, changed: [...new Set(changed)] };
};

/** This function gives the name of a panel for the report */
const nameOf = (panel: unknown, index: number): string => {
  const title = textOf(panel, "title") ?? "";
  return title === "" ? `Panel ${index + 1}` : `The panel "${title.slice(0, 80)}"`;
};

/**
 * This function reads the thresholds of `fieldConfig.defaults`. The base step (with no value) is the level under the
 * first step. A base step that is not OK imports as a step at the smallest value.
 */
const thresholdsOfGrafana = (defaults: unknown): { value: number; level: Level }[] | undefined => {
  const steps = readArray(fieldOf(fieldOf(defaults, "thresholds"), "steps"), (step) => step);
  if (steps === undefined || steps.length === 0) return undefined;
  const out: { value: number; level: Level }[] = [];
  for (const step of steps) {
    const level = levelOfColor(textOf(step, "color"));
    const value = numberOf(step, "value");
    if (value === undefined || !Number.isFinite(value)) {
      if (level !== "ok") out.push({ value: -Number.MAX_VALUE, level });
    } else out.push({ value, level });
  }
  return out;
};

/** This function reads the value names of `fieldConfig.defaults.mappings`. It keeps the value mappings of numbers, and it gives the words of each mapping that it skips. */
const mappingsOfGrafana = (defaults: unknown, name: string, report: string[]): { value: number; text: string; level?: Level }[] | undefined => {
  const list = readArray(fieldOf(defaults, "mappings"), (one) => one);
  if (list === undefined || list.length === 0) return undefined;
  const out: { value: number; text: string; level?: Level }[] = [];
  for (const mapping of list) {
    if (textOf(mapping, "type") !== "value") {
      report.push(`${name} has a value mapping of the type "${textOf(mapping, "type") ?? "unknown"}". Only the mappings of one value import.`);
      continue;
    }
    // A key of digits comes first in a JSON object, so the order of the names is the order of their `index`.
    const entries = Object.entries(recordOf(mapping, "options") ?? {}).sort((a, b) => (numberOf(a[1], "index") ?? 0) - (numberOf(b[1], "index") ?? 0));
    for (const [key, result] of entries) {
      const value = Number(key);
      if (key.trim() === "" || !Number.isFinite(value)) {
        report.push(`${name} has a value mapping of the text "${key.slice(0, 40)}". Only the mappings of a number import.`);
        continue;
      }
      const color = textOf(result, "color");
      const words = fieldOf(result, "text");
      out.push({ value, text: typeof words === "string" ? words : key, ...(color === undefined ? {} : { level: levelOfColor(color) }) });
    }
  }
  return out;
};

/** The parts of a TraceQL query that the options of a traces panel keep */
const traceOptionsOfQuery = (query: string): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  const name = /(?:^|[{\s&])name\s*=~?\s*"([^"]*)"/.exec(query);
  if (name?.[1] !== undefined) out["name"] = name[1].replace(/\.\*$/, "*");
  const duration = /duration\s*>=?\s*(\d+(?:\.\d+)?)(ms|s|m)/.exec(query);
  if (duration?.[1] !== undefined) out["minMs"] = Number(duration[1]) * (duration[2] === "s" ? 1000 : duration[2] === "m" ? 60_000 : 1);
  if (/status\s*=\s*error/.test(query)) out["failed"] = true;
  return out;
};

/** This function gives the TraceQL query of the options of a traces panel */
const traceQueryOf = (options: Readonly<Record<string, unknown>>): string => {
  const name = typeof options["name"] === "string" && options["name"] !== "" ? options["name"] : undefined;
  const parts = [
    'resource.service.name="${service}"',
    name === undefined ? undefined : name.endsWith("*") ? `name=~"${name.slice(0, -1).replace(/"/g, "")}.*"` : `name="${name.replace(/"/g, "")}"`,
    typeof options["minMs"] === "number" ? `duration>=${options["minMs"]}ms` : undefined,
    options["failed"] === true ? "status=error" : undefined,
  ].filter((part) => part !== undefined);
  return `{${parts.join(" && ")}}`;
};

/** The profile type of Pyroscope for each kind of profile: the names of the pprof profiles of Go, with the type and the unit of the values */
const PROFILE_TYPE_IDS: Readonly<Record<ProfileKindId, string>> = {
  cpu: "process_cpu:cpu:nanoseconds:cpu:nanoseconds",
  alloc: "memory:alloc_space:bytes:space:bytes",
  inuse: "memory:inuse_space:bytes:space:bytes",
};

/** This function gives the kind of profile of a profile type of Pyroscope, from the type and the unit of its values. */
const profileKindOfTypeId = (typeId: string): ProfileKindId | undefined => {
  const [, type, unit] = typeId.split(":");
  return PROFILE_KINDS.find((kind) => kind.type === type && kind.unit === unit)?.id;
};

/** The read of one Grafana panel: the panel, or the words of the reason that it does not import */
type PanelRead = { readonly panel: DashboardPanel; readonly notes: readonly string[] } | { readonly skip: string };

/** This function reads one Grafana panel. `elements` has the models of the library panels. */
const panelOfGrafana = (value: Record<string, unknown>, index: number, elements: Readonly<Record<string, unknown>>): PanelRead => {
  const name = nameOf(value, index);
  const notes: string[] = [];
  const link = recordOf(value, "libraryPanel");
  const linkUid = textOf(link, "uid");
  let source: Record<string, unknown> = value;
  if (linkUid !== undefined) {
    const model = recordOf(fieldOf(elements, linkUid), "model");
    if (model === undefined && textOf(value, "type") === undefined) return { skip: `${name} is a library panel with no model in the file. Export the dashboard with "Export for sharing externally".` };
    if (model !== undefined) source = { ...model, ...Object.fromEntries(["id", "gridPos", "libraryPanel"].filter((key) => value[key] !== undefined).map((key) => [key, value[key]])) };
  }
  const rawType = textOf(source, "type") ?? "";
  const type: PanelTypeId | undefined = isPanelType(rawType) ? rawType : GRAFANA_TYPE_ALIASES[rawType];
  if (type === undefined) return { skip: `${name} has the type "${rawType.slice(0, 40)}", and the dashboards have no such panel type.` };
  if (type !== rawType) notes.push(`${name} of the type "${rawType}" is a ${panelType(type).name} panel.`);
  const record = panelType(type);
  const grafanaOptions = recordOf(source, "options") ?? {};
  const defaults = recordOf(fieldOf(source, "fieldConfig"), "defaults") ?? {};
  const options: Record<string, unknown> = {};
  const known = new Set(Object.keys((record.options["properties"] ?? {}) as Record<string, unknown>));
  const maps = OPTION_MAPS[type] ?? [];
  for (const key of known) {
    const map = maps.find((one) => one.name === key);
    const fromOptions = map === undefined ? grafanaOptions[key] : map.back(grafanaOptions);
    if (fromOptions !== undefined && !(FIELD_OPTIONS as readonly string[]).includes(key) && key !== "fill") options[key] = fromOptions;
  }
  const fill = numberOf(fieldOf(defaults, "custom"), "fillOpacity");
  if (known.has("fill") && fill !== undefined) options["fill"] = fill;
  const unit = textOf(defaults, "unit") ?? textOf(source, "format");
  if (known.has("unit") && unit !== undefined && unit !== "" && unit !== "short" && unit !== "none") options["unit"] = unit;
  for (const key of ["min", "max"] as const) {
    const bound = numberOf(defaults, key);
    if (known.has(key) && bound !== undefined) options[key] = bound;
  }
  const thresholds = thresholdsOfGrafana(defaults);
  if (known.has("thresholds") && thresholds !== undefined && thresholds.length > 0) options["thresholds"] = thresholds;
  const mappings = mappingsOfGrafana(defaults, name, notes);
  if (known.has("mappings") && mappings !== undefined && mappings.length > 0) options["mappings"] = mappings;
  if (known.has("reduce")) {
    const calc = readArray(fieldOf(fieldOf(grafanaOptions, "reduceOptions"), "calcs"), (one) => (typeof one === "string" ? one : undefined))?.[0];
    const reduce = calc === undefined ? undefined : REDUCE_OF_CALC[calc];
    if (reduce !== undefined) options["reduce"] = reduce;
    else if (calc !== undefined) notes.push(`${name} has the calculation "${calc}". It shows the last value.`);
  }
  if (type === "text" && options["content"] === undefined && typeof source["content"] === "string") options["content"] = source["content"];
  if (type === "text" && options["mode"] !== undefined && options["mode"] !== "markdown") options["mode"] = "plain";
  const targets = (readArray(fieldOf(source, "targets"), (one) => (isRecord(one) && one["hide"] !== true ? one : undefined)) ?? []).filter(
    (one): one is Record<string, unknown> => one !== undefined,
  );
  const panelSource = sourceKind(source["datasource"]);
  let query: PanelQuery | undefined;
  if (record.data === "series" || record.data === "logs") {
    const first = targets.find((target) => typeof target["expr"] === "string" && (target["expr"] as string).trim() !== "") ?? targets.find((target) => typeof target["expr"] === "string");
    if (first === undefined && targets.length > 0) return { skip: `${name} has no PromQL or LogQL query.` };
    if (first !== undefined) {
      const kind = sourceKind(first["datasource"]) ?? panelSource;
      if (kind === "tempo" || kind === "pyroscope") return { skip: `${name} reads a ${SOURCES[kind].label} data source, and a ${record.name} panel reads PromQL or LogQL.` };
      const converted = queryOfGrafana(first["expr"] as string);
      for (const words of converted.changed) notes.push(`${name}: ${words}.`);
      query = { lang: record.data === "logs" || kind === "loki" ? "logql" : "promql", text: converted.text };
      if (record.data === "logs" && options["limit"] === undefined) {
        const lines = numberOf(first, "maxLines") ?? numberOf(source, "maxDataPoints");
        if (lines !== undefined) options["limit"] = Math.min(1000, Math.max(1, Math.round(lines)));
      }
    }
    if (targets.length > 1) notes.push(`${name} has ${targets.length} queries. Only the first query imports.`);
  } else if (record.data === "traces") {
    const traceql = targets.map((target) => textOf(target, "query")).find((one) => one !== undefined && one.trim() !== "");
    if (traceql !== undefined) for (const [key, part] of Object.entries(traceOptionsOfQuery(traceql))) if (options[key] === undefined) options[key] = part;
    const limit = numberOf(targets[0], "limit");
    if (options["limit"] === undefined && limit !== undefined) options["limit"] = limit;
    if (traceql !== undefined) notes.push(`${name} shows the traces of the service of the variable "service". Its TraceQL query keeps only the name, the duration and the error status.`);
  }
  if (record.data === "flame") {
    const typeId = targets.map((target) => textOf(target, "profileTypeId")).find((one) => one !== undefined && one !== "");
    const profile = typeId === undefined ? undefined : profileKindOfTypeId(typeId);
    // The query of Grafana decides, because its editor changes the query and not the option. A CPU panel with no option stays as it is.
    if (typeId !== undefined && profileKindOf(options["profile"]).id !== (profile ?? "cpu")) options["profile"] = profile ?? "cpu";
    if (typeId !== undefined && profile === undefined) notes.push(`${name} has the profile type "${typeId.slice(0, 80)}". It shows the CPU profiles.`);
  }
  const transformations = readArray(fieldOf(source, "transformations"), (one) => one) ?? [];
  const overrides = readArray(fieldOf(fieldOf(source, "fieldConfig"), "overrides"), (one) => one) ?? [];
  // A field config with overrides or with the field options of the panel editor imports whole, as the editor keeps it.
  // Then the unit, the bounds, the thresholds and the value names stay in it, not in the options.
  const wholeConfig = overrides.length > 0 || EDITOR_FIELD_OPTIONS.some((key) => defaults[key] !== undefined);
  if (wholeConfig) for (const key of [...FIELD_OPTIONS, "fill"]) delete options[key];
  // The legend and the tooltip of Grafana have the form that the panel editor keeps.
  for (const key of ["legend", "tooltip"] as const) if (isRecord(grafanaOptions[key])) options[key] = grafanaOptions[key];
  const id = numberOf(value, "id");
  const description = textOf(source, "description");
  const read = readDashboard({
    panels: [
      {
        id: id === undefined ? textOf(value, "id") : String(id),
        type,
        title: textOf(source, "title") ?? "",
        ...(description === undefined ? {} : { description }),
        gridPos: fieldOf(value, "gridPos"),
        ...(query === undefined ? {} : { query }),
        options,
        ...(wholeConfig ? { fieldConfig: fieldOf(source, "fieldConfig") } : {}),
        ...(transformations.length === 0 ? {} : { transformations }),
        ...(linkUid === undefined ? {} : { libraryPanel: { uid: linkUid, name: textOf(link, "name") ?? "" } }),
      },
    ],
  });
  for (const problem of read.problems) notes.push(`${name}: ${problem}.`);
  const panel = read.dashboard.panels[0] as DashboardPanel;
  return { panel: id === undefined && textOf(value, "id") === undefined ? { ...panel, id: `panel-${index + 1}` } : panel, notes };
};

/** This function gives the value of a Grafana variable: the text of `current.value`, or its first value */
const variableValue = (variable: unknown): string | undefined => {
  const current = fieldOf(fieldOf(variable, "current"), "value");
  const first = Array.isArray(current) ? current[0] : current;
  if (typeof first === "string") return first === "$__all" ? "" : first;
  const query = fieldOf(variable, "query");
  return textOf(variable, "type") === "textbox" || textOf(variable, "type") === "constant" ? (typeof query === "string" ? query : undefined) : undefined;
};

/** This function gives the time range of the page from `time.from` of Grafana: the preset id of `now-<id>`, or undefined */
const rangeOfGrafana = (from: string | undefined): string | undefined => {
  const match = /^now-(\w+)$/.exec((from ?? "").trim());
  return match?.[1] !== undefined && RANGE_PRESETS.some((preset) => preset.id === match[1]) ? match[1] : undefined;
};

/** This function reads the JSON model of a Grafana dashboard. The answer of the HTTP API of Grafana (`{ dashboard: {...} }`) imports too. */
export const fromGrafana = (data: unknown): GrafanaImport | { readonly problem: string } => {
  const model = isRecord(fieldOf(data, "dashboard")) ? fieldOf(data, "dashboard") : data;
  if (!isRecord(model)) return { problem: "The file is not a Grafana dashboard: it is not a JSON object." };
  if (!Array.isArray(model["panels"])) {
    return Array.isArray(model["rows"])
      ? { problem: "The file is a Grafana dashboard of the old form with rows (schema version 15 or less). Open it in Grafana and export it again." }
      : { problem: "The file is not a Grafana dashboard: it has no list of panels." };
  }
  const report: string[] = [];
  const elements = recordOf(data, "__elements") ?? recordOf(model, "__elements") ?? {};
  const library: LibraryPanel[] = [];
  for (const [uid, element] of Object.entries(elements)) {
    const model = recordOf(element, "model");
    if (model === undefined) continue;
    const read = panelOfGrafana({ ...model, id: 1, gridPos: { x: 0, y: 0, w: 12, h: 8 } }, 0, {});
    if ("skip" in read) {
      report.push(`The library panel "${textOf(element, "name") ?? uid}": ${read.skip}`);
      continue;
    }
    const { id: _id, gridPos: _gridPos, libraryPanel: _link, ...rest } = read.panel;
    library.push({ uid, name: textOf(element, "name") ?? uid, model: rest, version: numberOf(model, "version") ?? 1 });
  }
  let count = 0;
  const readPanels = (list: readonly unknown[]): DashboardPanel[] =>
    list.flatMap((one): DashboardPanel[] => {
      const index = count++;
      if (!isRecord(one)) {
        report.push(`Panel ${index + 1} is not a JSON object.`);
        return [];
      }
      const read = panelOfGrafana(one, index, elements);
      if ("skip" in read) {
        report.push(read.skip);
        return [];
      }
      report.push(...read.notes);
      return [read.panel];
    });
  const items: DashboardItem[] = [];
  for (const one of model["panels"] as unknown[]) {
    if (fieldOf(one, "type") === "row") {
      const id = numberOf(one, "id");
      const row: DashboardRow = {
        type: "row",
        id: id === undefined ? (textOf(one, "id") ?? `row-${count + 1}`) : String(id),
        title: textOf(one, "title") ?? "",
        y: numberOf(fieldOf(one, "gridPos"), "y") ?? 0,
        collapsed: fieldOf(one, "collapsed") === true,
        panels: readPanels(readArray(fieldOf(one, "panels"), (panel) => panel) ?? []),
      };
      count += 1;
      if (textOf(one, "repeat") !== undefined) report.push(`The row "${row.title}" repeats for each value of a variable in Grafana. It shows one time.`);
      items.push(row);
    } else items.push(...readPanels([one]));
  }
  const variables: Record<string, string> = {};
  for (const variable of readArray(fieldOf(fieldOf(model, "templating"), "list"), (one) => one) ?? []) {
    const name = textOf(variable, "name") ?? "";
    const type = textOf(variable, "type") ?? "query";
    if (type === "datasource" || type === "adhoc") {
      report.push(`The variable "${name.slice(0, 40)}" of the type "${type}" does not import. A dashboard has one data source of each kind.`);
      continue;
    }
    if (!/^\w+$/.test(name)) {
      report.push(`The variable "${name.slice(0, 40)}" has a name that a query cannot name.`);
      continue;
    }
    variables[name] = variableValue(variable) ?? "";
    if (type === "query") report.push(`The variable "${name}" is a query in Grafana. It imports with its present value only.`);
  }
  const refresh = textOf(model, "refresh") ?? "";
  const refreshMs = refresh === "" ? 0 : intervalMs(refresh);
  if (refreshMs === undefined) report.push(`The auto refresh "${refresh.slice(0, 20)}" is not a time. The auto refresh is off.`);
  const from = textOf(fieldOf(model, "time"), "from");
  const range = rangeOfGrafana(from);
  if (from !== undefined && range === undefined) report.push(`The time range from "${from.slice(0, 40)}" is not a preset of the range picker. The dashboard opens with the range of the page.`);
  for (const part of ["annotations", "links"] as const) {
    const list = part === "annotations" ? readArray(fieldOf(fieldOf(model, "annotations"), "list"), (one) => one) : readArray(fieldOf(model, "links"), (one) => one);
    const own = (list ?? []).filter((one) => !(part === "annotations" && fieldOf(one, "builtIn") === 1));
    if (own.length > 0) report.push(`The dashboard has ${own.length} ${part === "annotations" ? "annotation queries" : "dashboard links"}. They do not import.`);
  }
  const read = readDashboard({ title: textOf(model, "title") ?? "Imported dashboard", panels: items, variables, refreshMs: refreshMs ?? 0 });
  report.push(...read.problems);
  const uid = textOf(model, "uid");
  const tags = readArray(fieldOf(model, "tags"), (tag) => (typeof tag === "string" ? tag : undefined))?.filter((tag): tag is string => tag !== undefined) ?? [];
  return { dashboard: read.dashboard, ...(uid === undefined || uid === "" ? {} : { uid }), tags, ...(range === undefined ? {} : { range }), library, report };
};

/** This function gives the number id of each item for the export: the number of an id of digits, else the next free number */
const numberIds = (dashboard: Dashboard): Map<string, number> => {
  const items = dashboard.panels.flatMap((item) => (isRow(item) ? [item, ...item.panels] : [item]));
  const ids = new Map<string, number>();
  const taken = new Set<number>();
  for (const item of items) {
    if (/^(?:0|[1-9]\d{0,8})$/.test(item.id) && !taken.has(Number(item.id))) {
      ids.set(item.id, Number(item.id));
      taken.add(Number(item.id));
    }
  }
  let next = 1;
  for (const item of items) {
    if (ids.has(item.id)) continue;
    while (taken.has(next)) next += 1;
    ids.set(item.id, next);
    taken.add(next);
  }
  return ids;
};

/** This function gives the data source of a panel for the export, or undefined for a panel with no data */
const panelSourceKind = (panel: DashboardPanel): SourceKind | undefined => {
  const { data } = panelType(panel.type);
  if (data === "traces") return "tempo";
  if (data === "flame") return "pyroscope";
  if (panel.query === undefined) return undefined;
  return panel.query.lang === "logql" ? "loki" : "prometheus";
};

/** This function gives the Grafana panel of a panel */
const panelToGrafana = (panel: DashboardPanel, id: number): Record<string, unknown> => {
  const record = panelType(panel.type);
  const maps = OPTION_MAPS[panel.type] ?? [];
  const options: Record<string, unknown> = {};
  const defaults: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(panel.options)) {
    if (value === undefined) continue;
    if (key === "reduce") {
      options["reduceOptions"] = { calcs: [CALC_OF_REDUCE[String(value)] ?? "lastNotNull"], fields: "", values: false };
      continue;
    }
    if (key === "thresholds" && Array.isArray(value)) {
      defaults["thresholds"] = {
        mode: "absolute",
        steps: [{ color: LEVEL_COLOR.ok, value: null }, ...value.filter(isRecord).map((step) => ({ color: LEVEL_COLOR[step["level"] as Level] ?? "orange", value: step["value"] }))],
      };
      continue;
    }
    if (key === "mappings" && Array.isArray(value)) {
      const names = value.filter(isRecord);
      defaults["mappings"] =
        names.length === 0
          ? []
          : [
              {
                type: "value",
                options: Object.fromEntries(
                  names.map((name, index) => [String(name["value"]), { text: name["text"], index, ...(typeof name["level"] === "string" ? { color: LEVEL_COLOR[name["level"] as Level] } : {}) }]),
                ),
              },
            ];
      continue;
    }
    if (key === "fill") {
      defaults["custom"] = { fillOpacity: value };
      continue;
    }
    if ((FIELD_OPTIONS as readonly string[]).includes(key)) {
      defaults[key] = value;
      continue;
    }
    const map = maps.find((one) => one.name === key);
    if (map === undefined) options[key] = value;
    else {
      const [name, out] = map.out(value);
      options[name] = out;
    }
  }
  // Grafana shows the list of the starred dashboards when a panel has no switch, so the export writes the two switches.
  if (panel.type === "dashlist") Object.assign(options, { showStarred: options["showStarred"] === true, showSearch: options["showStarred"] !== true });
  const kind = panelSourceKind(panel);
  const out: Record<string, unknown> = {
    id,
    type: panel.type,
    title: panel.title,
    ...(panel.description === undefined ? {} : { description: panel.description }),
    gridPos: { ...panel.gridPos },
  };
  if (kind !== undefined) {
    const source = { type: SOURCES[kind].type, uid: SOURCES[kind].uid };
    out["datasource"] = source;
    if (record.data === "traces") out["targets"] = [{ refId: "A", datasource: source, queryType: "traceql", query: traceQueryOf(panel.options), ...(typeof panel.options["limit"] === "number" ? { limit: panel.options["limit"] } : {}) }];
    else if (record.data === "flame") out["targets"] = [{ refId: "A", datasource: source, profileTypeId: PROFILE_TYPE_IDS[profileKindOf(panel.options["profile"]).id], labelSelector: '{service_name="${service}"}', queryType: "profile" }];
    else if (panel.query !== undefined) out["targets"] = [{ refId: "A", datasource: source, expr: panel.query.text, ...(record.data === "logs" && typeof panel.options["limit"] === "number" ? { maxLines: panel.options["limit"] } : {}) }];
  }
  if (panel.fieldConfig !== undefined) out["fieldConfig"] = { defaults: { ...defaults, ...panel.fieldConfig.defaults }, overrides: panel.fieldConfig.overrides };
  else if (record.data === "series" || record.data === "traces" || record.data === "flame") out["fieldConfig"] = { defaults, overrides: [] };
  if (panel.transformations !== undefined && panel.transformations.length > 0) out["transformations"] = panel.transformations;
  out["options"] = options;
  if (panel.libraryPanel !== undefined) out["libraryPanel"] = { uid: panel.libraryPanel.uid, name: panel.libraryPanel.name };
  return out;
};

/**
 * This function gives the JSON model of a Grafana dashboard. The import of Grafana asks for each data source
 * (`__inputs`). A linked panel keeps its link, and the export puts the model of its library panel in `__elements`.
 */
export const toGrafana = (dashboard: Dashboard, options: GrafanaExportOptions = {}): Record<string, unknown> => {
  const ids = numberIds(dashboard);
  const used = new Set<SourceKind>();
  const one = (panel: DashboardPanel): Record<string, unknown> => {
    const kind = panelSourceKind(panel);
    if (kind !== undefined) used.add(kind);
    return panelToGrafana(panel, ids.get(panel.id) ?? 0);
  };
  const panels = dashboard.panels.map((item) =>
    isRow(item)
      ? { id: ids.get(item.id) ?? 0, type: "row", title: item.title, gridPos: { x: 0, y: item.y, w: 24, h: 1 }, collapsed: item.collapsed, panels: item.panels.map(one) }
      : one(item),
  );
  const linked = new Set(dashboard.panels.flatMap((item) => (isRow(item) ? item.panels : [item])).flatMap((panel) => (panel.libraryPanel === undefined ? [] : [panel.libraryPanel.uid])));
  const elements = Object.fromEntries(
    (options.library ?? [])
      .filter((library) => linked.has(library.uid))
      .map((library) => {
        const model = panelToGrafana({ ...library.model, id: "1", gridPos: { x: 0, y: 0, w: 12, h: 8 } }, 1);
        const { id: _id, gridPos: _gridPos, ...rest } = model;
        return [library.uid, { name: library.name, uid: library.uid, kind: 1, model: { ...rest, version: library.version } }];
      }),
  );
  const range = options.range !== undefined && RANGE_PRESETS.some((preset) => preset.id === options.range) ? options.range : "1h";
  const list = Object.entries(dashboard.variables).map(([name, value]) => ({ name, type: "textbox", label: name, query: value, current: { text: value, value }, hide: 0 }));
  return {
    __inputs: [...used].map((kind) => ({ name: SOURCES[kind].uid.slice(2, -1), label: SOURCES[kind].label, type: "datasource", pluginId: SOURCES[kind].type, pluginName: SOURCES[kind].label })),
    ...(Object.keys(elements).length === 0 ? {} : { __elements: elements }),
    ...(options.uid === undefined ? {} : { uid: options.uid }),
    title: dashboard.title,
    tags: [...(options.tags ?? [])],
    editable: true,
    schemaVersion: GRAFANA_SCHEMA_VERSION,
    version: options.version ?? 1,
    time: { from: `now-${range}`, to: "now" },
    timepicker: {},
    refresh: intervalText(dashboard.refreshMs),
    templating: { list },
    annotations: { list: [] },
    links: [],
    panels,
  };
};
