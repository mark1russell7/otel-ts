/**
 * The transformations of the data of a panel, as data, with no React and no browser API. A panel turns its answer into
 * frames. A frame is a table: a list of fields, and each field is a column of values. The panel applies its list of
 * transformations in order: reduce, filter by value, organize, group by, join, calculate a field, sort and limit. These
 * are the transformations of the panel editor of Grafana, with the same ids. A transformation with `disabled: true`
 * stays in the list and changes nothing. Each transformation gives new frames and does not change its input.
 */
import { arrayOf, booleanOf, fieldOf, isRecord, numberOf, readArray, readText, recordOf, textOf } from "@mark1russell7/optional/read";
import { mean, median, quantile } from "@mark1russell7/rigor-statistics";
import type { PanelAnswer } from "./dashboard.ts";
import type { SeriesRow } from "./model.ts";
import { panelSeriesName } from "./panel-data.ts";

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
  readonly join: { readonly field?: string | undefined; readonly mode: "outer" | "inner" };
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
export const TRANSFORM_IDS = ["reduce", "filterByValue", "organize", "groupBy", "join", "calculateField", "sortBy", "limit"] as const;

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
  join: { title: "Join by field", hint: "One table of all series, with one row for each time or value" },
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
  join: { id: "join", options: { mode: "outer" } },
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

/** This function gives the name of a field in a table: the name of the series of a value field with labels, else its name. */
export const fieldDisplayName = (field: Pick<FrameField, "name" | "labels">): string =>
  field.labels !== undefined && Object.keys(field.labels).length > 0 ? panelSeriesName(field.labels) : field.name;

/** This function gives the frames of series: one frame for each series, with the fields `Time` and `Value`. The value field has the labels. */
export const seriesToFrames = (series: readonly SeriesRow[]): PanelFrame[] =>
  series.map((one) => ({
    name: panelSeriesName(one.labels),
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
export const framesOfAnswer = (answer: PanelAnswer): PanelFrame[] => {
  if (answer.kind === "series") return seriesToFrames(answer.result.series);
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
export const framesToSeries = (frames: readonly PanelFrame[]): SeriesRow[] =>
  frames.flatMap((frame) => {
    const time = frame.fields.find((f) => f.type === "time");
    if (time === undefined) return [];
    return frame.fields
      .filter((f) => f.type === "number")
      .map((field) => ({
        labels: field.labels !== undefined && Object.keys(field.labels).length > 0 && field.name === "Value" ? field.labels : { __name__: fieldDisplayName(field) },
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
const fieldNamed = (frame: PanelFrame, name: string): FrameField | undefined => frame.fields.find((f) => f.name === name) ?? frame.fields.find((f) => fieldDisplayName(f) === name);

/** This function gives the frame with only the rows of `rows`, in that order. */
const pick = (frame: PanelFrame, rows: readonly number[]): PanelFrame => ({ ...frame, fields: frame.fields.map((f) => ({ ...f, values: rows.map((row) => f.values[row] ?? null) })) });

const reduceFrames = (frames: readonly PanelFrame[], options: TransformOptions["reduce"]): PanelFrame[] => {
  if (frames.length === 0) return [];
  const rows = frames.map((frame) => {
    const value = frame.fields.find((f) => f.type === "number");
    return { name: value === undefined ? frame.name : fieldDisplayName(value), labels: value?.labels ?? {}, values: value?.values ?? [] };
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

const filterFrames = (frames: readonly PanelFrame[], options: TransformOptions["filterByValue"]): PanelFrame[] =>
  frames.map((frame) => {
    const tests = options.conditions.map((condition) => ({ condition, field: fieldNamed(frame, condition.field) }));
    const rows: number[] = [];
    for (let row = 0; row < rowCount(frame); row += 1) {
      const results = tests.map(({ condition, field }) => field !== undefined && agrees(field.values[row] ?? null, condition));
      const match = options.match === "all" ? results.every(Boolean) : results.some(Boolean);
      if (match === (options.type === "include")) rows.push(row);
    }
    return pick(frame, rows);
  });

const organizeFrames = (frames: readonly PanelFrame[], options: TransformOptions["organize"]): PanelFrame[] => {
  const exclude = new Set(options.exclude);
  const order = options.order;
  const rank = (field: FrameField): number => {
    const at = order.indexOf(field.name);
    const found = at < 0 ? order.indexOf(fieldDisplayName(field)) : at;
    return found < 0 ? order.length : found;
  };
  return frames.map((frame) => {
    const kept = frame.fields.filter((f) => !exclude.has(f.name) && !exclude.has(fieldDisplayName(f)));
    const sorted = kept
      .map((field, index) => ({ field, index, at: rank(field) }))
      .sort((a, b) => a.at - b.at || a.index - b.index)
      .map(({ field }) => field);
    return {
      ...frame,
      fields: sorted.map((field) => {
        const to = options.rename[field.name] ?? options.rename[fieldDisplayName(field)];
        if (to === undefined || to === "") return field;
        const { labels: _labels, ...rest } = field;
        return { ...rest, name: to };
      }),
    };
  });
};

const groupFrames = (frames: readonly PanelFrame[], options: TransformOptions["groupBy"]): PanelFrame[] =>
  frames.map((frame) => {
    const by = options.by.flatMap((name) => fieldNamed(frame, name) ?? []);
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
        const field = fieldNamed(frame, name);
        if (field === undefined) return [];
        return [{ name: `${name} (${CALC_TITLES[how].toLowerCase()})`, type: "number", values: lists.map((rows) => calcValues(rows.map((row) => field.values[row] ?? null), how)) }];
      }),
    ];
    return { name: frame.name, fields };
  });

const joinFrames = (frames: readonly PanelFrame[], options: TransformOptions["join"]): PanelFrame[] => {
  if (frames.length <= 1) return [...frames];
  const keyOf = (frame: PanelFrame): FrameField | undefined => (options.field === undefined || options.field === "" ? frame.fields.find((f) => f.type === "time") : fieldNamed(frame, options.field));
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
      let name = fieldDisplayName(field);
      if (used.has(name)) name = `${name} ${frame.name}`;
      for (let n = 2; used.has(name); n += 1) name = `${fieldDisplayName(field)} (${n})`;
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

const calculateFrames = (frames: readonly PanelFrame[], options: TransformOptions["calculateField"]): PanelFrame[] =>
  frames.map((frame) => {
    const count = rowCount(frame);
    let values: (number | null)[];
    let name: string;
    if (options.mode === "binary") {
      const left = fieldNamed(frame, options.left);
      const right = typeof options.right === "number" ? undefined : fieldNamed(frame, options.right);
      if (left === undefined || (typeof options.right !== "number" && right === undefined)) return frame;
      const constant = typeof options.right === "number" ? options.right : undefined;
      values = Array.from({ length: count }, (_, row) => binary(left.values[row] ?? null, options.op, constant ?? right?.values[row] ?? null));
      name = options.alias ?? `${options.left} ${options.op} ${options.right}`;
    } else {
      const chosen = options.fields === undefined || options.fields.length === 0 ? frame.fields.filter((f) => f.type === "number") : options.fields.flatMap((one) => fieldNamed(frame, one) ?? []);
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

const sortFrames = (frames: readonly PanelFrame[], options: TransformOptions["sortBy"]): PanelFrame[] =>
  frames.map((frame) => {
    const field = fieldNamed(frame, options.field);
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
export const applyTransformation = (frames: readonly PanelFrame[], step: Transformation): PanelFrame[] => {
  if (step.disabled === true) return [...frames];
  switch (step.id) {
    case "reduce":
      return reduceFrames(frames, step.options);
    case "filterByValue":
      return filterFrames(frames, step.options);
    case "organize":
      return organizeFrames(frames, step.options);
    case "groupBy":
      return groupFrames(frames, step.options);
    case "join":
      return joinFrames(frames, step.options);
    case "calculateField":
      return calculateFrames(frames, step.options);
    case "sortBy":
      return sortFrames(frames, step.options);
    case "limit":
      return limitFrames(frames, step.options);
  }
};

/** This function applies the transformations of a panel in order. */
export const transformFrames = (frames: readonly PanelFrame[], steps: readonly Transformation[]): PanelFrame[] =>
  steps.reduce<PanelFrame[]>((current, step) => applyTransformation(current, step), [...frames]);

// ---------------------------------------------------------------------------------------------------------------------
// The reader of the transformations of a panel.

const isCalc = (value: unknown): value is FieldCalc => (FIELD_CALCS as readonly unknown[]).includes(value);
const names = (value: unknown, key: string): string[] => [...(arrayOf(value, key, readText) ?? [])].filter((name) => name !== "");
/** This function gives the flag `key` of the options when it is a boolean, so a read keeps the options as they are. */
const flag = (options: unknown, key: string): Readonly<Record<string, boolean>> => {
  const value = booleanOf(options, key);
  return value === undefined ? {} : { [key]: value };
};
const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => ((allowed as readonly unknown[]).includes(value) ? (value as T) : fallback);

/** This function reads the options of one transformation, or gives undefined for options that the transformation cannot use. */
const readOptions = (id: TransformId, options: unknown): Transformation | undefined => {
  switch (id) {
    case "reduce": {
      const calcs = [...(readArray(fieldOf(options, "calcs"), (v) => (isCalc(v) ? v : undefined)) ?? [])];
      return calcs.length === 0 ? undefined : { id, options: { calcs, ...flag(options, "labels") } };
    }
    case "filterByValue": {
      const conditions = [
        ...(arrayOf(options, "conditions", (item): FilterCondition | undefined => {
          const field = textOf(item, "field");
          const op = fieldOf(item, "op");
          if (field === undefined || !(FILTER_OPS as readonly unknown[]).includes(op)) return undefined;
          const value = fieldOf(item, "value");
          return { field, op: op as FilterOp, ...(typeof value === "number" || typeof value === "string" ? { value } : {}) };
        }) ?? []),
      ];
      if (conditions.length === 0) return undefined;
      return { id, options: { type: oneOf(fieldOf(options, "type"), ["include", "exclude"], "include"), match: oneOf(fieldOf(options, "match"), ["any", "all"], "any"), conditions } };
    }
    case "organize": {
      const rename = Object.fromEntries(Object.entries(recordOf(options, "rename") ?? {}).flatMap(([from, to]) => (typeof to === "string" ? [[from, to] as const] : [])));
      return { id, options: { exclude: names(options, "exclude"), rename, order: names(options, "order") } };
    }
    case "groupBy": {
      const by = names(options, "by");
      const aggregate = [
        ...(arrayOf(options, "aggregate", (item) => {
          const field = textOf(item, "field");
          const calc = fieldOf(item, "calc");
          return field === undefined || !isCalc(calc) ? undefined : { field, calc };
        }) ?? []),
      ];
      return by.length === 0 ? undefined : { id, options: { by, aggregate } };
    }
    case "join": {
      const field = textOf(options, "field");
      return { id, options: { mode: oneOf(fieldOf(options, "mode"), ["outer", "inner"], "outer"), ...(field === undefined || field === "" ? {} : { field }) } };
    }
    case "calculateField": {
      const alias = textOf(options, "alias");
      const common = { ...(alias === undefined || alias === "" ? {} : { alias }), ...flag(options, "replace") };
      if (fieldOf(options, "mode") === "binary") {
        const left = textOf(options, "left");
        const right = fieldOf(options, "right");
        const op = fieldOf(options, "op");
        if (left === undefined || !(BINARY_OPS as readonly unknown[]).includes(op)) return undefined;
        if (!(typeof right === "string" && right !== "") && !(typeof right === "number" && Number.isFinite(right))) return undefined;
        return { id, options: { mode: "binary", left, op: op as BinaryOp, right, ...common } };
      }
      const calc = fieldOf(options, "calc");
      const fields = names(options, "fields");
      return isCalc(calc) ? { id, options: { mode: "row", calc, ...(fields.length === 0 ? {} : { fields }), ...common } } : undefined;
    }
    case "sortBy": {
      const field = textOf(options, "field");
      return field === undefined || field === "" ? undefined : { id, options: { field, ...flag(options, "desc") } };
    }
    case "limit": {
      const count = numberOf(options, "count");
      return count === undefined || !Number.isFinite(count) ? undefined : { id, options: { count: Math.min(LIMIT_MAX, Math.max(0, Math.floor(count))) } };
    }
  }
};

/** The read of the transformations of a panel: the transformations, and the problem of each part that the reader skipped */
export interface TransformationsRead {
  readonly transformations: readonly Transformation[];
  readonly problems: readonly string[];
}

/**
 * This function reads the transformations of a panel from a value, for example the field `transformations` of a panel
 * of a Grafana dashboard. It skips a transformation with an unknown id or with options that it cannot use, and it gives
 * the problem of each skipped part.
 */
export const readTransformations = (value: unknown): TransformationsRead => {
  if (value === undefined) return { transformations: [], problems: [] };
  if (!Array.isArray(value)) return { transformations: [], problems: ["the transformations are not a list"] };
  const problems: string[] = [];
  if (value.length > TRANSFORMS_MAX) problems.push(`the panel has ${value.length} transformations, and the reader keeps the first ${TRANSFORMS_MAX}`);
  const transformations = value.slice(0, TRANSFORMS_MAX).flatMap((item: unknown, index): Transformation[] => {
    const id = fieldOf(item, "id");
    if (!isRecord(item) || !(TRANSFORM_IDS as readonly unknown[]).includes(id)) {
      problems.push(`transformation ${index + 1} has the id ${JSON.stringify(id)}, which is not in the list`);
      return [];
    }
    const read = readOptions(id as TransformId, fieldOf(item, "options"));
    if (read === undefined) {
      problems.push(`transformation ${index + 1} (${String(id)}) has options that it cannot use`);
      return [];
    }
    return [booleanOf(item, "disabled") === true ? { ...read, disabled: true } : read];
  });
  return { transformations, problems };
};
