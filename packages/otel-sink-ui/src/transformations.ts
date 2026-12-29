/**
 * The transformations of the data of a panel, as data, with no React and no browser API. A panel turns its answer into
 * frames. A frame is a table: a list of fields, and each field is a column of values. The panel applies its list of
 * transformations in order: reduce, filter by value, organize, group by, join, calculate a field, sort and limit. These
 * are transformations of the panel editor of Grafana, with the same ids. The options of each transformation have a
 * shape of this module. `readTransformations` reads this shape and also the option shapes of Grafana, so the JSON of a
 * Grafana panel keeps its transformations. A transformation with `disabled: true` stays in the list and changes
 * nothing. Each transformation gives new frames and does not change its input.
 *
 * The entry `./transformations` of the package has this module and its JSON Schema, for a host that draws its own panels.
 * Such a host can have its own names of series in its stored options, so `seriesName` of `FrameSettings` gives them.
 */
import { arrayOf, booleanOf, fieldOf, isRecord, readArray, readText, recordOf, textOf } from "@mark1russell7/optional/read";
import { mean, median, quantile } from "@mark1russell7/rigor-statistics";
import type { PanelAnswer } from "./dashboard.ts";
import type { SeriesRow } from "./model.ts";
import { panelSeriesName } from "./series-name.ts";

/** The type of the values of a field of a frame */
export type FrameFieldType = "time" | "number" | "string" | "boolean";

/** One value of a field of a frame. `null` is no value. */
export type FrameValue = number | string | boolean | null;

/** One field of a frame: a column of values of one type. The value field of a series has the labels of the series. */
export interface FrameField {
  readonly name: string;
  readonly type: FrameFieldType;
  readonly values: readonly FrameValue[];
  readonly labels?: Readonly<Record<string, string>> | undefined;
}

/** One frame: a table of fields */
export interface PanelFrame {
  readonly name: string;
  readonly fields: readonly FrameField[];
}

/** The calculations that reduce the values of a field to one value. Each id is the id of the reducer of Grafana. */
export const FIELD_CALCS = ["lastNotNull", "firstNotNull", "mean", "median", "p95", "max", "min", "sum", "count", "delta", "range"] as const;

/** One calculation of `FIELD_CALCS` */
export type FieldCalc = (typeof FIELD_CALCS)[number];

/** The name of each calculation, for the editor, the legend and the name of a new field */
export const CALC_TITLES: Readonly<Record<FieldCalc, string>> = {
  lastNotNull: "Last",
  firstNotNull: "First",
  mean: "Mean",
  median: "Median",
  p95: "95th percentile",
  max: "Max",
  min: "Min",
  sum: "Total",
  count: "Count",
  delta: "Change",
  range: "Range",
};

/** The comparisons of a condition of the transformation `filterByValue` */
export const FILTER_OPS = ["greater", "greaterOrEqual", "lower", "lowerOrEqual", "equal", "notEqual", "regex", "isNull", "isNotNull"] as const;

/** One comparison of `FILTER_OPS` */
export type FilterOp = (typeof FILTER_OPS)[number];

/** The operators of a calculated field in the mode `binary` */
export const BINARY_OPS = ["+", "-", "*", "/"] as const;

/** One operator of `BINARY_OPS` */
export type BinaryOp = (typeof BINARY_OPS)[number];

/** One condition of `filterByValue`: a field, a comparison and a value */
export interface FilterCondition {
  readonly field: string;
  readonly op: FilterOp;
  readonly value?: number | string | undefined;
}

/** The options of each transformation, by its id */
export interface TransformOptions {
  /** Each frame gives one row: its name, its labels as fields when `labels` is true, and one field for each calculation of its first number field. */
  readonly reduce: { readonly calcs: readonly FieldCalc[]; readonly labels?: boolean | undefined };
  /** The rows that agree with the conditions stay (`include`) or go (`exclude`). The match `all` needs each condition, and `any` needs one. */
  readonly filterByValue: { readonly type: "include" | "exclude"; readonly match: "any" | "all"; readonly conditions: readonly FilterCondition[] };
  /** The fields of `exclude` go, the fields of `rename` get a new name, and the fields of `order` come first, in that order. */
  readonly organize: { readonly exclude: readonly string[]; readonly rename: Readonly<Record<string, string>>; readonly order: readonly string[] };
  /** One row for each group of equal values of the fields of `by`, with each field of `aggregate` reduced by its calculation */
  readonly groupBy: { readonly by: readonly string[]; readonly aggregate: readonly { readonly field: string; readonly calc: FieldCalc }[] };
  /** One frame of all frames, with one row for each value of the field `field`. With no field, the key is the time field. */
  readonly joinByField: { readonly field?: string | undefined; readonly mode: "outer" | "inner" };
  /** A new field: two fields or a field and a number (`binary`), or a calculation over the number fields of each row (`row`) */
  readonly calculateField:
    | { readonly mode: "binary"; readonly left: string; readonly op: BinaryOp; readonly right: string | number; readonly alias?: string | undefined; readonly replace?: boolean | undefined }
    | { readonly mode: "row"; readonly calc: FieldCalc; readonly fields?: readonly string[] | undefined; readonly alias?: string | undefined; readonly replace?: boolean | undefined };
  /** The rows in the order of one field: the smallest first, or the largest first with `desc` */
  readonly sortBy: { readonly field: string; readonly desc?: boolean | undefined };
  /** Only the first rows of each frame */
  readonly limit: { readonly count: number };
}

/** The ids of the transformations, in the order of the list "Add a transformation" */
export const TRANSFORM_IDS = ["reduce", "filterByValue", "organize", "groupBy", "joinByField", "calculateField", "sortBy", "limit"] as const;

/** One id of `TRANSFORM_IDS` */
export type TransformId = (typeof TRANSFORM_IDS)[number];

/** One transformation of a panel, as data */
export type Transformation = { [K in TransformId]: { readonly id: K; readonly options: TransformOptions[K]; readonly disabled?: boolean | undefined } }[TransformId];

/** The name and the use of each transformation, for the editor */
export const TRANSFORM_TITLES: Readonly<Record<TransformId, { readonly title: string; readonly hint: string }>> = {
  reduce: { title: "Reduce", hint: "One row for each series, with the calculations of its values" },
  filterByValue: { title: "Filter by value", hint: "Keep or drop the rows that agree with conditions" },
  organize: { title: "Organize fields", hint: "Hide, rename and order the fields" },
  groupBy: { title: "Group by", hint: "One row for each group of equal values, with calculations of the other fields" },
  joinByField: { title: "Join by field", hint: "One table of all series, with one row for each time or value" },
  calculateField: { title: "Add field from calculation", hint: "A new field from two fields, or from a calculation over each row" },
  sortBy: { title: "Sort by", hint: "The rows in the order of one field" },
  limit: { title: "Limit", hint: "Only the first rows" },
};

/** The options of a new transformation of each id */
export const NEW_TRANSFORM: Readonly<Record<TransformId, Transformation>> = {
  reduce: { id: "reduce", options: { calcs: ["lastNotNull", "mean", "max"], labels: true } },
  filterByValue: { id: "filterByValue", options: { type: "include", match: "any", conditions: [{ field: "Value", op: "greater", value: 0 }] } },
  organize: { id: "organize", options: { exclude: [], rename: {}, order: [] } },
  groupBy: { id: "groupBy", options: { by: ["Field"], aggregate: [{ field: "Last", calc: "sum" }] } },
  joinByField: { id: "joinByField", options: { mode: "outer" } },
  calculateField: { id: "calculateField", options: { mode: "row", calc: "sum", alias: "Total" } },
  sortBy: { id: "sortBy", options: { field: "Value", desc: true } },
  limit: { id: "limit", options: { count: 10 } },
};

/** The most transformations of one panel. The reader skips the transformations after it. */
export const TRANSFORMS_MAX = 20;

/** The most rows of the result of `limit` */
export const LIMIT_MAX = 10_000;

// ---------------------------------------------------------------------------------------------------------------------
// The frames of the data of a panel.

/** The settings of the names of the frames */
export interface FrameSettings {
  /** The name of a series from its labels. The options of a transformation name a series by it. Default: `panelSeriesName`. */
  readonly seriesName?: ((labels: Readonly<Record<string, string>>) => string) | undefined;
}

/** This function gives the name of a field in a table: the name of the series of a value field with labels, else its name. */
export const fieldDisplayName = (field: Pick<FrameField, "name" | "labels">, { seriesName = panelSeriesName }: FrameSettings = {}): string =>
  field.labels !== undefined && Object.keys(field.labels).length > 0 ? seriesName(field.labels) : field.name;

/** This function gives the frames of series: one frame for each series, with the fields `Time` and `Value`. The value field has the labels. */
export const seriesToFrames = (series: readonly SeriesRow[], { seriesName = panelSeriesName }: FrameSettings = {}): PanelFrame[] =>
  series.map((one) => ({
    name: seriesName(one.labels),
    fields: [
      { name: "Time", type: "time", values: one.points.map((p) => p.timeMs) },
      { name: "Value", type: "number", values: one.points.map((p) => p.value), labels: one.labels },
    ],
  }));

/**
 * This function gives the frames of the data of a panel. Series give one frame for each series. Log records give one
 * frame with the fields `Time`, `Service`, `Severity` and `Line`. Traces give one frame with the fields `Time`,
 * `Service`, `Name`, `Duration`, `Spans`, `Errors` and `Trace`. A flame graph and no data give no frame.
 */
export const framesOfAnswer = (answer: PanelAnswer, settings: FrameSettings = {}): PanelFrame[] => {
  if (answer.kind === "series") return seriesToFrames(answer.result.series, settings);
  if (answer.kind === "logs") {
    const rows = answer.rows;
    return [
      {
        name: "Logs",
        fields: [
          { name: "Time", type: "time", values: rows.map((r) => r.timeMs) },
          { name: "Service", type: "string", values: rows.map((r) => r.service) },
          { name: "Severity", type: "number", values: rows.map((r) => r.severity) },
          { name: "Line", type: "string", values: rows.map((r) => r.body) },
        ],
      },
    ];
  }
  if (answer.kind === "traces") {
    const rows = answer.rows;
    return [
      {
        name: "Traces",
        fields: [
          { name: "Time", type: "time", values: rows.map((r) => r.startMs) },
          { name: "Service", type: "string", values: rows.map((r) => r.service) },
          { name: "Name", type: "string", values: rows.map((r) => r.name) },
          { name: "Duration", type: "number", values: rows.map((r) => r.durationMs) },
          { name: "Spans", type: "number", values: rows.map((r) => r.spans) },
          { name: "Errors", type: "number", values: rows.map((r) => r.failed) },
          { name: "Trace", type: "string", values: rows.map((r) => r.traceId) },
        ],
      },
    ];
  }
  return [];
};

/**
 * This function gives the series of frames, for a panel that draws series. Each number field of a frame with a time
 * field is one series. A field with labels keeps them, and another field gets its name as the label `__name__`. A
 * point with no time or no finite value is not in the series. A frame with no time field gives no series.
 */
export const framesToSeries = (frames: readonly PanelFrame[], settings: FrameSettings = {}): SeriesRow[] =>
  frames.flatMap((frame) => {
    const time = frame.fields.find((f) => f.type === "time");
    if (time === undefined) return [];
    return frame.fields
      .filter((f) => f.type === "number")
      .map((field) => ({
        labels: field.labels !== undefined && Object.keys(field.labels).length > 0 && field.name === "Value" ? field.labels : { __name__: fieldDisplayName(field, settings) },
        points: time.values.flatMap((t, row) => {
          const value = field.values[row];
          return typeof t === "number" && typeof value === "number" && Number.isFinite(value) ? [{ timeMs: t, value }] : [];
        }),
      }));
  });

// ---------------------------------------------------------------------------------------------------------------------
// The calculations.

/** This function gives the finite numbers of a list of values, in order. */
const numbersOf = (values: readonly FrameValue[]): number[] => values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));

/** This function reduces a list of values by one calculation. A list with no number gives null, except `count`: it counts the values that are not null. */
export const calcValues = (values: readonly FrameValue[], how: FieldCalc): number | null => {
  if (how === "count") return values.filter((v) => v !== null).length;
  const numbers = numbersOf(values);
  const first = numbers[0];
  const last = numbers.at(-1);
  if (first === undefined || last === undefined) return null;
  const max = (): number => numbers.reduce((a, b) => (b > a ? b : a), first);
  const min = (): number => numbers.reduce((a, b) => (b < a ? b : a), first);
  switch (how) {
    case "lastNotNull":
      return last;
    case "firstNotNull":
      return first;
    case "mean":
      return mean(numbers);
    case "median":
      return median(numbers);
    case "p95":
      return quantile(numbers, 0.95);
    case "max":
      return max();
    case "min":
      return min();
    case "sum":
      return numbers.reduce((a, b) => a + b, 0);
    case "delta":
      return last - first;
    case "range":
      return max() - min();
  }
};

// ---------------------------------------------------------------------------------------------------------------------
// The transformations.

/** This function gives the count of the rows of a frame: the length of its longest field. */
export const rowCount = (frame: PanelFrame): number => frame.fields.reduce((most, f) => Math.max(most, f.values.length), 0);

/** This function finds a field by its name, else by its display name. */
const fieldNamed = (frame: PanelFrame, name: string, settings: FrameSettings): FrameField | undefined =>
  frame.fields.find((f) => f.name === name) ?? frame.fields.find((f) => fieldDisplayName(f, settings) === name);

/** This function gives the frame with only the rows of `rows`, in that order. */
const pick = (frame: PanelFrame, rows: readonly number[]): PanelFrame => ({ ...frame, fields: frame.fields.map((f) => ({ ...f, values: rows.map((row) => f.values[row] ?? null) })) });

const reduceFrames = (frames: readonly PanelFrame[], options: TransformOptions["reduce"], settings: FrameSettings): PanelFrame[] => {
  if (frames.length === 0) return [];
  const rows = frames.map((frame) => {
    const value = frame.fields.find((f) => f.type === "number");
    return { name: value === undefined ? frame.name : fieldDisplayName(value, settings), labels: value?.labels ?? {}, values: value?.values ?? [] };
  });
  const keys = options.labels === true ? [...new Set(rows.flatMap((row) => Object.keys(row.labels).filter((key) => key !== "__name__")))].sort() : [];
  const fields: FrameField[] = [
    { name: "Field", type: "string", values: rows.map((row) => row.name) },
    ...keys.map((key): FrameField => ({ name: key, type: "string", values: rows.map((row) => row.labels[key] ?? null) })),
    ...options.calcs.map((how): FrameField => ({ name: CALC_TITLES[how], type: "number", values: rows.map((row) => calcValues(row.values, how)) })),
  ];
  return [{ name: "Reduced", fields }];
};

/** This function tells if one value agrees with one condition. A regular expression that does not compile agrees with no value. */
export const agrees = (value: FrameValue, condition: FilterCondition): boolean => {
  const { op } = condition;
  if (op === "isNull") return value === null;
  if (op === "isNotNull") return value !== null;
  if (value === null) return false;
  if (op === "regex") {
    try {
      return new RegExp(String(condition.value ?? "")).test(String(value));
    } catch {
      return false;
    }
  }
  const want = condition.value;
  const wantNumber = typeof want === "number" ? want : typeof want === "string" && want.trim() !== "" ? Number(want) : Number.NaN;
  if (typeof value === "number" && Number.isFinite(wantNumber)) {
    if (op === "greater") return value > wantNumber;
    if (op === "greaterOrEqual") return value >= wantNumber;
    if (op === "lower") return value < wantNumber;
    if (op === "lowerOrEqual") return value <= wantNumber;
    if (op === "equal") return value === wantNumber;
    return value !== wantNumber;
  }
  const text = String(value);
  const other = String(want ?? "");
  if (op === "equal") return text === other;
  if (op === "notEqual") return text !== other;
  if (op === "greater") return text > other;
  if (op === "greaterOrEqual") return text >= other;
  if (op === "lower") return text < other;
  return text <= other;
};

const filterFrames = (frames: readonly PanelFrame[], options: TransformOptions["filterByValue"], settings: FrameSettings): PanelFrame[] =>
  frames.map((frame) => {
    const tests = options.conditions.map((condition) => ({ condition, field: fieldNamed(frame, condition.field, settings) }));
    const rows: number[] = [];
    for (let row = 0; row < rowCount(frame); row += 1) {
      const results = tests.map(({ condition, field }) => field !== undefined && agrees(field.values[row] ?? null, condition));
      const match = options.match === "all" ? results.every(Boolean) : results.some(Boolean);
      if (match === (options.type === "include")) rows.push(row);
    }
    return pick(frame, rows);
  });

const organizeFrames = (frames: readonly PanelFrame[], options: TransformOptions["organize"], settings: FrameSettings): PanelFrame[] => {
  const exclude = new Set(options.exclude);
  const order = options.order;
  const rank = (field: FrameField): number => {
    const at = order.indexOf(field.name);
    const found = at < 0 ? order.indexOf(fieldDisplayName(field, settings)) : at;
    return found < 0 ? order.length : found;
  };
  return frames.map((frame) => {
    const kept = frame.fields.filter((f) => !exclude.has(f.name) && !exclude.has(fieldDisplayName(f, settings)));
    const sorted = kept
      .map((field, index) => ({ field, index, at: rank(field) }))
      .sort((a, b) => a.at - b.at || a.index - b.index)
      .map(({ field }) => field);
    return {
      ...frame,
      fields: sorted.map((field) => {
        const to = options.rename[field.name] ?? options.rename[fieldDisplayName(field, settings)];
        if (to === undefined || to === "") return field;
        const { labels: _labels, ...rest } = field;
        return { ...rest, name: to };
      }),
    };
  });
};

const groupFrames = (frames: readonly PanelFrame[], options: TransformOptions["groupBy"], settings: FrameSettings): PanelFrame[] =>
  frames.map((frame) => {
    const by = options.by.flatMap((name) => fieldNamed(frame, name, settings) ?? []);
    if (by.length !== options.by.length || by.length === 0) return frame;
    const groups = new Map<string, number[]>();
    for (let row = 0; row < rowCount(frame); row += 1) {
      const key = JSON.stringify(by.map((f) => f.values[row] ?? null));
      const rows = groups.get(key);
      if (rows === undefined) groups.set(key, [row]);
      else rows.push(row);
    }
    const lists = [...groups.values()];
    const fields: FrameField[] = [
      ...by.map((field): FrameField => ({ name: field.name, type: field.type, values: lists.map((rows) => field.values[rows[0] ?? 0] ?? null) })),
      ...options.aggregate.flatMap(({ field: name, calc: how }): FrameField[] => {
        const field = fieldNamed(frame, name, settings);
        if (field === undefined) return [];
        return [{ name: `${name} (${CALC_TITLES[how].toLowerCase()})`, type: "number", values: lists.map((rows) => calcValues(rows.map((row) => field.values[row] ?? null), how)) }];
      }),
    ];
    return { name: frame.name, fields };
  });

const joinFrames = (frames: readonly PanelFrame[], options: TransformOptions["joinByField"], settings: FrameSettings): PanelFrame[] => {
  if (frames.length <= 1) return [...frames];
  const keyOf = (frame: PanelFrame): FrameField | undefined => (options.field === undefined || options.field === "" ? frame.fields.find((f) => f.type === "time") : fieldNamed(frame, options.field, settings));
  const maps = frames.flatMap((frame) => {
    const key = keyOf(frame);
    if (key === undefined) return [];
    // The first row of each key value of the frame
    const rows = new Map<string, number>();
    key.values.forEach((value, row) => {
      const text = JSON.stringify(value);
      if (value !== null && !rows.has(text)) rows.set(text, row);
    });
    return [{ frame, key, rows }];
  });
  const first = maps[0];
  if (first === undefined) return [...frames];
  const order: { readonly text: string; readonly value: FrameValue }[] = [];
  const seen = new Set<string>();
  for (const { key } of maps) {
    for (const value of key.values) {
      const text = JSON.stringify(value);
      if (value === null || seen.has(text)) continue;
      seen.add(text);
      order.push({ text, value });
    }
  }
  const kept = options.mode === "inner" ? order.filter(({ text }) => maps.every(({ rows }) => rows.has(text))) : order;
  const sorted = first.key.type === "time" || first.key.type === "number" ? [...kept].sort((a, b) => Number(a.value) - Number(b.value)) : kept;
  const used = new Set<string>([first.key.name]);
  const fields: FrameField[] = [{ name: first.key.name, type: first.key.type, values: sorted.map(({ value }) => value) }];
  for (const { frame, key, rows } of maps) {
    for (const field of frame.fields) {
      if (field === key) continue;
      let name = fieldDisplayName(field, settings);
      if (used.has(name)) name = `${name} ${frame.name}`;
      for (let n = 2; used.has(name); n += 1) name = `${fieldDisplayName(field, settings)} (${n})`;
      used.add(name);
      fields.push({
        ...field,
        name,
        values: sorted.map(({ text }) => {
          const row = rows.get(text);
          return row === undefined ? null : (field.values[row] ?? null);
        }),
      });
    }
  }
  return [{ name: "Joined", fields }];
};

const binary = (a: FrameValue, op: BinaryOp, b: FrameValue): number | null => {
  if (typeof a !== "number" || typeof b !== "number") return null;
  if (op === "+") return a + b;
  if (op === "-") return a - b;
  if (op === "*") return a * b;
  return b === 0 ? null : a / b;
};

const calculateFrames = (frames: readonly PanelFrame[], options: TransformOptions["calculateField"], settings: FrameSettings): PanelFrame[] =>
  frames.map((frame) => {
    const count = rowCount(frame);
    let values: (number | null)[];
    let name: string;
    if (options.mode === "binary") {
      const left = fieldNamed(frame, options.left, settings);
      const right = typeof options.right === "number" ? undefined : fieldNamed(frame, options.right, settings);
      if (left === undefined || (typeof options.right !== "number" && right === undefined)) return frame;
      const constant = typeof options.right === "number" ? options.right : undefined;
      values = Array.from({ length: count }, (_, row) => binary(left.values[row] ?? null, options.op, constant ?? right?.values[row] ?? null));
      name = options.alias ?? `${options.left} ${options.op} ${options.right}`;
    } else {
      const chosen = options.fields === undefined || options.fields.length === 0 ? frame.fields.filter((f) => f.type === "number") : options.fields.flatMap((one) => fieldNamed(frame, one, settings) ?? []);
      values = Array.from({ length: count }, (_, row) => calcValues(chosen.map((f) => f.values[row] ?? null), options.calc));
      name = options.alias ?? CALC_TITLES[options.calc];
    }
    const added: FrameField = { name, type: "number", values };
    if (options.replace === true) return { ...frame, fields: [...frame.fields.filter((f) => f.type === "time"), added] };
    return { ...frame, fields: [...frame.fields, added] };
  });

/** This function compares two values for a sort: null last, numbers by size, other values by their text. */
const compare = (a: FrameValue, b: FrameValue): number => {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), "en");
};

const sortFrames = (frames: readonly PanelFrame[], options: TransformOptions["sortBy"], settings: FrameSettings): PanelFrame[] =>
  frames.map((frame) => {
    const field = fieldNamed(frame, options.field, settings);
    if (field === undefined) return frame;
    const rows = Array.from({ length: rowCount(frame) }, (_, row) => row);
    rows.sort((a, b) => {
      const x = field.values[a] ?? null;
      const y = field.values[b] ?? null;
      // A null value stays last in both orders.
      if (x === null || y === null) return compare(x, y) || a - b;
      return (options.desc === true ? compare(y, x) : compare(x, y)) || a - b;
    });
    return pick(frame, rows);
  });

const limitFrames = (frames: readonly PanelFrame[], options: TransformOptions["limit"]): PanelFrame[] => {
  const count = Math.min(LIMIT_MAX, Math.max(0, Math.floor(options.count)));
  return frames.map((frame) => pick(frame, Array.from({ length: Math.min(count, rowCount(frame)) }, (_, row) => row)));
};

/** This function applies one transformation to frames. A disabled transformation gives the frames as they are. */
export const applyTransformation = (frames: readonly PanelFrame[], step: Transformation, settings: FrameSettings = {}): PanelFrame[] => {
  if (step.disabled === true) return [...frames];
  switch (step.id) {
    case "reduce":
      return reduceFrames(frames, step.options, settings);
    case "filterByValue":
      return filterFrames(frames, step.options, settings);
    case "organize":
      return organizeFrames(frames, step.options, settings);
    case "groupBy":
      return groupFrames(frames, step.options, settings);
    case "joinByField":
      return joinFrames(frames, step.options, settings);
    case "calculateField":
      return calculateFrames(frames, step.options, settings);
    case "sortBy":
      return sortFrames(frames, step.options, settings);
    case "limit":
      return limitFrames(frames, step.options);
  }
};

/** This function applies the transformations of a panel in order. */
export const transformFrames = (frames: readonly PanelFrame[], steps: readonly Transformation[], settings: FrameSettings = {}): PanelFrame[] =>
  steps.reduce<PanelFrame[]>((current, step) => applyTransformation(current, step, settings), [...frames]);

// ---------------------------------------------------------------------------------------------------------------------
// The reader of the transformations of a panel.

const isCalc = (value: unknown): value is FieldCalc => (FIELD_CALCS as readonly unknown[]).includes(value);
const names = (value: unknown, key: string): string[] => [...(arrayOf(value, key, readText) ?? [])].filter((name) => name !== "");
/** This function gives the flag `key` of the options as the flag `to` when it is a boolean, so a read keeps the options as they are. */
const flag = (options: unknown, key: string, to: string = key): Readonly<Record<string, boolean>> => {
  const value = booleanOf(options, key);
  return value === undefined ? {} : { [to]: value };
};
const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => ((allowed as readonly unknown[]).includes(value) ? (value as T) : fallback);
const isFilterOp = (value: unknown): value is FilterOp => (FILTER_OPS as readonly unknown[]).includes(value);
const isBinaryOp = (value: unknown): value is BinaryOp => (BINARY_OPS as readonly unknown[]).includes(value);

/** The short ids of the calculations, in a panel with the shape of `TransformOptions`. The reducer `last` of Grafana can be an empty value, so its shape does not take them. */
const SHORT_CALCS: ReadonlyMap<unknown, FieldCalc> = new Map([["last", "lastNotNull"], ["first", "firstNotNull"]]);
/** The short ids of the comparisons, in a panel with the shape of `TransformOptions` */
const SHORT_OPS: ReadonlyMap<unknown, FilterOp> = new Map([["gt", "greater"], ["gte", "greaterOrEqual"], ["lt", "lower"], ["lte", "lowerOrEqual"], ["eq", "equal"], ["ne", "notEqual"], ["null", "isNull"], ["notNull", "isNotNull"]]);
const longCalc = (value: unknown): unknown => SHORT_CALCS.get(value) ?? value;

/** This function reads a list of calculation ids. It keeps the ids of `FIELD_CALCS` and adds a note for each other id. */
const calcsOf = (value: unknown, notes: string[]): FieldCalc[] =>
  (readArray(value, (item) => item) ?? []).flatMap((item) => {
    if (isCalc(item)) return [item];
    notes.push(`the calculation ${JSON.stringify(item)} is not in the list, so the reader skips it`);
    return [];
  });

/** This function reads one condition of `filterByValue`, or adds a note and gives undefined. */
const conditionOf = (field: string | undefined, op: unknown, value: unknown, notes: string[]): FilterCondition | undefined => {
  if (field === undefined || !isFilterOp(op)) {
    notes.push(`the condition ${JSON.stringify(op)} of the field ${JSON.stringify(field)} is not in the list, so the reader skips it`);
    return undefined;
  }
  return { field, op, ...(typeof value === "number" || typeof value === "string" ? { value } : {}) };
};

/**
 * This function reads an operand of a binary calculation of Grafana: a field name, a number, the form `{ fixed }` or
 * the form `{ matcher: { options } }`. Grafana keeps a number as a text, so a text of a finite number gives a number.
 */
const grafanaOperand = (value: unknown): string | number | undefined => {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  const text = readText(value) ?? textOf(value, "fixed") ?? textOf(fieldOf(value, "matcher"), "options");
  if (text === undefined) return undefined;
  const number = Number(text);
  return Number.isFinite(number) ? number : text;
};

/** The read of the options of one transformation: the transformation, or undefined, and a note for each part that the reader skipped or changed */
interface OptionsRead {
  readonly read: Transformation | undefined;
  readonly notes: readonly string[];
}

/**
 * This function reads the options of one transformation. It reads the shape of `TransformOptions` and the option shape
 * of Grafana. When a panel has the two shapes, the shape of `TransformOptions` comes first. The read is undefined for
 * options that the transformation cannot use.
 */
const readOptions = (id: TransformId, options: unknown): OptionsRead => {
  const notes: string[] = [];
  const done = (read: Transformation | undefined): OptionsRead => ({ read, notes });
  switch (id) {
    case "reduce": {
      // Grafana keeps the calculations in `reducers`, and the labels flag in `labelsToFields`.
      const mode = fieldOf(options, "mode");
      if (mode !== undefined && mode !== "seriesToRows") {
        notes.push(`the mode ${JSON.stringify(mode)} is not supported, only "seriesToRows"`);
        return done(undefined);
      }
      if (booleanOf(options, "includeTimeField") === true) notes.push("the option includeTimeField is not supported, so the reader skips it");
      const own = readArray(fieldOf(options, "calcs"), longCalc);
      const calcs = calcsOf(own ?? fieldOf(options, "reducers"), notes);
      return done(calcs.length === 0 ? undefined : { id, options: { calcs, ...flag(options, "labelsToFields", "labels"), ...flag(options, "labels") } });
    }
    case "filterByValue": {
      const own = arrayOf(options, "conditions", (item) => conditionOf(textOf(item, "field"), SHORT_OPS.get(fieldOf(item, "op")) ?? fieldOf(item, "op"), fieldOf(item, "value"), notes)) ?? [];
      // Grafana keeps the conditions in `filters`: a field name, and a matcher with its id and its options.
      const grafana =
        arrayOf(options, "filters", (item) => {
          const config = fieldOf(item, "config");
          return conditionOf(textOf(item, "fieldName"), fieldOf(config, "id"), fieldOf(fieldOf(config, "options"), "value"), notes);
        }) ?? [];
      const conditions = [...own, ...grafana];
      if (conditions.length === 0) return done(undefined);
      return done({ id, options: { type: oneOf(fieldOf(options, "type"), ["include", "exclude"], "include"), match: oneOf(fieldOf(options, "match"), ["any", "all"], "any"), conditions } });
    }
    case "organize": {
      // Grafana keeps the fields to hide in `excludeByName`, the new names in `renameByName` and the order in `indexByName`.
      const exclude = names(options, "exclude");
      for (const [name, hidden] of Object.entries(recordOf(options, "excludeByName") ?? {})) {
        if (hidden === true && name !== "" && !exclude.includes(name)) exclude.push(name);
        else if (typeof hidden !== "boolean") notes.push(`the value of ${JSON.stringify(name)} in excludeByName is not true or false, so the reader skips it`);
      }
      const rename: Record<string, string> = {};
      for (const [from, to] of Object.entries({ ...recordOf(options, "renameByName"), ...recordOf(options, "rename") })) {
        if (typeof to === "string") rename[from] = to;
        else notes.push(`the new name of ${JSON.stringify(from)} is not a text, so the reader skips it`);
      }
      const order = names(options, "order");
      const indexes = Object.entries(recordOf(options, "indexByName") ?? {}).flatMap(([name, at]) => {
        if (typeof at === "number" && Number.isFinite(at)) return [{ name, at }];
        notes.push(`the index of ${JSON.stringify(name)} in indexByName is not a number, so the reader skips it`);
        return [];
      });
      for (const { name } of indexes.sort((a, b) => a.at - b.at)) if (!order.includes(name)) order.push(name);
      if (Object.keys(recordOf(options, "includeByName") ?? {}).length > 0) notes.push("the option includeByName is not supported, so the reader skips it");
      return done({ id, options: { exclude, rename, order } });
    }
    case "groupBy": {
      const by = names(options, "by");
      const aggregate: { readonly field: string; readonly calc: FieldCalc }[] = [
        ...(arrayOf(options, "aggregate", (item) => {
          const field = textOf(item, "field");
          const calc = longCalc(fieldOf(item, "calc"));
          return field === undefined || !isCalc(calc) ? undefined : { field, calc };
        }) ?? []),
      ];
      // Grafana keeps one entry for each field in `fields`: the operation "groupby" or "aggregate", and the calculations
      // of "aggregate". An entry with no operation is a field that the result does not have.
      for (const [field, entry] of Object.entries(recordOf(options, "fields") ?? {})) {
        const operation = fieldOf(entry, "operation");
        if (operation === "groupby") by.push(field);
        else if (operation === "aggregate") for (const calc of calcsOf(fieldOf(entry, "aggregations"), notes)) aggregate.push({ field, calc });
        else if (operation !== null && operation !== undefined) notes.push(`the operation ${JSON.stringify(operation)} of the field ${JSON.stringify(field)} is not supported, so the reader skips it`);
      }
      return done(by.length === 0 ? undefined : { id, options: { by, aggregate } });
    }
    case "joinByField": {
      // Grafana names the key field `byField`.
      const field = textOf(options, "field") ?? textOf(options, "byField");
      const mode = fieldOf(options, "mode");
      if (mode !== undefined && mode !== "outer" && mode !== "inner") notes.push(`the mode ${JSON.stringify(mode)} is not supported, so the reader uses "outer"`);
      return done({ id, options: { mode: oneOf(mode, ["outer", "inner"], "outer"), ...(field === undefined ? {} : { field }) } });
    }
    case "calculateField": {
      // Grafana names the flag `replaceFields`, keeps the operands of the mode "binary" in `binary` and the calculation of
      // the mode "reduceRow" in `reduce`. With no mode, the mode of Grafana is "reduceRow".
      const alias = textOf(options, "alias");
      const common = { ...(alias === undefined ? {} : { alias }), ...flag(options, "replaceFields", "replace"), ...flag(options, "replace") };
      const mode = fieldOf(options, "mode");
      if (mode === "binary") {
        const binary = recordOf(options, "binary");
        const left = binary === undefined ? textOf(options, "left") : grafanaOperand(fieldOf(binary, "left"));
        const op = binary === undefined ? fieldOf(options, "op") : fieldOf(binary, "operator");
        const ownRight = fieldOf(options, "right");
        const right = binary !== undefined ? grafanaOperand(fieldOf(binary, "right")) : (typeof ownRight === "string" && ownRight !== "") || (typeof ownRight === "number" && Number.isFinite(ownRight)) ? ownRight : undefined;
        if (typeof left !== "string" || right === undefined || !isBinaryOp(op)) {
          notes.push("a binary calculation needs a left field, the operator +, -, * or /, and a right field or number");
          return done(undefined);
        }
        return done({ id, options: { mode: "binary", left, op, right, ...common } });
      }
      if (mode === undefined || mode === "row" || mode === "reduceRow") {
        const reduce = recordOf(options, "reduce");
        const calc = reduce === undefined ? longCalc(fieldOf(options, "calc")) : fieldOf(reduce, "reducer");
        const fields = reduce === undefined ? names(options, "fields") : names(reduce, "include");
        if (!isCalc(calc)) {
          notes.push(`the calculation ${JSON.stringify(calc)} is not in the list`);
          return done(undefined);
        }
        return done({ id, options: { mode: "row", calc, ...(fields.length === 0 ? {} : { fields }), ...common } });
      }
      notes.push(`the mode ${JSON.stringify(mode)} is not supported, only "binary" and "reduceRow"`);
      return done(undefined);
    }
    case "sortBy": {
      const field = textOf(options, "field");
      if (field !== undefined) return done({ id, options: { field, ...flag(options, "desc") } });
      // Grafana keeps a list of sort fields in `sort`. The transformation sorts by one field: the first.
      const sort =
        arrayOf(options, "sort", (item) => {
          const name = textOf(item, "field");
          return name === undefined ? undefined : { field: name, ...flag(item, "desc") };
        }) ?? [];
      if (sort.length > 1) notes.push(`the panel sorts by ${sort.length} fields, and the reader keeps only the first`);
      const first = sort[0];
      return done(first === undefined ? undefined : { id, options: first });
    }
    case "limit": {
      // Grafana names the count `limitField`, and it can keep the count as a text.
      const raw = fieldOf(options, "count") ?? fieldOf(options, "limitField");
      const count = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : Number.NaN;
      if (!Number.isFinite(count)) {
        notes.push(`the count ${JSON.stringify(raw)} is not a number`);
        return done(undefined);
      }
      return done({ id, options: { count: Math.min(LIMIT_MAX, Math.max(0, Math.floor(count))) } });
    }
  }
};

/** The old id of Grafana and the short id of the join, with the id of today */
const OLD_IDS: Readonly<Record<string, TransformId>> = { seriesToColumns: "joinByField", join: "joinByField" };

/** The read of the transformations of a panel: the transformations, and the problem of each part that the reader skipped */
export interface TransformationsRead {
  readonly transformations: readonly Transformation[];
  readonly problems: readonly string[];
}

/**
 * This function reads the transformations of a panel from a value, for example the field `transformations` of a panel
 * of a Grafana dashboard. It reads the option shapes of this module and of Grafana (for example `reducers` of reduce,
 * `excludeByName` of organize, `sort` of sortBy, `limitField` of limit and `byField` of joinByField). It also reads the
 * short ids of a panel of this shape: `join`, `last`, `first` and the comparisons such as `gt`. It skips a
 * transformation with an unknown id or with options that it cannot use. It gives the problem of each skipped or
 * changed part, for example a calculation of Grafana that `FIELD_CALCS` does not have.
 */
export const readTransformations = (value: unknown): TransformationsRead => {
  if (value === undefined) return { transformations: [], problems: [] };
  if (!Array.isArray(value)) return { transformations: [], problems: ["the transformations are not a list"] };
  const problems: string[] = [];
  if (value.length > TRANSFORMS_MAX) problems.push(`the panel has ${value.length} transformations, and the reader keeps the first ${TRANSFORMS_MAX}`);
  const transformations = value.slice(0, TRANSFORMS_MAX).flatMap((item: unknown, index): Transformation[] => {
    const raw = fieldOf(item, "id");
    const id = typeof raw === "string" && Object.hasOwn(OLD_IDS, raw) ? OLD_IDS[raw] : raw;
    if (!isRecord(item) || !(TRANSFORM_IDS as readonly unknown[]).includes(id)) {
      problems.push(`transformation ${index + 1} has the id ${JSON.stringify(raw)}, which is not in the list`);
      return [];
    }
    const { read, notes } = readOptions(id as TransformId, fieldOf(item, "options"));
    for (const note of notes) problems.push(`transformation ${index + 1} (${String(id)}): ${note}`);
    if (read === undefined) {
      problems.push(`transformation ${index + 1} (${String(id)}) has options that it cannot use`);
      return [];
    }
    return [booleanOf(item, "disabled") === true ? { ...read, disabled: true } : read];
  });
  return { transformations, problems };
};
