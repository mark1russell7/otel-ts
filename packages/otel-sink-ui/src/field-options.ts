/**
 * The field options of a panel, as data, with no React and no browser API. The forms follow the JSON model of a panel
 * of a Grafana dashboard: `fieldConfig.defaults` has the unit, the decimals, the min and the max, the display name, the
 * text of no value, the color mode, the thresholds and the value mappings. `fieldConfig.overrides` changes some
 * options for the fields that agree with a matcher: a name, a regular expression or a field type. The options of a
 * panel also have its legend and its tooltip. The units of `PANEL_UNITS` write their text with
 * `@mark1russell7/quantity`. A color of a threshold step shows with its word: OK, Warning or Bad.
 */
import { BYTES_1000, BYTES_1024, convert, DURATION_MS, format, formatOnScale, quantity, type Scale } from "@mark1russell7/quantity";
import { arrayOf, booleanOf, fieldOf, isRecord, readArray, recordOf, textOf } from "@mark1russell7/optional/read";
import type { DashboardPanel } from "./dashboard.ts";
import { LEVELS, type Level } from "./panel-types.ts";
import { FIELD_CALCS, fieldDisplayName, type FieldCalc, type FrameField, type FrameFieldType, type FrameValue } from "./transformations.ts";

// ---------------------------------------------------------------------------------------------------------------------
// The units.

/** One unit of a panel. The id is the id of the unit of Grafana. The text of an amount comes from `@mark1russell7/quantity`, or from a plain number with a suffix. */
export interface PanelUnit {
  readonly id: string;
  readonly title: string;
  readonly group: "Misc" | "Time" | "Data" | "Rate" | "Percent";
  /** The unit of `@mark1russell7/quantity` of the values */
  readonly quantity?: string | undefined;
  /** The unit of the first step of the scale. A value converts to it first. */
  readonly to?: string | undefined;
  /** The scale of the text */
  readonly scale?: Scale | undefined;
  /** The factor of a percent before its text, for example 100 for a ratio from 0 to 1 */
  readonly factor?: number | undefined;
  /** The text after a plain number */
  readonly suffix?: string | undefined;
  /** True for a plain number with the prefixes k, M, B and T */
  readonly short?: boolean | undefined;
}

/**
 * The scale of a time from nanoseconds: `ns`, `µs`, then the steps of the scale `DURATION_MS`. This scale, `BITS_1000`
 * and the prefixes `SHORT` are local copies until `@mark1russell7/quantity` has them. The request is
 * https://github.com/metrograph-labs/systems/issues/799.
 */
const DURATION_NS: Scale = {
  steps: [{ unit: "ns", digits: 0 }, { unit: "us", digits: 2, significant: 2 }, ...DURATION_MS.steps],
  ...(DURATION_MS.compound === undefined ? {} : { compound: DURATION_MS.compound }),
};

/** The scale of bits with steps of 1000. It moves to `@mark1russell7/quantity` (https://github.com/metrograph-labs/systems/issues/799). */
const BITS_1000: Scale = { steps: [{ unit: "bit", digits: 0 }, { unit: "kbit", digits: 1 }, { unit: "Mbit", digits: 1 }, { unit: "Gbit", digits: 1 }, { unit: "Tbit", digits: 1 }] };

/** The units of the unit picker. Each id is the id of a unit of Grafana, so the JSON of a Grafana panel keeps its unit. */
export const PANEL_UNITS: readonly PanelUnit[] = [
  { id: "none", title: "Number", group: "Misc" },
  { id: "short", title: "Short (k, M, B)", group: "Misc", short: true },
  { id: "percent", title: "Percent (0 to 100)", group: "Percent", factor: 1 },
  { id: "percentunit", title: "Percent (0.0 to 1.0)", group: "Percent", factor: 100 },
  { id: "ns", title: "Nanoseconds", group: "Time", quantity: "ns", to: "ns", scale: DURATION_NS },
  { id: "µs", title: "Microseconds", group: "Time", quantity: "us", to: "ns", scale: DURATION_NS },
  { id: "ms", title: "Milliseconds", group: "Time", quantity: "ms", to: "ms", scale: DURATION_MS },
  { id: "s", title: "Seconds", group: "Time", quantity: "s", to: "ms", scale: DURATION_MS },
  { id: "m", title: "Minutes", group: "Time", quantity: "min", to: "ms", scale: DURATION_MS },
  { id: "h", title: "Hours", group: "Time", quantity: "h", to: "ms", scale: DURATION_MS },
  { id: "bytes", title: "Bytes (IEC, 1024)", group: "Data", quantity: "B", to: "B", scale: BYTES_1024 },
  { id: "decbytes", title: "Bytes (SI, 1000)", group: "Data", quantity: "B", to: "B", scale: BYTES_1000 },
  { id: "kbytes", title: "Kibibytes", group: "Data", quantity: "KiB", to: "B", scale: BYTES_1024 },
  { id: "decbits", title: "Bits (SI, 1000)", group: "Data", quantity: "bit", to: "bit", scale: BITS_1000 },
  { id: "reqps", title: "Requests per second", group: "Rate", suffix: " req/s" },
  { id: "ops", title: "Operations per second", group: "Rate", suffix: " ops/s" },
  { id: "reqpm", title: "Requests per minute", group: "Rate", suffix: " req/min" },
];

/** This function gives the unit of an id, or undefined for a unit that is not in `PANEL_UNITS`. */
export const panelUnit = (id: string): PanelUnit | undefined => PANEL_UNITS.find((unit) => unit.id === id);

/** The rule of a text of a number that is zero after the rounding, for example `0`, `0.00` or `0 ms` */
const ZERO = /^0(?:\.0*)?(?:\D|$)/;

/** This function puts a minus sign before the text of the size of a negative number. A size that rounds to zero gets no sign. */
const signed = (text: string, negative: boolean): string => (negative && !ZERO.test(text) ? `-${text}` : text);

/** This function writes a number with `digits` decimal places, or with a choice by its size when `digits` is undefined. */
const plain = (value: number, digits: number | undefined): string => {
  const size = Math.abs(value);
  const auto = size >= 100 ? 0 : size >= 1 ? 2 : 3;
  return signed(size.toLocaleString("en-US", digits === undefined ? { maximumFractionDigits: auto } : { minimumFractionDigits: digits, maximumFractionDigits: digits }), value < 0);
};

/** The prefixes of the unit `short`. They move to `@mark1russell7/quantity` (https://github.com/metrograph-labs/systems/issues/799). */
const SHORT = [
  [1e12, "T"],
  [1e9, "B"],
  [1e6, "M"],
  [1e3, "k"],
] as const;

/** This function gives the scale of a unit with `digits` decimal places at each step. */
const withDigits = (scale: Scale, digits: number): Scale => ({ ...scale, steps: scale.steps.map((step) => ({ unit: step.unit, digits, fixed: true })) });

/** The most decimals of a field */
export const DECIMALS_MAX = 10;

/**
 * This function writes a number with a unit of `PANEL_UNITS` and the decimals of the field. It gives undefined for a
 * unit that is not in the list: the draw then writes the number with the unit of Grafana. With no unit, the unit is
 * `short`.
 */
export const formatPanelUnit = (value: number, unitId: string | undefined, decimals?: number): string | undefined => {
  const unit = panelUnit(unitId === undefined || unitId === "" ? "short" : unitId);
  if (unit === undefined) return undefined;
  if (!Number.isFinite(value)) return String(value);
  const digits = decimals === undefined ? undefined : Math.min(DECIMALS_MAX, Math.max(0, Math.round(decimals)));
  if (unit.quantity !== undefined && unit.scale !== undefined && unit.to !== undefined) {
    const scale = digits === undefined ? unit.scale : withDigits(unit.scale, digits);
    const amount = unit.quantity === unit.to ? quantity(value, unit.to) : convert(quantity(value, unit.quantity), unit.to);
    // A scale reads sizes, so a negative amount shows as its size with a minus sign.
    return signed(formatOnScale(quantity(Math.abs(amount.value), unit.to), scale), amount.value < 0);
  }
  if (unit.factor !== undefined) {
    const size = Math.abs(value * unit.factor);
    return signed(format(quantity(size, "%"), { digits: digits ?? (size >= 100 ? 0 : 1) }), value < 0);
  }
  if (unit.short === true) {
    const found = SHORT.find(([size]) => Math.abs(value) >= size);
    return found === undefined ? plain(value, digits) : `${plain(value / found[0], digits ?? 1)}${found[1]}`;
  }
  return `${plain(value, digits)}${unit.suffix ?? ""}`;
};

// ---------------------------------------------------------------------------------------------------------------------
// The options of a field.

/** One step of the thresholds: the color of the values from `value` up. The first step has the value null: it starts at minus infinity. */
export interface ThresholdStep {
  readonly value: number | null;
  /** A color of Grafana, for example `green`, `red` or `#ff9830` */
  readonly color: string;
}

/** The thresholds of a field. In the mode `percentage`, a step value is a percent of the scale from the min to the max. */
export interface Thresholds {
  readonly mode: "absolute" | "percentage";
  readonly steps: readonly ThresholdStep[];
}

/** The result of a value mapping: a text and a color, each optional */
export interface MappingResult {
  readonly text?: string | undefined;
  readonly color?: string | undefined;
}

/** The special values of a value mapping */
export const SPECIAL_MATCHES = ["null", "nan", "null+nan", "true", "false", "empty"] as const;

/** One special value of a value mapping */
export type SpecialMatch = (typeof SPECIAL_MATCHES)[number];

/** One value mapping of Grafana: a value, a range, a regular expression or a special value gives a text and a color. */
export type ValueMapping =
  | { readonly type: "value"; readonly options: Readonly<Record<string, MappingResult>> }
  | { readonly type: "range"; readonly options: { readonly from: number | null; readonly to: number | null; readonly result: MappingResult } }
  | { readonly type: "regex"; readonly options: { readonly pattern: string; readonly result: MappingResult } }
  | { readonly type: "special"; readonly options: { readonly match: SpecialMatch; readonly result: MappingResult } };

/** The color modes of a field: one color, the color of the thresholds, or a color of the palette for each series */
export const COLOR_MODES = ["fixed", "thresholds", "palette-classic"] as const;

/** One color mode */
export type ColorMode = (typeof COLOR_MODES)[number];

/** The options of a field, or the changes of an override */
export interface FieldOptions {
  readonly unit?: string | undefined;
  readonly decimals?: number | undefined;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  /** The name of the field in the panel */
  readonly displayName?: string | undefined;
  /** The text of a field with no value */
  readonly noValue?: string | undefined;
  readonly color?: { readonly mode: ColorMode; readonly fixedColor?: string | undefined } | undefined;
  readonly thresholds?: Thresholds | undefined;
  readonly mappings?: readonly ValueMapping[] | undefined;
}

/** The names of the options of a field, as the ids of the properties of an override */
export const FIELD_OPTION_IDS = ["unit", "decimals", "min", "max", "displayName", "noValue", "color", "thresholds", "mappings"] as const;

/** One id of `FIELD_OPTION_IDS` */
export type FieldOptionId = (typeof FIELD_OPTION_IDS)[number];

/** The matchers of an override */
export const MATCHER_IDS = ["byName", "byRegexp", "byType"] as const;

/** The matcher of an override: the name of a field, a regular expression of the names, or a field type */
export interface OverrideMatcher {
  readonly id: (typeof MATCHER_IDS)[number];
  readonly options: string;
}

/** One override: the properties that change for the fields of its matcher */
export interface FieldOverride {
  readonly matcher: OverrideMatcher;
  readonly properties: readonly { readonly id: FieldOptionId; readonly value: unknown }[];
}

/** The field config of a panel: the defaults, and the overrides in order. A later override wins. */
export interface FieldConfig {
  readonly defaults: FieldOptions;
  readonly overrides: readonly FieldOverride[];
}

/** The field config of a panel with no options */
export const EMPTY_FIELD_CONFIG: FieldConfig = { defaults: {}, overrides: [] };

/** The thresholds of a new panel: green, and red from 80 */
export const NEW_THRESHOLDS: Thresholds = { mode: "absolute", steps: [{ value: null, color: "green" }, { value: 80, color: "red" }] };

/** The color of each status level. A legacy threshold with a level gets this color. */
export const LEVEL_COLORS: Readonly<Record<Level, string>> = { ok: "green", warn: "orange", bad: "red" };

/** This function gives the status level of a color of Grafana, for the word next to a color: green is OK, yellow and orange are Warning, red is Bad. */
export const levelOfColor = (color: string | undefined): Level | undefined => {
  const name = (color ?? "").toLowerCase();
  if (/green$/.test(name)) return "ok";
  if (/(yellow|orange)$/.test(name)) return "warn";
  if (/red$/.test(name)) return "bad";
  return undefined;
};

// ---------------------------------------------------------------------------------------------------------------------
// The readers.

const finite = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const isLevel = (value: unknown): value is Level => (LEVELS as readonly unknown[]).includes(value);
const readResult = (value: unknown): MappingResult => {
  const text = textOf(value, "text");
  const color = textOf(value, "color");
  return { ...(text === undefined ? {} : { text }), ...(color === undefined || color === "" ? {} : { color }) };
};

/**
 * This function reads thresholds. It reads the form of Grafana `{ mode, steps: [{ value, color }] }`, and the list of
 * the first dashboards `[{ value, level }]`. The steps are in the order of their values, and the first step has the
 * value null.
 */
export const readThresholds = (value: unknown): Thresholds | undefined => {
  if (Array.isArray(value)) {
    const steps = value.flatMap((item): ThresholdStep[] => {
      const at = finite(fieldOf(item, "value"));
      const level = fieldOf(item, "level");
      return at === undefined || !isLevel(level) ? [] : [{ value: at, color: LEVEL_COLORS[level] }];
    });
    return steps.length === 0 ? undefined : sortSteps({ mode: "absolute", steps: [{ value: null, color: LEVEL_COLORS.ok }, ...steps] });
  }
  if (!isRecord(value)) return undefined;
  const steps = [
    ...(arrayOf(value, "steps", (item): ThresholdStep | undefined => {
      const color = textOf(item, "color");
      const at = fieldOf(item, "value");
      if (color === undefined || color === "") return undefined;
      if (at === null || at === undefined || at === -Infinity) return { value: null, color };
      const number = finite(at);
      return number === undefined ? undefined : { value: number, color };
    }) ?? []),
  ];
  if (steps.length === 0) return undefined;
  return sortSteps({ mode: fieldOf(value, "mode") === "percentage" ? "percentage" : "absolute", steps });
};

/** This function puts the steps in the order of their values. The first step gets the value null, so each value has a color. */
const sortSteps = (thresholds: Thresholds): Thresholds => {
  const sorted = [...thresholds.steps].sort((a, b) => (a.value ?? -Infinity) - (b.value ?? -Infinity));
  const [first, ...rest] = sorted;
  if (first === undefined) return thresholds;
  return { mode: thresholds.mode, steps: [{ value: null, color: first.color }, ...rest.filter((s) => s.value !== null)] };
};

/** This function reads one value mapping of Grafana, or a value name of the first dashboards `{ value, text, level }`. */
const readMapping = (item: unknown): ValueMapping | undefined => {
  const type = fieldOf(item, "type");
  const options = fieldOf(item, "options");
  if (type === undefined && fieldOf(item, "value") !== undefined) {
    const value = fieldOf(item, "value");
    const text = textOf(item, "text");
    const level = fieldOf(item, "level");
    if ((typeof value !== "number" && typeof value !== "string") || text === undefined) return undefined;
    return { type: "value", options: { [String(value)]: { text, ...(isLevel(level) ? { color: LEVEL_COLORS[level] } : {}) } } };
  }
  if (type === "value" && isRecord(options)) return { type, options: Object.fromEntries(Object.entries(options).map(([key, result]) => [key, readResult(result)])) };
  if (type === "range") {
    const from = finite(fieldOf(options, "from")) ?? null;
    const to = finite(fieldOf(options, "to")) ?? null;
    return from === null && to === null ? undefined : { type, options: { from, to, result: readResult(fieldOf(options, "result")) } };
  }
  if (type === "regex") {
    const pattern = textOf(options, "pattern");
    return pattern === undefined || pattern === "" ? undefined : { type, options: { pattern, result: readResult(fieldOf(options, "result")) } };
  }
  if (type === "special") {
    const match = fieldOf(options, "match");
    return (SPECIAL_MATCHES as readonly unknown[]).includes(match) ? { type, options: { match: match as SpecialMatch, result: readResult(fieldOf(options, "result")) } } : undefined;
  }
  return undefined;
};

/** This function reads a list of value mappings. It skips each mapping that it cannot read. */
export const readMappings = (value: unknown): ValueMapping[] | undefined => {
  const list = readArray(value, readMapping);
  return list === undefined || list.length === 0 ? undefined : [...list];
};

/** This function reads the value of one option of a field, or gives undefined for a bad value. */
const readOption = (id: FieldOptionId, value: unknown): unknown => {
  switch (id) {
    case "unit":
    case "displayName":
    case "noValue":
      return typeof value === "string" && value !== "" ? value : undefined;
    case "decimals": {
      const n = finite(value);
      return n === undefined ? undefined : Math.min(DECIMALS_MAX, Math.max(0, Math.round(n)));
    }
    case "min":
    case "max":
      return finite(value);
    case "color": {
      const mode = fieldOf(value, "mode");
      const fixedColor = textOf(value, "fixedColor");
      return (COLOR_MODES as readonly unknown[]).includes(mode) ? { mode, ...(fixedColor === undefined || fixedColor === "" ? {} : { fixedColor }) } : undefined;
    }
    case "thresholds":
      return readThresholds(value);
    case "mappings":
      return readMappings(value);
  }
};

/** This function reads the options of a field. It keeps each option that it can read. */
export const readFieldOptions = (value: unknown): FieldOptions =>
  Object.fromEntries(FIELD_OPTION_IDS.flatMap((id) => {
    const read = readOption(id, fieldOf(value, id));
    return read === undefined ? [] : [[id, read]];
  })) as FieldOptions;

/** This function reads one override. It skips an override with no matcher, and each property that it cannot read. */
const readOverride = (value: unknown): FieldOverride | undefined => {
  const matcher = fieldOf(value, "matcher");
  const id = fieldOf(matcher, "id");
  const options = textOf(matcher, "options");
  if (!(MATCHER_IDS as readonly unknown[]).includes(id) || options === undefined || options === "") return undefined;
  const properties = [
    ...(arrayOf(value, "properties", (item) => {
      const key = fieldOf(item, "id");
      if (!(FIELD_OPTION_IDS as readonly unknown[]).includes(key)) return undefined;
      const read = readOption(key as FieldOptionId, fieldOf(item, "value"));
      return read === undefined ? undefined : { id: key as FieldOptionId, value: read };
    }) ?? []),
  ];
  return { matcher: { id: id as OverrideMatcher["id"], options }, properties };
};

/**
 * This function reads the field config of a panel. The options of the first dashboards (`options.unit`, `options.min`,
 * `options.max`, `options.thresholds` and `options.mappings`) give the defaults that `fieldConfig.defaults` does not have.
 */
export const fieldConfigOf = (panel: Pick<DashboardPanel, "options"> & { readonly fieldConfig?: unknown }): FieldConfig => {
  const raw = panel.fieldConfig;
  const defaults = readFieldOptions(fieldOf(raw, "defaults"));
  const legacy = readFieldOptions({ unit: panel.options["unit"], min: panel.options["min"], max: panel.options["max"], thresholds: panel.options["thresholds"], mappings: panel.options["mappings"] });
  const overrides = [...(readArray(fieldOf(raw, "overrides"), readOverride) ?? [])];
  return { defaults: { ...legacy, ...defaults }, overrides };
};

// ---------------------------------------------------------------------------------------------------------------------
// The options of one field, and the display of one value.

/** This function tells if a regular expression agrees with a text. A pattern that does not compile agrees with nothing. */
const matches = (pattern: string, text: string): boolean => {
  try {
    return new RegExp(pattern).test(text);
  } catch {
    return false;
  }
};

/** The facts of a field that a matcher reads */
export type FieldFacts = Pick<FrameField, "name" | "labels"> & { readonly type: FrameFieldType };

/** This function tells if an override applies to a field. A name matcher agrees with the name or with the display name of the field. */
export const overrideApplies = (matcher: OverrideMatcher, field: FieldFacts): boolean => {
  const names = [field.name, fieldDisplayName(field)];
  if (matcher.id === "byName") return names.includes(matcher.options);
  if (matcher.id === "byRegexp") return names.some((name) => matches(matcher.options, name));
  return field.type === matcher.options;
};

/** This function gives the options of one field: the defaults of the panel, then each override that applies, in order. */
export const optionsFor = (config: FieldConfig, field: FieldFacts): FieldOptions => {
  let options: FieldOptions = { ...config.defaults };
  for (const override of config.overrides) {
    if (!overrideApplies(override.matcher, field)) continue;
    options = { ...options, ...Object.fromEntries(override.properties.map((p) => [p.id, p.value])) };
  }
  return options;
};

/** This function gives the step of the thresholds of a value. The mode `percentage` places the value between `min` and `max` first. */
export const thresholdStep = (value: number, thresholds: Thresholds, min = 0, max = 100): ThresholdStep | undefined => {
  const at = thresholds.mode === "percentage" ? (max === min ? 0 : ((value - min) / (max - min)) * 100) : value;
  let found: ThresholdStep | undefined;
  for (const step of thresholds.steps) if (step.value === null || at >= step.value) found = step;
  return found;
};

/** This function gives the value mapping result of a value, or undefined. The first mapping that applies wins. */
export const mappingFor = (value: FrameValue, mappings: readonly ValueMapping[]): MappingResult | undefined => {
  for (const mapping of mappings) {
    if (mapping.type === "special") {
      const { match, result } = mapping.options;
      const nan = typeof value === "number" && Number.isNaN(value);
      const hit =
        match === "null" ? value === null : match === "nan" ? nan : match === "null+nan" ? value === null || nan : match === "empty" ? value === "" : value === (match === "true");
      if (hit) return result;
      continue;
    }
    if (value === null) continue;
    if (mapping.type === "value") {
      const result = mapping.options[String(value)];
      if (result !== undefined) return result;
    } else if (mapping.type === "regex") {
      if (matches(mapping.options.pattern, String(value))) return mapping.options.result;
    } else if (typeof value === "number") {
      const { from, to, result } = mapping.options;
      if ((from === null || value >= from) && (to === null || value <= to)) return result;
    }
  }
  return undefined;
};

/** The text and the color of one value of a field */
export interface ValueDisplay {
  readonly text: string;
  /** A color of Grafana, or undefined for the color of the series or of the text */
  readonly color: string | undefined;
  /** The word of the status level of the color, when the color is from the thresholds or from a mapping */
  readonly level: Level | undefined;
  /** True when a value mapping gave the text */
  readonly mapped: boolean;
}

/**
 * This function gives the text and the color of one value with the options of its field. A value mapping comes first,
 * then the unit and the decimals. The color comes from the mapping, else from the color mode. `range` gives the min
 * and the max of the data for the percentage thresholds when the options have none. `unitText` writes a number for a
 * unit that is not in `PANEL_UNITS`.
 */
export const displayValue = (
  value: FrameValue,
  options: FieldOptions,
  unitText: (value: number, unit: string, decimals: number | undefined) => string = (v) => String(v),
  range?: { readonly min: number; readonly max: number },
): ValueDisplay => {
  const numeric = typeof value === "number" && Number.isFinite(value) ? value : undefined;
  const thresholds = options.thresholds;
  const mode = options.color?.mode ?? (thresholds === undefined ? "palette-classic" : "thresholds");
  const write = (n: number): string => formatPanelUnit(n, options.unit, options.decimals) ?? unitText(n, options.unit ?? "", options.decimals);
  const colorOf = (): string | undefined => {
    if (mode === "fixed") return options.color?.fixedColor;
    if (mode === "thresholds" && thresholds !== undefined && numeric !== undefined) return thresholdStep(numeric, thresholds, options.min ?? range?.min ?? 0, options.max ?? range?.max ?? 100)?.color;
    return undefined;
  };
  const mapping = mappingFor(value, options.mappings ?? []);
  if (mapping !== undefined) {
    const color = mapping.color ?? colorOf();
    const text = mapping.text ?? (numeric === undefined ? String(value ?? options.noValue ?? "No data") : write(numeric));
    return { text, color, level: levelOfColor(color), mapped: true };
  }
  if (value === null || (typeof value === "number" && !Number.isFinite(value))) return { text: options.noValue ?? "No data", color: undefined, level: undefined, mapped: false };
  if (numeric === undefined) return { text: String(value), color: mode === "fixed" ? options.color?.fixedColor : undefined, level: undefined, mapped: false };
  const color = colorOf();
  return { text: write(numeric), color, level: mode === "thresholds" ? levelOfColor(color) : undefined, mapped: false };
};

// ---------------------------------------------------------------------------------------------------------------------
// The legend and the tooltip.

/** The legend of a panel, in the form of Grafana */
export interface LegendOptions {
  readonly showLegend: boolean;
  readonly displayMode: "list" | "table";
  readonly placement: "bottom" | "right";
  /** The calculations of each series that the legend shows */
  readonly calcs: readonly FieldCalc[];
}

/** The tooltip of a panel, in the form of Grafana */
export interface TooltipOptions {
  /** `multi`: each series at the time of the pointer. `single`: the series nearest to the pointer. `none`: no tooltip. */
  readonly mode: "single" | "multi" | "none";
  readonly sort: "none" | "asc" | "desc";
}

/** The legend of a panel with no legend options */
export const DEFAULT_LEGEND: LegendOptions = { showLegend: true, displayMode: "list", placement: "bottom", calcs: [] };

/** The tooltip of a panel with no tooltip options */
export const DEFAULT_TOOLTIP: TooltipOptions = { mode: "single", sort: "none" };

const pickOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => ((allowed as readonly unknown[]).includes(value) ? (value as T) : fallback);

/** This function reads the legend options of a panel, with the default of each missing option. The mode `hidden` of Grafana hides the legend. */
export const legendOf = (options: Readonly<Record<string, unknown>>): LegendOptions => {
  const raw = options["legend"];
  if (!isRecord(raw)) return DEFAULT_LEGEND;
  const hidden = fieldOf(raw, "displayMode") === "hidden";
  return {
    showLegend: !hidden && booleanOf(raw, "showLegend") !== false,
    displayMode: pickOf(fieldOf(raw, "displayMode"), ["list", "table"], DEFAULT_LEGEND.displayMode),
    placement: pickOf(fieldOf(raw, "placement"), ["bottom", "right"], DEFAULT_LEGEND.placement),
    calcs: [...(readArray(fieldOf(raw, "calcs"), (v) => ((FIELD_CALCS as readonly unknown[]).includes(v) ? (v as FieldCalc) : undefined)) ?? [])],
  };
};

/** This function reads the tooltip options of a panel, with the default of each missing option. */
export const tooltipOf = (options: Readonly<Record<string, unknown>>): TooltipOptions => {
  const raw = recordOf(options, "tooltip");
  if (raw === undefined) return DEFAULT_TOOLTIP;
  return { mode: pickOf(fieldOf(raw, "mode"), ["single", "multi", "none"], DEFAULT_TOOLTIP.mode), sort: pickOf(fieldOf(raw, "sort"), ["none", "asc", "desc"], DEFAULT_TOOLTIP.sort) };
};

/** This function puts the rows of a tooltip in the order of their values. A row with no value goes last. */
export const tooltipOrder = <T extends { readonly value: number | undefined }>(rows: readonly T[], sort: TooltipOptions["sort"]): T[] => {
  if (sort === "none") return [...rows];
  const sign = sort === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => (a.value === undefined ? 1 : b.value === undefined ? -1 : sign * (a.value - b.value)));
};

