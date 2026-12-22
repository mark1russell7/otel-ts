/**
 * The data of each panel type, with no React and no browser API: the value of a series, the level of a value by its
 * thresholds, the spans of the states of a series, the cells of a status history and of a heatmap, the bins of a
 * histogram, the slices of a pie chart, the pairs of an XY chart, the graph of the calls between services and the
 * blocks of a text in Markdown. Each draw of a panel only draws this data.
 */
import { arrayOf, numberOf, textOf } from "@mark1russell7/optional/read";
import { mean, median } from "@mark1russell7/rigor-statistics";
import type { SeriesPoint, SeriesRow } from "./model.ts";
import { LEVELS, type Level, type Reducer, REDUCERS } from "./panel-types.ts";

/**
 * This function gives the name of a series in a panel: the values of its labels other than the metric name, in the
 * order of the label names, for example `checkout, old_space`. A series with only a metric name is that name, and a
 * series with no label is `value`. The full name in the form of PromQL is `promqlSeriesName`.
 */
export const panelSeriesName = (labels: Readonly<Record<string, string>>): string => {
  const { __name__: name, ...rest } = labels;
  const keys = Object.keys(rest).sort();
  if (keys.length === 0) return name ?? "value";
  return keys.map((key) => rest[key] ?? "").join(", ");
};

/** This function reads the way to make one value of a series. A bad value gives `last`. */
export const reducerOf = (value: unknown): Reducer => ((REDUCERS as readonly unknown[]).includes(value) ? (value as Reducer) : "last");

/** This function gives one value of a series: its last, mean, largest, smallest value or the sum, or undefined with no point. */
export const reduceSeries = (points: readonly SeriesPoint[], reducer: Reducer): number | undefined => {
  if (points.length === 0) return undefined;
  const values = points.map((p) => p.value);
  if (reducer === "mean") return mean(values);
  if (reducer === "sum") return values.reduce((a, b) => a + b, 0);
  if (reducer === "max") return extentOf(values)?.high;
  if (reducer === "min") return extentOf(values)?.low;
  return values.at(-1);
};

/**
 * This function gives the smallest and the largest value of a list, or undefined for an empty list. It reads the list
 * in a loop, because a spread of a long list into `Math.min` or `Math.max` passes the limit of the stack.
 */
export const extentOf = (values: readonly number[]): { readonly low: number; readonly high: number } | undefined => {
  if (values.length === 0) return undefined;
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  return { low, high };
};

/** A threshold: from `value` up, a value has the level `level`. */
export interface Threshold {
  readonly value: number;
  readonly level: Level;
}

/** A value name: a value that is equal to `value` shows as `text`, with its level when it has one. */
export interface ValueName {
  readonly value: number;
  readonly text: string;
  readonly level: Level | undefined;
}

const isLevel = (value: unknown): value is Level => (LEVELS as readonly unknown[]).includes(value);

/** This function reads the thresholds of the options of a panel, the smallest value first. It skips a bad step. */
export const thresholdsOf = (options: unknown): Threshold[] =>
  [
    ...(arrayOf(options, "thresholds", (item): Threshold | undefined => {
      const value = numberOf(item, "value");
      const level = textOf(item, "level");
      return value !== undefined && Number.isFinite(value) && isLevel(level) ? { value, level } : undefined;
    }) ?? []),
  ].sort((a, b) => a.value - b.value);

/** This function reads the value names of the options of a panel. It skips a bad name. */
export const valueNamesOf = (options: unknown): ValueName[] => [
  ...(arrayOf(options, "mappings", (item): ValueName | undefined => {
    const value = numberOf(item, "value");
    const text = textOf(item, "text");
    const level = textOf(item, "level");
    return value === undefined || text === undefined ? undefined : { value, text, level: isLevel(level) ? level : undefined };
  }) ?? []),
];

/**
 * This function gives the level of a value: `ok` under the first step, else the level of the last step at or under the
 * value. With no threshold, it gives undefined.
 */
export const thresholdLevel = (value: number, thresholds: readonly Threshold[]): Level | undefined => {
  if (thresholds.length === 0 || !Number.isFinite(value)) return undefined;
  let level: Level = "ok";
  for (const step of thresholds) if (value >= step.value) level = step.level;
  return level;
};

/** The word of each level. A color of a level always shows with its word. */
export const LEVEL_WORD: Readonly<Record<Level, string>> = { ok: "OK", warn: "Warning", bad: "Bad" };

/** The state of a value: the name of the value or the empty text, and its level */
export interface ValueState {
  /** The name of the value from the value names, or undefined: the draw then writes the value with its unit. */
  readonly name: string | undefined;
  readonly level: Level | undefined;
}

/** This function gives the state of a value: an equal value name first, else the level of the thresholds. */
export const stateOf = (value: number, names: readonly ValueName[], thresholds: readonly Threshold[]): ValueState => {
  const named = names.find((one) => one.value === value);
  return { name: named?.text, level: named?.level ?? thresholdLevel(value, thresholds) };
};

/** A span of time with one state of a series */
export interface StateRun extends ValueState {
  readonly fromMs: number;
  readonly toMs: number;
  /** The value of the first point of the span */
  readonly value: number;
}

/** This function gives the usual time between two points of a series: the median gap, or 0 for one point. */
export const stepOf = (points: readonly SeriesPoint[]): number => {
  const gaps = points
    .slice(1)
    .map((p, i) => p.timeMs - (points[i]?.timeMs ?? p.timeMs))
    .filter((gap) => gap > 0);
  return gaps.length === 0 ? 0 : median(gaps);
};

/** This function tells if two states are the same. */
const sameState = (a: ValueState, b: ValueState): boolean => a.name === b.name && a.level === b.level;

/**
 * This function gives the spans of the states of a series. The points next to each other with the same state are in
 * one span. A span ends at the next point. A gap of more than two steps ends a span, so a time with no point has no
 * state. The spans do not overlap, and they are in the order of time.
 */
export const runsOf = (points: readonly SeriesPoint[], state: (value: number) => ValueState): StateRun[] => {
  const step = Math.max(1, stepOf(points));
  const runs: StateRun[] = [];
  points.forEach((point, i) => {
    const next = points[i + 1]?.timeMs;
    const end = next !== undefined && next - point.timeMs <= 2 * step ? next : point.timeMs + step;
    const now = state(point.value);
    const last = runs.at(-1);
    if (last !== undefined && sameState(last, now) && last.toMs >= point.timeMs) runs[runs.length - 1] = { ...last, toMs: end };
    else runs.push({ ...now, fromMs: point.timeMs, toMs: end, value: point.value });
  });
  return runs;
};

/** One cell of a status history or of a heatmap: a span of time and the value of the cell */
export interface Cell {
  readonly fromMs: number;
  readonly toMs: number;
  readonly value: number;
}

/**
 * This function gives at most `columns` cells of a series on the range from `fromMs` to `toMs`, each of the same
 * width. The value of a cell is the last point in it. A cell with no point is not in the list.
 */
export const cellsOf = (points: readonly SeriesPoint[], fromMs: number, toMs: number, columns: number): Cell[] => {
  const count = Math.max(1, Math.floor(columns));
  const width = (toMs - fromMs) / count;
  if (!(width > 0)) return [];
  const values = new Map<number, number>();
  for (const point of points) {
    if (point.timeMs < fromMs || point.timeMs > toMs) continue;
    values.set(Math.min(count - 1, Math.floor((point.timeMs - fromMs) / width)), point.value);
  }
  return [...values]
    .sort((a, b) => a[0] - b[0])
    .map(([column, value]) => ({ fromMs: fromMs + column * width, toMs: fromMs + (column + 1) * width, value }));
};

/** A bin of a histogram: the values from `from` up to `to`, and their count */
export interface Bin {
  readonly from: number;
  readonly to: number;
  readonly count: number;
}

/**
 * This function puts the values into `count` bins of the same width, from the smallest to the largest value. The last
 * bin also has the largest value. Values that are all equal give one bin. The sum of the counts is the count of the
 * finite values.
 */
export const binsOf = (values: readonly number[], count: number): Bin[] => {
  const finite = values.filter((v) => Number.isFinite(v));
  const extent = extentOf(finite);
  if (extent === undefined) return [];
  const { low, high } = extent;
  const bins = Math.max(1, Math.floor(count));
  if (high === low) return [{ from: low, to: high, count: finite.length }];
  const width = (high - low) / bins;
  const counts = Array.from({ length: bins }, () => 0);
  for (const value of finite) {
    const i = Math.min(bins - 1, Math.floor((value - low) / width));
    counts[i] = (counts[i] ?? 0) + 1;
  }
  return counts.map((n, i) => ({ from: low + i * width, to: i === bins - 1 ? high : low + (i + 1) * width, count: n }));
};

/** This function gives the part of the scale from `min` to `max` that a value fills, from 0 to 1. */
export const scaleShare = (value: number, min: number, max: number): number => {
  if (!(max > min) || !Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, (value - min) / (max - min)));
};

/** A slice of a pie chart. The slice Other holds the series after the most slices. */
export interface Slice {
  readonly name: string;
  readonly value: number;
  /** The part of the sum, from 0 to 1 */
  readonly share: number;
  readonly other: boolean;
}

/** The most slices of a pie chart with their own color. The series after them go into one slice Other. */
export const SLICES_MAX = 8;

/**
 * This function gives the slices of a pie chart: one for each value above 0, the largest first. The values after the
 * most slices go into one slice Other. The sum of the shares is 1.
 */
export const slicesOf = (parts: readonly { readonly name: string; readonly value: number }[]): Slice[] => {
  const kept = parts.filter((p) => Number.isFinite(p.value) && p.value > 0).sort((a, b) => b.value - a.value);
  const total = kept.reduce((sum, p) => sum + p.value, 0);
  if (!(total > 0)) return [];
  const own = kept.length <= SLICES_MAX + 1 ? kept : kept.slice(0, SLICES_MAX);
  const rest = kept.slice(own.length).reduce((sum, p) => sum + p.value, 0);
  const slices = own.map((p) => ({ name: p.name, value: p.value, share: p.value / total, other: false }));
  return rest > 0 ? [...slices, { name: "Other", value: rest, share: rest / total, other: true }] : slices;
};

/** One series of an XY chart: the pairs of the value of the first series and of this series at the same times */
export interface XySeries {
  readonly name: string;
  readonly pairs: readonly (readonly [number, number])[];
}

/** The most series of an XY chart after the first series */
export const XY_SERIES_MAX = 8;

/** This function gives the series of an XY chart. The first series gives the x of each time. A time that the first series does not have gives no pair. */
export const xySeries = (series: readonly SeriesRow[]): XySeries[] => {
  const [xs, ...ys] = series;
  if (xs === undefined) return [];
  const byTime = new Map(xs.points.map((p) => [p.timeMs, p.value]));
  return ys.slice(0, XY_SERIES_MAX).map((one) => ({
    name: panelSeriesName(one.labels),
    pairs: one.points.flatMap((p): (readonly [number, number])[] => {
      const x = byTime.get(p.timeMs);
      return x === undefined ? [] : [[x, p.value]];
    }),
  }));
};

/** A graph of calls: the nodes with the sum of their calls, and the edges from a caller to a called service */
export interface CallGraph {
  readonly nodes: readonly { readonly id: string; readonly total: number }[];
  readonly edges: readonly { readonly from: string; readonly to: string; readonly value: number }[];
}

/** The most nodes of a node graph. A graph with more nodes keeps the nodes with the most calls. */
export const NODES_MAX = 24;

/**
 * This function gives the graph of the series that have a source label and a target label. The value of an edge is
 * the sum of the values of its series. A series with no such labels is not in the graph. Each edge joins two kept nodes.
 */
export const callGraphOf = (series: readonly SeriesRow[], source: string, target: string, reducer: Reducer): CallGraph => {
  const sums = new Map<string, { from: string; to: string; value: number }>();
  for (const one of series) {
    const from = one.labels[source];
    const to = one.labels[target];
    const value = reduceSeries(one.points, reducer);
    if (from === undefined || to === undefined || from === "" || to === "" || value === undefined) continue;
    const key = JSON.stringify([from, to]);
    const edge = sums.get(key) ?? { from, to, value: 0 };
    edge.value += value;
    sums.set(key, edge);
  }
  const edges = [...sums.values()];
  const totals = new Map<string, number>();
  for (const edge of edges) {
    totals.set(edge.from, (totals.get(edge.from) ?? 0) + edge.value);
    totals.set(edge.to, (totals.get(edge.to) ?? 0) + edge.value);
  }
  const nodes = [...totals]
    .map(([id, total]) => ({ id, total }))
    .sort((a, b) => b.total - a.total || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, NODES_MAX);
  const kept = new Set(nodes.map((n) => n.id));
  return { nodes, edges: edges.filter((e) => kept.has(e.from) && kept.has(e.to)) };
};

/** A part of a line of Markdown */
export interface Inline {
  readonly text: string;
  readonly strong?: boolean;
  readonly em?: boolean;
  readonly code?: boolean;
  /** The address of a link. Only a safe address is kept. */
  readonly href?: string;
}

/** A block of Markdown: a heading, a paragraph, a list or a block of code */
export type MarkdownBlock =
  | { readonly type: "heading"; readonly level: number; readonly parts: readonly Inline[] }
  | { readonly type: "paragraph"; readonly parts: readonly Inline[] }
  | { readonly type: "list"; readonly ordered: boolean; readonly items: readonly (readonly Inline[])[] }
  | { readonly type: "code"; readonly text: string };

/** This function tells if a link address is safe: `http`, `https`, a path of the site or a fragment. */
export const safeHref = (href: string): boolean => /^(https?:\/\/|\/(?!\/)|#)/i.test(href.trim());

/**
 * The rule of the parts of a line of Markdown. Each part has a bound: a text of at most 500 characters, an address of
 * at most 2048 characters. Without the bounds, each open `[` of a long line reads to the end of the line, and the time
 * grows with the square of the length.
 */
const INLINE_RULE = /\*\*([^*]{1,500})\*\*|`([^`]{1,500})`|\[([^\]]{1,500})\]\(([^)\s]{1,2048})\)|\*([^*]{1,500})\*|_([^_]{1,500})_/g;

/** This function reads the parts of one line of Markdown: `**strong**`, `*em*` or `_em_`, `` `code` `` and `[text](address)`. */
export const inlineOf = (line: string): Inline[] => {
  const parts: Inline[] = [];
  let at = 0;
  // `matchAll` reads a copy of the rule, so the `lastIndex` of the shared rule does not change.
  for (const match of line.matchAll(INLINE_RULE)) {
    const index = match.index;
    if (index > at) parts.push({ text: line.slice(at, index) });
    if (match[1] !== undefined) parts.push({ text: match[1], strong: true });
    else if (match[2] !== undefined) parts.push({ text: match[2], code: true });
    else if (match[3] !== undefined) parts.push(safeHref(match[4] ?? "") ? { text: match[3], href: (match[4] ?? "").trim() } : { text: match[3] });
    else parts.push({ text: match[5] ?? match[6] ?? "", em: true });
    at = index + match[0].length;
  }
  if (at < line.length) parts.push({ text: line.slice(at) });
  return parts;
};

/**
 * This function reads a small part of Markdown: headings, paragraphs, lists, blocks of code, and the parts of
 * `inlineOf`. Each other text stays as text. The draw writes each part as text, never as HTML.
 */
export const markdownBlocks = (text: string): MarkdownBlock[] => {
  const blocks: MarkdownBlock[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const item = /^\s*([-*]|\d+[.)])\s+/;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (line.trim() === "") {
      i += 1;
      continue;
    }
    if (line.trimStart().startsWith("```")) {
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trimStart().startsWith("```")) code.push(lines[i++] ?? "");
      i += 1;
      blocks.push({ type: "code", text: code.join("\n") });
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading !== null) {
      blocks.push({ type: "heading", level: (heading[1] ?? "#").length, parts: inlineOf(heading[2] ?? "") });
      i += 1;
      continue;
    }
    if (item.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items: Inline[][] = [];
      while (i < lines.length && item.test(lines[i] ?? "")) items.push(inlineOf((lines[i++] ?? "").replace(item, "")));
      blocks.push({ type: "list", ordered, items });
      continue;
    }
    const paragraph: string[] = [];
    while (i < lines.length && (lines[i] ?? "").trim() !== "" && !/^(#{1,4}\s|```)/.test(lines[i] ?? "") && !item.test(lines[i] ?? "")) paragraph.push((lines[i++] ?? "").trim());
    blocks.push({ type: "paragraph", parts: inlineOf(paragraph.join(" ")) });
  }
  return blocks;
};
