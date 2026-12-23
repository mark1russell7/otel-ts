/**
 * The model of the exemplars of a metric chart. An exemplar is a sample measurement of a metric point, with the trace
 * that was active at the measurement. The chart shows each exemplar as a mark at its time and value, and a click on the
 * mark opens its trace. This module draws nothing and has no browser API, so the tests run it in Node.js.
 */
import { arrayOf, fieldOf, numberOf, recordOf, textOf } from "@mark1russell7/optional/read";
import { logqlParams, valueText, type SeriesRow, type SinkParams } from "./model.ts";
import type { PromqlFilter } from "./metrics.ts";
import { BROWSER_ZONE, zonedClock, type ZoneChoice } from "./time-zone.ts";

/** The most series of exemplars that the metrics view asks for */
export const EXEMPLAR_SERIES_LIMIT = 100;

/** One exemplar: the time and the value of a sample measurement, and the ids of its trace and span */
export interface Exemplar {
  readonly timeMs: number;
  readonly value: number;
  readonly traceId: string;
  /** The span of the measurement, when the sender gave it */
  readonly spanId?: string;
}

/** The exemplars of one series of the sink: the labels of the series, and its exemplars in the order of their times */
export interface ExemplarSeriesRow {
  readonly labels: Readonly<Record<string, string>>;
  readonly exemplars: readonly Exemplar[];
}

/** The answer of the route `exemplars` */
export interface ExemplarResult {
  readonly series: readonly ExemplarSeriesRow[];
  /** True when the sink cut the answer at its limits */
  readonly truncated: boolean;
}

/** This function gives the parameters of the route `exemplars`: the parameters of the PromQL query, with no step. */
export const exemplarParams = (filter: PromqlFilter): SinkParams => {
  const { step: _step, ...params } = logqlParams({ ...filter, limit: filter.limit ?? EXEMPLAR_SERIES_LIMIT });
  return params;
};

/** The pattern of a trace id: 32 hex digits */
const TRACE_ID = /^[0-9a-f]{32}$/;

const readExemplar = (value: unknown): Exemplar | undefined => {
  const timeMs = numberOf(value, "timeMs");
  const measured = numberOf(value, "value");
  const traceId = textOf(value, "traceId")?.toLowerCase();
  const spanId = textOf(value, "spanId");
  // A mark needs a place on the chart and a trace to open.
  if (timeMs === undefined || measured === undefined || !Number.isFinite(timeMs) || !Number.isFinite(measured) || traceId === undefined || !TRACE_ID.test(traceId)) return undefined;
  return { timeMs, value: measured, traceId, ...(spanId === undefined || spanId === "" ? {} : { spanId }) };
};

const readExemplarSeries = (value: unknown): ExemplarSeriesRow | undefined => {
  const labels = recordOf(value, "labels");
  if (labels === undefined) return undefined;
  const text = Object.entries(labels).flatMap(([name, label]) => (typeof label === "string" ? [[name, label] as const] : []));
  return { labels: Object.fromEntries(text), exemplars: (arrayOf(value, "exemplars", readExemplar) ?? []).toSorted((a, b) => a.timeMs - b.timeMs) };
};

/**
 * This function decodes the answer of the route `exemplars`. It skips a series with no labels, and an exemplar with no
 * time, no finite value or no trace id of 32 hex digits. An answer of another shape gives no series.
 */
export const readExemplars = (answer: unknown): ExemplarResult => ({
  series: arrayOf(answer, "series", readExemplarSeries) ?? [],
  truncated: fieldOf(answer, "truncated") === true,
});

/** One mark of the chart: an exemplar and the index of the chart series that it belongs to */
export interface ExemplarMark extends Exemplar {
  /** The index of the chart series with the labels of the exemplar, or -1 when no series has them */
  readonly series: number;
  /** The labels of the series of the exemplar in the sink */
  readonly labels: Readonly<Record<string, string>>;
}

/** True when each label of `chart` has the same value in `labels` */
const holds = (labels: Readonly<Record<string, string>>, chart: Readonly<Record<string, string>>): boolean =>
  Object.entries(chart).every(([name, value]) => labels[name] === value);

/**
 * This function gives the marks of the exemplars of a chart, in the order of their times. Each mark belongs to the
 * first chart series whose labels the exemplar has, as Grafana colors the exemplars. For example, the exemplar of the
 * labels `{__name__="x", service="api"}` belongs to the series `{service="api"}` of `max by (service) (x)`. A series
 * with no labels takes each exemplar. The same exemplar of two series of the sink gives one mark.
 */
export const exemplarMarks = (chart: readonly SeriesRow[], result: ExemplarResult): ExemplarMark[] => {
  const seen = new Set<string>();
  const marks: ExemplarMark[] = [];
  for (const row of result.series)
    for (const exemplar of row.exemplars) {
      const key = `${exemplar.traceId}/${exemplar.spanId ?? ""}/${exemplar.timeMs}/${exemplar.value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      marks.push({ ...exemplar, labels: row.labels, series: chart.findIndex((s) => holds(row.labels, s.labels)) });
    }
  return marks.sort((a, b) => a.timeMs - b.timeMs);
};

/** The most marks of one chart. More marks hide the lines and slow the page. */
export const MAX_MARKS = 500;

/**
 * This function gives at most `max` marks: an even spread over the order of their times. The first mark and the mark
 * with the largest value stay, so the slowest request of a histogram of durations keeps its mark.
 */
export const thinMarks = (marks: readonly ExemplarMark[], max: number = MAX_MARKS): readonly ExemplarMark[] => {
  if (marks.length <= max) return marks;
  if (max < 1) return [];
  let top = 0;
  marks.forEach((mark, i) => {
    if (mark.value > (marks[top]?.value ?? Number.NEGATIVE_INFINITY)) top = i;
  });
  const keep = new Set(Array.from({ length: max - 1 }, (_, k) => Math.floor((k * marks.length) / (max - 1))));
  keep.add(top);
  return marks.filter((_, i) => keep.has(i));
};

/** This function gives the text of a value and its unit of UCUM, for example `0.25 s`. */
const plainUnitText = (value: number, unit: string | undefined): string => (unit === undefined ? valueText(value) : `${valueText(value)} ${unit.replaceAll(/[{}]/g, "")}`);

/**
 * This function gives the text of a mark for its button and its tooltip: the time in the zone of the page, the value,
 * the series and the trace. The default zone is the zone of the browser. `unitText` writes the value with its unit. The
 * views give the unit formats of Grafana (`unitValueText` of `./units.ts`). The default writes the unit after the value,
 * so this module needs no package of Grafana and loads in Node.js.
 */
export const exemplarText = (
  mark: ExemplarMark,
  unit: string | undefined,
  seriesName: string | undefined,
  zone: ZoneChoice = BROWSER_ZONE,
  unitText: (value: number, unit: string | undefined) => string = plainUnitText,
): string =>
  [
    `Exemplar at ${zonedClock(mark.timeMs, zone)}: ${unitText(mark.value, unit)}`,
    ...(seriesName === undefined ? [] : [`series ${seriesName}`]),
    `trace ${mark.traceId}${mark.spanId === undefined ? "" : `, span ${mark.spanId}`}`,
    "Click to open the trace.",
  ].join(". ");

/** This function gives the text of the count of the exemplars of a chart. */
export const exemplarCountText = (count: number, truncated: boolean): string =>
  `${count} ${count === 1 ? "exemplar" : "exemplars"}${truncated ? " (the sink cut the list)" : ""}`;

/** The size of a mark in pixels: the side of its diamond */
export const MARK_SIZE = 9;

/**
 * This function gives the place of a mark in the plot box, or `undefined` when the mark is out of the box. `x` and `y`
 * are the places of the time and the value in CSS pixels from the top left corner of the box.
 */
export const markPlace = (x: number, y: number, width: number, height: number): { readonly x: number; readonly y: number } | undefined =>
  Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= width && y >= 0 && y <= height ? { x, y } : undefined;
