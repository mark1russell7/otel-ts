/**
 * The model of a dashboard, with no React and no browser API. A dashboard is data: panels on a grid of 24 columns,
 * each with a panel type, a query and options, and rows that fold. The model has the reader of a dashboard, the
 * place of each panel, the fold of a row, the change of the type of a panel, the request of each panel, the trace
 * context of each request, the record of a failed read and the timer of the auto refresh. Its forms follow the JSON
 * model of a Grafana dashboard where they can.
 */
import type { Cancel, Clock } from "@mark1russell7/algebra/clock";
import { booleanOf, fieldOf, isRecord, numberOf, readArray, recordOf, textOf } from "@mark1russell7/optional/read";
import { readAlerts, type AlertRuleRow } from "./alerts.ts";
import { fieldConfigOf, type FieldConfig } from "./field-options.ts";
import type { DashboardCards } from "./list-panels.ts";
import { promqlParams, readPromql } from "./metrics.ts";
import { logqlParams, positionOf, problemOf, readLogql, type LogRow, type SeriesResult, type SinkParams, type SinkRoute, type TimeRange } from "./model.ts";
import { isPanelType, optionNames, panelType, type PanelTypeId } from "./panel-types.ts";
import type { QueryLang } from "./panel-query.ts";
import { flameParams, profileKindOf, readFlame, type FlameGraph } from "./profiles.ts";
import { readTraceql, traceqlParams } from "./traceql.ts";
import { readTraces, traceParams, type TraceRow } from "./traces.ts";
import { framesToSeries, readTransformations, seriesToFrames, transformFrames, type PanelFrame, type Transformation } from "./transformations.ts";
import { applyFilters, builtinValues, fillVariables, readVariables, serviceOf, VARIABLE_NAME, type AdhocFilter, type DashboardVariable, type FillValues } from "./variables.ts";

/** The count of the columns of the grid */
export const GRID_COLUMNS = 24;

/** The height of one unit of the grid, in pixels */
export const GRID_UNIT_PX = 30;

/** The most panels of a dashboard. The reader skips the panels after it. */
export const PANELS_MAX = 200;

/** The place of a panel on the grid: its column, its row, its width in columns and its height in units */
export interface GridPos {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export type { QueryLang } from "./panel-query.ts";

/** The query of a panel. A query names a variable as `$name`, `${name}`, `${name:format}` or `[[name]]`. */
export interface PanelQuery {
  readonly lang: QueryLang;
  readonly text: string;
}

/** One panel of a dashboard */
export interface DashboardPanel {
  readonly id: string;
  readonly type: PanelTypeId;
  readonly title: string;
  readonly description?: string | undefined;
  readonly gridPos: GridPos;
  /** The query of the panel. A text, traces, flame graph, alert list or dashboard list panel has none. */
  readonly query?: PanelQuery | undefined;
  /** The options of the panel. The JSON Schema of each panel type tells its options. */
  readonly options: Readonly<Record<string, unknown>>;
  /** The field options of the panel: the defaults and the overrides. A panel with none has the options of the first dashboards. */
  readonly fieldConfig?: FieldConfig | undefined;
  /** The transformations of the data of the panel, in order */
  readonly transformations?: readonly Transformation[] | undefined;
  /** The name of the variable of the repeat: the panel repeats for each value of the variable. */
  readonly repeat?: string | undefined;
  /** The direction of the repeat: `h` puts the copies side by side, and `v` puts each copy under the one before it. The default is `h`. */
  readonly repeatDirection?: "h" | "v" | undefined;
  /** The most copies side by side in the direction `h`. The default is 4. */
  readonly maxPerRow?: number | undefined;
  /** The value of each variable of the repeat of a copy. It replaces the value of the dashboard in the query and the title of the copy. */
  readonly scopedVars?: Readonly<Record<string, string>> | undefined;
  /** The id of the panel of a copy. Only a copy of a repeat has it. */
  readonly repeatOf?: string | undefined;
  /** The library panel of the panel, as in the JSON model of Grafana. `resolveLibrary` puts its type, title, query and options into the panel. */
  readonly libraryPanel?: LibraryPanelRef | undefined;
}

/** The link of a panel to a library panel: its uid and its name */
export interface LibraryPanelRef {
  readonly uid: string;
  readonly name: string;
}

/** A row of a dashboard: a title over the panels under it, up to the next row. A folded row keeps its panels in `panels`. */
export interface DashboardRow {
  readonly type: "row";
  readonly id: string;
  readonly title: string;
  /** The row of the grid of the title */
  readonly y: number;
  readonly collapsed: boolean;
  /** The panels of a folded row. An open row has none: its panels are in the list of the dashboard. */
  readonly panels: readonly DashboardPanel[];
  /** The name of the variable of the repeat: the row and its panels repeat for each value of the variable. */
  readonly repeat?: string | undefined;
  /** The value of the variable of the repeat of a copy */
  readonly scopedVars?: Readonly<Record<string, string>> | undefined;
  /** The id of the row of a copy. Only a copy of a repeat has it. */
  readonly repeatOf?: string | undefined;
}

/** A panel or a row */
export type DashboardItem = DashboardPanel | DashboardRow;

/** A dashboard */
export interface Dashboard {
  readonly title: string;
  /** The panels and the rows */
  readonly panels: readonly DashboardItem[];
  /** Fixed values of names. A query reads `service` as `$service`. A variable of `templating` with the same name replaces the fixed value. */
  readonly variables: Readonly<Record<string, string>>;
  /** The variables, from the list `templating.list` of the JSON model of Grafana. A reader gives an empty list for a dashboard with none. */
  readonly templating?: readonly DashboardVariable[] | undefined;
  /** The time between two refreshes of the panels, in milliseconds, or 0 for no auto refresh */
  readonly refreshMs: number;
}

/** This function tells if an item of a dashboard is a row. */
export const isRow = (item: DashboardItem): item is DashboardRow => item.type === "row";

/** The read of a dashboard: the dashboard, and the problem of each part that the reader skipped */
export interface DashboardRead {
  readonly dashboard: Dashboard;
  readonly problems: readonly string[];
}

const clampInt = (value: number | undefined, low: number, high: number, fallback: number): number =>
  value === undefined || !Number.isFinite(value) ? fallback : Math.min(high, Math.max(low, Math.round(value)));

/** This function gives a place on the grid in its bounds: a column from 0, a width from 1 to 24 in the grid and a height of 1 or more. */
export const gridPosOf = (value: unknown): GridPos => {
  const w = clampInt(numberOf(value, "w"), 1, GRID_COLUMNS, 12);
  return {
    x: clampInt(numberOf(value, "x"), 0, GRID_COLUMNS - w, 0),
    y: clampInt(numberOf(value, "y"), 0, 100_000, 0),
    w,
    h: clampInt(numberOf(value, "h"), 1, 100, 8),
  };
};

const readQuery = (value: unknown): PanelQuery | undefined => {
  const lang = textOf(value, "lang");
  const text = textOf(value, "text");
  return (lang === "promql" || lang === "logql" || lang === "traceql") && text !== undefined ? { lang, text } : undefined;
};

/** This function reads the repeat of a panel or a row: the name of its variable, and for a panel its direction and its most copies side by side. */
const readRepeat = (value: unknown): Pick<DashboardPanel, "repeat" | "repeatDirection" | "maxPerRow"> => {
  const repeat = textOf(value, "repeat");
  if (repeat === undefined || !VARIABLE_NAME.test(repeat)) return {};
  const direction = textOf(value, "repeatDirection");
  const most = numberOf(value, "maxPerRow");
  return {
    repeat,
    ...(direction === "h" || direction === "v" ? { repeatDirection: direction } : {}),
    ...(most === undefined ? {} : { maxPerRow: clampInt(most, 1, GRID_COLUMNS, 4) }),
  };
};

/** This function reads one panel, or gives the problem of the value. It adds the problem of each skipped transformation to `problems`. */
const readPanel = (value: unknown, index: number, problems: string[]): DashboardPanel | string => {
  const type = fieldOf(value, "type");
  const where = `panel ${index + 1}`;
  if (!isRecord(value)) return `${where} is not an object`;
  if (!isPanelType(type)) return `${where} has the type ${JSON.stringify(type)}, which is not in the catalog`;
  const id = textOf(value, "id") ?? (numberOf(value, "id") === undefined ? undefined : String(numberOf(value, "id")));
  const query = readQuery(fieldOf(value, "query"));
  const description = textOf(value, "description");
  const options = recordOf(value, "options") ?? {};
  const rawConfig = fieldOf(value, "fieldConfig");
  const transforms = readTransformations(fieldOf(value, "transformations"));
  for (const problem of transforms.problems) problems.push(`${where}: ${problem}`);
  const libraryUid = textOf(fieldOf(value, "libraryPanel"), "uid");
  const libraryPanel = libraryUid === undefined ? undefined : { uid: libraryUid, name: textOf(fieldOf(value, "libraryPanel"), "name") ?? "" };
  return {
    id: id ?? `panel-${index + 1}`,
    type,
    title: textOf(value, "title") ?? "",
    ...(description === undefined ? {} : { description }),
    gridPos: gridPosOf(fieldOf(value, "gridPos")),
    ...(query === undefined ? {} : { query }),
    options,
    ...(rawConfig === undefined ? {} : { fieldConfig: fieldConfigOf({ options: {}, fieldConfig: rawConfig }) }),
    ...(transforms.transformations.length === 0 ? {} : { transformations: transforms.transformations }),
    ...readRepeat(value),
    ...(libraryPanel === undefined ? {} : { libraryPanel }),
  };
};

/** This function reads the repeat of a row: only the name of its variable. */
const rowRepeat = (value: unknown): Pick<DashboardRow, "repeat"> => {
  const { repeat } = readRepeat(value);
  return repeat === undefined ? {} : { repeat };
};

/** This function reads one row, or gives the problem of the value. */
const readRow = (value: unknown, index: number, problems: string[]): DashboardRow => {
  const panels = (readArray(fieldOf(value, "panels"), (one) => one) ?? []).flatMap((one, k) => {
    const panel = readPanel(one, k, problems);
    if (typeof panel === "string") {
      problems.push(`row ${index + 1}: ${panel}`);
      return [];
    }
    return [panel];
  });
  return {
    type: "row",
    id: textOf(value, "id") ?? `row-${index + 1}`,
    title: textOf(value, "title") ?? "",
    y: clampInt(numberOf(value, "y") ?? numberOf(fieldOf(value, "gridPos"), "y"), 0, 100_000, 0),
    collapsed: booleanOf(value, "collapsed") ?? false,
    panels,
    ...rowRepeat(value),
  };
};

/**
 * This function reads a dashboard from a value, for example a JSON document. It skips each part that it cannot read,
 * and it gives the problem of each skipped part. An id that two panels have gets a suffix, so each id is unique.
 */
export const readDashboard = (value: unknown): DashboardRead => {
  const problems: string[] = [];
  if (!isRecord(value)) problems.push("the dashboard is not an object");
  const items = readArray(fieldOf(value, "panels"), (one) => one) ?? [];
  if (items.length > PANELS_MAX) problems.push(`the dashboard has ${items.length} panels, and the reader keeps the first ${PANELS_MAX}`);
  const seen = new Set<string>();
  const unique = <T extends DashboardItem>(item: T): T => {
    let id = item.id;
    for (let n = 2; seen.has(id); n += 1) id = `${item.id}-${n}`;
    seen.add(id);
    return id === item.id ? item : { ...item, id };
  };
  const panels = items.slice(0, PANELS_MAX).flatMap((one, index): DashboardItem[] => {
    if (fieldOf(one, "type") === "row") {
      const row = unique(readRow(one, index, problems));
      return [{ ...row, panels: row.panels.map(unique) }];
    }
    const panel = readPanel(one, index, problems);
    if (typeof panel === "string") {
      problems.push(panel);
      return [];
    }
    return [unique(panel)];
  });
  const variables = Object.fromEntries(Object.entries(recordOf(value, "variables") ?? {}).flatMap(([name, text]) => (typeof text === "string" ? [[name, text] as const] : [])));
  const templating = readVariables(value);
  problems.push(...templating.problems);
  // A repeat by a name that the dashboard does not have is not a repeat: the panel or the row shows one time.
  const known = new Set([...Object.keys(variables), ...templating.variables.map((variable) => variable.name)]);
  const checked = <T extends DashboardItem>(item: T): T => {
    if (item.repeat === undefined || known.has(item.repeat)) return item;
    problems.push(`${isRow(item) ? "row" : "panel"} ${item.id} repeats by the variable ${item.repeat}, which the dashboard does not have`);
    const { repeat: _repeat, ...rest } = item;
    return rest as T;
  };
  const withRepeats = panels.map((item) => (isRow(item) ? checked({ ...item, panels: item.panels.map(checked) }) : checked(item)));
  return {
    dashboard: { title: textOf(value, "title") ?? "Dashboard", panels: withRepeats, variables, templating: templating.variables, refreshMs: clampInt(numberOf(value, "refreshMs"), 0, 86_400_000, 0) },
    problems,
  };
};

/** One part of a dashboard: a row, or the panels before the first row, and the panels under it */
export interface DashboardSection {
  readonly row: DashboardRow | undefined;
  /** The panels of the part, with their places from the top of the part. A folded row has its panels here too. */
  readonly panels: readonly DashboardPanel[];
  /** The height of the panels of the part, in units of the grid */
  readonly height: number;
}

/** This function gives the y of an item, for the order of the items. */
const yOf = (item: DashboardItem): number => (isRow(item) ? item.y : item.gridPos.y);

/** This function gives the order of two items: by their row of the grid, a row before a panel of the same y, then by their column. */
const byPlace = (a: DashboardItem, b: DashboardItem): number =>
  yOf(a) - yOf(b) || (isRow(a) ? 0 : 1) - (isRow(b) ? 0 : 1) || (isRow(a) ? 0 : a.gridPos.x) - (isRow(b) ? 0 : b.gridPos.x);

/**
 * This function puts panels on the grid with no overlap. It takes the panels in the order of their places. A panel that
 * covers a cell of a panel before it moves down to the first free row. The panels start at the row 0. The result is
 * in the order of the new places, so a second place of the result changes nothing.
 */
export const placePanels = (panels: readonly DashboardPanel[]): DashboardPanel[] => {
  if (panels.length === 0) return [];
  const sorted = [...panels].sort(byPlace) as DashboardPanel[];
  const top = Math.min(...sorted.map((p) => p.gridPos.y));
  /** The first free row of each column */
  const floor = Array.from({ length: GRID_COLUMNS }, () => 0);
  return sorted.map((panel) => {
    const { x, w, h } = panel.gridPos;
    const wanted = panel.gridPos.y - top;
    const free = Math.max(...floor.slice(x, x + w));
    const y = Math.max(wanted, free);
    for (let c = x; c < x + w; c += 1) floor[c] = y + h;
    return y === panel.gridPos.y ? panel : { ...panel, gridPos: { ...panel.gridPos, y } };
  }).sort(byPlace) as DashboardPanel[];
};

/** This function gives the height of placed panels, in units of the grid. */
export const heightOf = (panels: readonly DashboardPanel[]): number => Math.max(0, ...panels.map((p) => p.gridPos.y + p.gridPos.h));

/**
 * This function gives the parts of a dashboard, from the top: the panels before the first row, then each row with its
 * panels. The panels of each part have their places from the top of the part, with no overlap.
 */
export const sectionsOf = (dashboard: Dashboard): DashboardSection[] => {
  const sorted = [...dashboard.panels].sort(byPlace);
  const sections: { row: DashboardRow | undefined; panels: DashboardPanel[] }[] = [{ row: undefined, panels: [] }];
  for (const item of sorted) {
    if (isRow(item)) sections.push({ row: item, panels: [...item.panels] });
    else sections.at(-1)?.panels.push(item);
  }
  return sections
    .filter((section, i) => i > 0 || section.panels.length > 0)
    .map((section) => {
      const panels = section.panels.length === 0 ? [] : placePanels(section.panels);
      return { row: section.row, panels, height: heightOf(panels) };
    });
};

/** This function gives a dashboard from its parts: each part after the part before it, each row of one unit. */
export const dashboardOfSections = (base: Dashboard, sections: readonly DashboardSection[]): Dashboard => {
  let y = 0;
  const panels: DashboardItem[] = [];
  for (const section of sections) {
    const shift = (panel: DashboardPanel, top: number): DashboardPanel => ({ ...panel, gridPos: { ...panel.gridPos, y: panel.gridPos.y + top } });
    if (section.row === undefined) {
      panels.push(...section.panels.map((p) => shift(p, y)));
      y += section.height;
      continue;
    }
    const top = y + 1;
    if (section.row.collapsed) {
      panels.push({ ...section.row, y, panels: section.panels.map((p) => shift(p, top)) });
      y = top;
    } else {
      panels.push({ ...section.row, y, panels: [] }, ...section.panels.map((p) => shift(p, top)));
      y = top + section.height;
    }
  }
  return { ...base, panels };
};

/** This function folds an open row, or opens a folded row. A folded row keeps its panels, and the parts under it move up. */
export const toggleRow = (dashboard: Dashboard, rowId: string): Dashboard =>
  dashboardOfSections(
    dashboard,
    sectionsOf(dashboard).map((section) => (section.row?.id === rowId ? { ...section, row: { ...section.row, collapsed: !section.row.collapsed } } : section)),
  );

/** This function gives each panel of a dashboard, also the panels of a folded row. */
export const allPanels = (dashboard: Dashboard): DashboardPanel[] => dashboard.panels.flatMap((item) => (isRow(item) ? item.panels : [item]));

/** This function changes one panel of a dashboard, also in a folded row. */
export const updatePanel = (dashboard: Dashboard, id: string, change: (panel: DashboardPanel) => DashboardPanel): Dashboard => ({
  ...dashboard,
  panels: dashboard.panels.map((item) => (isRow(item) ? { ...item, panels: item.panels.map((p) => (p.id === id ? change(p) : p)) } : item.id === id ? change(item) : item)),
});

/**
 * This function changes the type of a panel. The panel keeps its id, title, place and query, and each option that the
 * new type has. It gets the default of each other option of the new type. A text panel has no query.
 */
export const changeType = (panel: DashboardPanel, type: PanelTypeId): DashboardPanel => {
  const record = panelType(type);
  const names = new Set(optionNames(type));
  const kept = Object.fromEntries(Object.entries(panel.options).filter(([name]) => names.has(name)));
  const { query: _query, ...rest } = panel;
  const keeps = record.data === "series" || record.data === "logs" || (record.data === "traces" && panel.query?.lang === "traceql");
  return { ...(keeps ? panel : rest), type, options: { ...record.defaults, ...kept } };
};

/** This function puts the value of each variable into a text. A name with no value stays as it is. It is `fillVariables` of the variables. */
export const withVariables: (text: string, variables: FillValues) => string = fillVariables;

/** The request of a panel to the query function: the route and its params */
export interface PanelRequest {
  readonly route: SinkRoute;
  readonly params: SinkParams;
}

const optionNumber = (panel: DashboardPanel, name: string): number | undefined => numberOf(panel.options, name);
const optionText = (panel: DashboardPanel, name: string): string | undefined => textOf(panel.options, name);

/**
 * This function gives the request of a panel, or undefined for a panel with no data to read from the sink. The variable `service`
 * is the service of the traces and of the flame graph. A series panel needs a query. The query gets the values of the
 * variables, the built-in values of the time range (`$__range`, `$__interval` and the rest), the values of the repeat
 * of a copy, and the ad hoc filters.
 */
export const panelRequest = (panel: DashboardPanel, range: TimeRange, values: FillValues, filters: readonly AdhocFilter[] = []): PanelRequest | undefined => {
  const { data } = panelType(panel.type);
  const variables: FillValues = { ...builtinValues(range), ...values, ...(panel.scopedVars ?? {}) };
  const service = serviceOf(variables);
  if (data === "traces" && panel.query?.lang === "traceql" && panel.query.text.trim() !== "") {
    return {
      route: "traceql",
      params: traceqlParams({ range, query: withVariables(panel.query.text, variables), service, limit: optionNumber(panel, "limit") ?? 20 }),
    };
  }
  if (data === "traces") {
    return {
      route: "traces",
      params: traceParams({
        range,
        service,
        name: withVariables(optionText(panel, "name") ?? "", variables),
        minMs: optionNumber(panel, "minMs"),
        status: booleanOf(panel.options, "failed") === true ? 2 : undefined,
        limit: optionNumber(panel, "limit") ?? 20,
      }),
    };
  }
  if (data === "flame") return { route: "flame", params: flameParams(range, service, profileKindOf(optionText(panel, "profile"))) };
  if (data === "alerts") return { route: "alerts", params: {} };
  if (data === "none" || data === "dashboards" || panel.query === undefined || panel.query.lang === "traceql" || panel.query.text.trim() === "") return undefined;
  const query = applyFilters(withVariables(panel.query.text, variables), filters);
  if (panel.query.lang === "promql") return { route: "promql", params: promqlParams({ range, query }) };
  return { route: "logql", params: logqlParams({ range, query, limit: data === "logs" ? (optionNumber(panel, "limit") ?? 100) : undefined }) };
};

/** The data of a panel, from the answer of its request */
export type PanelAnswer =
  | { readonly kind: "series"; readonly result: SeriesResult }
  | { readonly kind: "logs"; readonly rows: readonly LogRow[] }
  | { readonly kind: "traces"; readonly rows: readonly TraceRow[] }
  | { readonly kind: "flame"; readonly graph: FlameGraph | undefined }
  | {
      readonly kind: "alerts";
      readonly rules: readonly AlertRuleRow[];
      /** The count of the rules that the panel cannot read */
      readonly unread?: number | undefined;
    }
  | { readonly kind: "dashboards"; readonly dashboards: DashboardCards }
  | { readonly kind: "none" };

/**
 * This function decodes the answer of the request of a panel into the data of its type. An answer of another kind
 * throws an error that tells the fix, for example a LogQL log query in a panel of series.
 */
export const panelAnswer = (type: PanelTypeId, request: PanelRequest | undefined, answer: unknown): PanelAnswer => {
  const { data, name } = panelType(type);
  if (data === "none" || request === undefined) return { kind: "none" };
  if (data === "traces" && request.route === "traceql") {
    const result = readTraceql(answer);
    if (result === undefined) throw new Error("The answer of the sink is not a TraceQL answer.");
    return { kind: "traces", rows: result.traces };
  }
  if (data === "traces") return { kind: "traces", rows: readTraces(answer) };
  if (data === "flame") return { kind: "flame", graph: readFlame(answer) };
  if (data === "alerts") {
    const record = readAlerts(answer);
    if (record === undefined) throw new Error("The answer of the sink has no list of alert rules.");
    return { kind: "alerts", rules: record.rules, unread: record.unread };
  }
  if (request.route === "promql") {
    const result = readPromql(answer);
    if (result === undefined) throw new Error("The answer of the sink is not a PromQL answer.");
    return { kind: "series", result };
  }
  const logql = readLogql(answer);
  if (logql === undefined) throw new Error("The answer of the sink is not a LogQL answer.");
  if (data === "logs") {
    if (logql.kind !== "logs") throw new Error("This LogQL query gives series. A Logs panel needs a log query, for example {service=\"api\"}.");
    return { kind: "logs", rows: logql.rows };
  }
  if (logql.kind !== "series") throw new Error(`This LogQL query gives log records. A ${name} panel needs a metric query, for example count_over_time({service="api"}[5m]).`);
  return { kind: "series", result: logql };
};

/** The facts of one call of the query function by a panel: its trace context and its panel */
export interface QueryCall {
  /** The W3C `traceparent` of the call. The query function sends it with the request, so the sink and the page join one trace. */
  readonly traceparent: string;
  /** The id of the panel, or `$<name>` for the load of the options of a variable */
  readonly panel: string;
}

/**
 * The query function of a dashboard. It is the query function of the views, with a third argument: the facts of the
 * call. A query function of the views is also a query function of a dashboard.
 */
export type DashboardQuery = (route: SinkRoute, params: SinkParams, call: QueryCall) => Promise<unknown>;

const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** This function fills `bytes` with random bytes, from the crypto of the platform. */
const randomBytes = (bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => globalThis.crypto.getRandomValues(bytes);

/**
 * This function gives a new W3C `traceparent` of a sampled root span: version 00, a trace id of 16 random bytes and a
 * span id of 8 random bytes. An id of only zeros is not valid, so it changes its last byte to 1.
 */
export const newTraceparent = (random: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array = randomBytes): string => {
  const id = (size: number): string => {
    const bytes = random(new Uint8Array(size));
    if (bytes.every((b) => b === 0)) bytes[size - 1] = 1;
    return hex(bytes);
  };
  return `00-${id(16)}-${id(8)}-01`;
};

/** The parts of a W3C `traceparent` */
const TRACEPARENT = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

/** This function gives the trace id and the span id of a `traceparent`, or undefined for a text of another form. */
export const traceIdsOf = (traceparent: string): { readonly traceId: string; readonly spanId: string } | undefined => {
  const match = TRACEPARENT.exec(traceparent.trim().toLowerCase());
  return match === null ? undefined : { traceId: match[2] ?? "", spanId: match[3] ?? "" };
};

/**
 * The record of a failed read or a failed draw of a panel. A panel shows it, and the page gets it through `onFailure`.
 * It has the trace of the call, so a reader can open the trace of the failed read.
 */
export interface PanelFailure {
  readonly kind: "panel-failure";
  readonly panel: string;
  readonly title: string;
  readonly type: PanelTypeId;
  /** The step that failed: the read of the data, or the draw of the data that the read gave */
  readonly stage: "read" | "draw";
  /** The route of the read, or undefined for a panel with no query */
  readonly route: SinkRoute | undefined;
  /** The problem, in words */
  readonly message: string;
  /** The position of the problem in the query, when the answer gives it */
  readonly position: number | undefined;
  /** The trace id of the call, or the empty text for a `traceparent` of another form */
  readonly traceId: string;
  /** The span id of the call */
  readonly spanId: string;
  /** The time of the failure, in milliseconds since the epoch */
  readonly atMs: number;
}

/**
 * This function gives the record of a failed read of a panel. With `stage` equal to `draw`, it gives the record of a
 * draw that threw. A draw failure of a panel with no query has no request and no call.
 */
export const panelFailure = (
  panel: DashboardPanel,
  request: PanelRequest | undefined,
  call: QueryCall | undefined,
  error: unknown,
  atMs: number,
  stage: PanelFailure["stage"] = "read",
): PanelFailure => {
  const ids = call === undefined ? undefined : traceIdsOf(call.traceparent);
  return {
    kind: "panel-failure",
    panel: panel.id,
    title: panel.title,
    type: panel.type,
    stage,
    route: request?.route,
    message: problemOf(error),
    position: positionOf(error),
    traceId: ids?.traceId ?? "",
    spanId: ids?.spanId ?? "",
    atMs,
  };
};

/** The record of a failed load of the options of a query variable. The bar of the variables shows it, and the page gets it through `onFailure`. */
export interface VariableFailure {
  readonly kind: "variable-failure";
  /** The name of the variable */
  readonly variable: string;
  readonly route: SinkRoute;
  /** The problem, in words */
  readonly message: string;
  /** The position of the problem in the query, when the answer gives it */
  readonly position: number | undefined;
  /** The trace id of the call, or the empty text for a `traceparent` of another form */
  readonly traceId: string;
  /** The span id of the call */
  readonly spanId: string;
  /** The time of the failure, in milliseconds since the epoch */
  readonly atMs: number;
}

/** This function gives the record of a failed load of the options of a variable. */
export const variableFailure = (variable: string, route: SinkRoute, call: QueryCall, error: unknown, atMs: number): VariableFailure => {
  const ids = traceIdsOf(call.traceparent);
  return { kind: "variable-failure", variable, route, message: problemOf(error), position: positionOf(error), traceId: ids?.traceId ?? "", spanId: ids?.spanId ?? "", atMs };
};

/** The inputs of the auto refresh */
export interface DashboardRefreshOptions {
  /** The time between two refreshes, in milliseconds. It is 1000 or more. */
  readonly everyMs: number;
  readonly clock: Clock;
  /** True while a load of a panel runs. A tick in that time does not refresh. */
  readonly busy: () => boolean;
  /** True while the page is hidden. A tick in that time does not refresh, and the timer stops until `shown`. */
  readonly hidden: () => boolean;
  /** The refresh of the panels */
  readonly refresh: () => void;
}

/** The auto refresh of a dashboard */
export interface Refresh {
  /** The page calls this function when it shows again. A tick that the hidden page missed refreshes at once. */
  readonly shown: () => void;
  /** This function stops the timer. */
  readonly stop: () => void;
  /** The count of the refreshes, of the ticks that a running load skipped, and of the ticks that a hidden page missed */
  readonly counts: () => { readonly refreshes: number; readonly busy: number; readonly hidden: number };
}

/**
 * This function starts the auto refresh of a dashboard. Each `everyMs` it refreshes the panels, except while a load
 * runs (it skips the tick) or while the page is hidden (it pauses until `shown`).
 */
export const startDashboardRefresh = (options: DashboardRefreshOptions): Refresh => {
  const everyMs = Math.max(1000, options.everyMs);
  let cancel: Cancel | undefined;
  let stopped = false;
  let missed = false;
  const counts = { refreshes: 0, busy: 0, hidden: 0 };
  const schedule = (): void => {
    cancel = options.clock.after(everyMs, tick);
  };
  function tick(): void {
    cancel = undefined;
    if (stopped) return;
    if (options.hidden()) {
      counts.hidden += 1;
      missed = true;
      return;
    }
    if (options.busy()) counts.busy += 1;
    else {
      counts.refreshes += 1;
      options.refresh();
    }
    schedule();
  }
  schedule();
  return {
    shown: () => {
      if (stopped || !missed || options.hidden()) return;
      missed = false;
      tick();
    },
    stop: () => {
      stopped = true;
      cancel?.();
      cancel = undefined;
    },
    counts: () => ({ ...counts }),
  };
};

/** The data of a panel after its transformations: the data to draw, and the frames of the transformations */
export interface TransformedAnswer {
  readonly answer: PanelAnswer;
  /** The frames after the transformations, or undefined for a panel with no transformation that is on */
  readonly frames: readonly PanelFrame[] | undefined;
}

/**
 * This function applies the transformations of a panel to the series of its answer. The series of the answer are the
 * series of the frames after the transformations. A table draws the frames. A panel of logs, traces or a flame graph
 * keeps its answer.
 */
export const transformAnswer = (panel: Pick<DashboardPanel, "transformations">, answer: PanelAnswer): TransformedAnswer => {
  const steps = (panel.transformations ?? []).filter((step) => step.disabled !== true);
  if (steps.length === 0 || answer.kind !== "series") return { answer, frames: undefined };
  const frames = transformFrames(seriesToFrames(answer.result.series), steps);
  return { answer: { kind: "series", result: { ...answer.result, series: framesToSeries(frames) } }, frames };
};
