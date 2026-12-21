/**
 * The draw of each panel type. The time series, the bar chart, the stat, the bar gauge and the table use the
 * components of @grafana/ui: TimeSeries, BigValue, BarGauge and Table. @grafana/ui has no component for the other
 * types, so they draw SVG or HTML with the colors of the theme of Grafana. Each draw only draws the data of
 * `panel-data.ts`. A color of a status level always shows with its word: OK, Warning or Bad.
 */
import {
  applyFieldOverrides,
  dateTime,
  FieldType,
  formattedValueToString,
  getValueFormat,
  ThresholdsMode,
  toDataFrame,
  VizOrientation,
  type DisplayValue,
  type FieldSparkline,
  type GrafanaTheme2,
} from "@grafana/data";
import { BarGaugeDisplayMode, GraphDrawStyle, LegendDisplayMode, StackingMode, VisibilityMode } from "@grafana/schema";
import { BarGauge, BigValue, BigValueColorMode, BigValueGraphMode, Table, TimeSeries } from "@grafana/ui";
import { useMemo, type CSSProperties, type ReactNode } from "react";
import type { DashboardPanel, PanelAnswer } from "./dashboard.ts";
import { severityName, type LogRow, type SeriesRow, type TimeRange } from "./model.ts";
import {
  binsOf,
  callGraphOf,
  cellsOf,
  extentOf,
  LEVEL_WORD,
  markdownBlocks,
  panelSeriesName,
  reduceSeries,
  reducerOf,
  runsOf,
  scaleShare,
  slicesOf,
  stateOf,
  thresholdLevel,
  thresholdsOf,
  valueNamesOf,
  xySeries,
  type Inline,
  type ValueState,
} from "./panel-data.ts";
import type { Level } from "./panel-types.ts";
import { flameLayout, flameValueText, frameHue, shareText } from "./profiles.ts";
import { colorOf, seriesFrames } from "./query-parts.tsx";
import { colorsOf, timeText } from "./shared.ts";
import { durationText, type TraceRow } from "./traces.ts";

/** The props of the draw of a panel */
export interface PanelDrawProps {
  readonly panel: DashboardPanel;
  readonly answer: PanelAnswer;
  readonly range: TimeRange;
  readonly theme: GrafanaTheme2;
  /** The width of the inside of the panel, in pixels */
  readonly width: number;
  /** The height of the inside of the panel, in pixels */
  readonly height: number;
}

/** This function writes a value with a unit of Grafana, for example `1.50 s` for the unit `s`. */
export const formatValue = (value: number | undefined, unit: string | undefined): string =>
  value === undefined || !Number.isFinite(value) ? "No data" : formattedValueToString(getValueFormat(unit ?? "short")(value, undefined));

/** The color name of each level in the palette of Grafana */
const LEVEL_COLOR: Readonly<Record<Level, string>> = { ok: "green", warn: "orange", bad: "red" };

/** This function gives the color of a state: the color of its level, else the color of a plain mark. */
const levelColor = (theme: GrafanaTheme2, level: Level | undefined, plain = "blue"): string => theme.visualization.getColorByName(level === undefined ? plain : LEVEL_COLOR[level]);

/** This function gives the text of a state: its name, else its value with the unit, then the word of its level. */
const stateText = (state: ValueState, value: number, unit: string | undefined): string =>
  `${state.name ?? formatValue(value, unit)}${state.level === undefined ? "" : ` (${LEVEL_WORD[state.level]})`}`;

const unitOf = (panel: DashboardPanel): string | undefined => {
  const unit = panel.options["unit"];
  return typeof unit === "string" && unit !== "" ? unit : undefined;
};

const numberOption = (panel: DashboardPanel, name: string, fallback: number): number => {
  const value = panel.options[name];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
};

/** The line of a panel with no data */
const Empty = ({ theme, children }: { readonly theme: GrafanaTheme2; readonly children: ReactNode }): ReactNode => (
  <p data-testid="panel-empty" style={{ color: colorsOf(theme).muted, margin: 8 }}>
    {children}
  </p>
);

/** The legend of the levels: each color with its word */
const LevelLegend = ({ theme, levels }: { readonly theme: GrafanaTheme2; readonly levels: readonly Level[] }): ReactNode =>
  levels.length === 0 ? null : (
    <ul aria-label="Levels" style={{ display: "flex", gap: 12, listStyle: "none", margin: "4px 0 0", padding: 0, fontSize: theme.typography.bodySmall.fontSize }}>
      {levels.map((level) => (
        <li key={level} style={{ display: "flex", gap: 4, alignItems: "center" }}>
          <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 2, background: levelColor(theme, level) }} />
          {LEVEL_WORD[level]}
        </li>
      ))}
    </ul>
  );

/** This function gives the levels that a list of states uses, in the order ok, warn, bad. */
const levelsIn = (states: readonly ValueState[]): Level[] => (["ok", "warn", "bad"] as const).filter((level) => states.some((s) => s.level === level));

/** A time series or a bar chart: the TimeSeries of @grafana/ui */
const SeriesPanel = ({ panel, series, range, theme, width, height, bars }: Omit<PanelDrawProps, "answer"> & { readonly series: readonly SeriesRow[]; readonly bars: boolean }): ReactNode => {
  const fill = numberOption(panel, "fill", 8);
  const stacked = panel.options["stacked"] === true;
  const style = bars
    ? { drawStyle: GraphDrawStyle.Bars, fillOpacity: 80, lineWidth: 1, showPoints: VisibilityMode.Never, ...(stacked ? { stacking: { mode: StackingMode.Normal, group: "A" } } : {}) }
    : { drawStyle: GraphDrawStyle.Line, lineWidth: 2, fillOpacity: fill, showPoints: VisibilityMode.Never, spanNulls: false };
  const unit = unitOf(panel);
  const frames = useMemo(() => seriesFrames(series, theme, panelSeriesName, style, unit), [series, theme, bars, stacked, fill, unit]);
  if (series.length === 0) return <Empty theme={theme}>The query gives no series in this range.</Empty>;
  const from = dateTime(range.fromMs);
  const to = dateTime(range.toMs);
  return (
    <TimeSeries
      frames={frames}
      width={width}
      height={height}
      timeRange={{ from, to, raw: { from, to } }}
      timeZone="browser"
      legend={{ showLegend: series.length > 1 && height > 140, displayMode: LegendDisplayMode.List, placement: "bottom", calcs: [] }}
    />
  );
};

/** The values of the series of a panel: the name, the value by the reducer, and the points */
interface Reduced {
  readonly name: string;
  readonly value: number | undefined;
  readonly series: SeriesRow;
}

const reducedOf = (panel: DashboardPanel, series: readonly SeriesRow[]): Reduced[] => {
  const reducer = reducerOf(panel.options["reduce"]);
  return series.map((one) => ({ name: panelSeriesName(one.labels), value: reduceSeries(one.points, reducer), series: one }));
};

/** This function gives the display value of Grafana of a value: its text with the unit, and the color of its state. */
const displayOf = (panel: DashboardPanel, theme: GrafanaTheme2, value: number | undefined, title?: string): DisplayValue => {
  const numeric = value ?? Number.NaN;
  const state = value === undefined ? { name: undefined, level: undefined } : stateOf(value, valueNamesOf(panel.options), thresholdsOf(panel.options));
  const formatted = value === undefined ? { text: "No data" } : getValueFormat(unitOf(panel) ?? "short")(value, undefined);
  return {
    numeric,
    text: state.name ?? formatted.text,
    ...(state.name === undefined && formatted.prefix !== undefined ? { prefix: formatted.prefix } : {}),
    ...(state.name === undefined && formatted.suffix !== undefined ? { suffix: formatted.suffix } : {}),
    color: levelColor(theme, state.level, "green"),
    ...(title === undefined ? {} : { title }),
  };
};

/** The trend of a stat: the fields of one series, as Grafana gives them to a sparkline */
const sparklineOf = (series: SeriesRow, theme: GrafanaTheme2): FieldSparkline | undefined => {
  if (series.points.length < 2) return undefined;
  const [frame] = applyFieldOverrides({
    data: [
      toDataFrame({
        fields: [
          { name: "time", type: FieldType.time, values: series.points.map((p) => p.timeMs) },
          { name: "value", type: FieldType.number, values: series.points.map((p) => p.value) },
        ],
      }),
    ],
    fieldConfig: { defaults: {}, overrides: [] },
    replaceVariables: (v: string) => v,
    theme,
    timeZone: "browser",
  });
  const [x, y] = frame?.fields ?? [];
  return x === undefined || y === undefined ? undefined : { x, y };
};

/** A stat: one BigValue of @grafana/ui for each series, at most 4, with the word of its level */
const StatPanel = ({ panel, series, theme, width, height }: Omit<PanelDrawProps, "answer" | "range"> & { readonly series: readonly SeriesRow[] }): ReactNode => {
  const values = reducedOf(panel, series).slice(0, 4);
  if (values.length === 0) return <Empty theme={theme}>No data</Empty>;
  const each = Math.max(40, Math.floor(width / values.length));
  const thresholds = thresholdsOf(panel.options);
  return (
    <div style={{ display: "flex", height }}>
      {values.map((one) => {
        const level = one.value === undefined ? undefined : thresholdLevel(one.value, thresholds);
        const sparkline = panel.options["graph"] === false ? undefined : sparklineOf(one.series, theme);
        return (
          <div key={one.name} data-stat={one.name} title={level === undefined ? one.name : `${one.name}: ${LEVEL_WORD[level]}`} style={{ position: "relative" }}>
            <BigValue
              theme={theme}
              width={each}
              height={height}
              value={displayOf(panel, theme, one.value, values.length > 1 ? one.name : undefined)}
              {...(sparkline === undefined ? {} : { sparkline })}
              colorMode={BigValueColorMode.Value}
              graphMode={sparkline === undefined ? BigValueGraphMode.None : BigValueGraphMode.Area}
            />
            {level === undefined ? null : (
              <span data-level={level} style={{ position: "absolute", top: 2, right: 6, fontSize: theme.typography.bodySmall.fontSize, color: colorsOf(theme).muted }}>
                {LEVEL_WORD[level]}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
};

/** A bar gauge: one BarGauge of @grafana/ui for each series */
const BarGaugePanel = ({ panel, series, theme, width, height }: Omit<PanelDrawProps, "answer" | "range"> & { readonly series: readonly SeriesRow[] }): ReactNode => {
  const values = reducedOf(panel, series).slice(0, 12);
  if (values.length === 0) return <Empty theme={theme}>No data</Empty>;
  const vertical = panel.options["orientation"] === "vertical";
  const mode = panel.options["mode"] === "basic" ? BarGaugeDisplayMode.Basic : panel.options["mode"] === "lcd" ? BarGaugeDisplayMode.Lcd : BarGaugeDisplayMode.Gradient;
  const found = values.flatMap((v) => (v.value === undefined ? [] : [v.value]));
  const min = numberOption(panel, "min", Math.min(0, ...found));
  const max = numberOption(panel, "max", Math.max(1, ...found));
  const thresholds = thresholdsOf(panel.options);
  const display = (value: unknown): DisplayValue => displayOf(panel, theme, typeof value === "number" ? value : undefined);
  const itemW = vertical ? Math.max(24, Math.floor(width / values.length) - 4) : width;
  const itemH = vertical ? height : Math.max(20, Math.floor(height / values.length) - 4);
  return (
    <div style={{ display: "flex", flexDirection: vertical ? "row" : "column", gap: 4 }}>
      {values.map((one) => {
        const level = one.value === undefined ? undefined : thresholdLevel(one.value, thresholds);
        return (
          <div key={one.name} data-bar={one.name} title={`${one.name}: ${formatValue(one.value, unitOf(panel))}${level === undefined ? "" : ` (${LEVEL_WORD[level]})`}`}>
            <BarGauge
              theme={theme}
              width={itemW}
              height={itemH}
              field={{ min, max, thresholds: { mode: ThresholdsMode.Absolute, steps: [{ value: -Infinity, color: thresholds.length === 0 ? "blue" : "green" }, ...thresholds.map((t) => ({ value: t.value, color: LEVEL_COLOR[t.level] }))] } }}
              display={display}
              value={{ ...displayOf(panel, theme, one.value, one.name), percent: scaleShare(one.value ?? min, min, max) }}
              orientation={vertical ? VizOrientation.Vertical : VizOrientation.Horizontal}
              displayMode={mode}
            />
          </div>
        );
      })}
      <LevelLegend theme={theme} levels={levelsIn(values.flatMap((v) => (v.value === undefined ? [] : [{ name: undefined, level: thresholdLevel(v.value, thresholds) }])))} />
    </div>
  );
};

/** A table: the Table of @grafana/ui, with one row for each series, its labels and its value */
const TablePanel = ({ panel, series, theme, width, height }: Omit<PanelDrawProps, "answer" | "range"> & { readonly series: readonly SeriesRow[] }): ReactNode => {
  const unit = unitOf(panel);
  const byName = panel.options["sort"] === "name";
  const frame = useMemo(() => {
    const rows = reducedOf(panel, series).sort((a, b) => (byName ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : (b.value ?? -Infinity) - (a.value ?? -Infinity)));
    const keys = [...new Set(rows.flatMap((r) => Object.keys(r.series.labels)))].filter((k) => k !== "__name__").sort();
    const data = toDataFrame({
      fields: [
        ...keys.map((key) => ({ name: key, type: FieldType.string, values: rows.map((r) => r.series.labels[key] ?? "") })),
        { name: "Value", type: FieldType.number, values: rows.map((r) => r.value ?? null), config: unit === undefined ? {} : { unit } },
      ],
    });
    return applyFieldOverrides({ data: [data], fieldConfig: { defaults: {}, overrides: [] }, replaceVariables: (v: string) => v, theme, timeZone: "browser" })[0];
  }, [series, theme, unit, byName, panel.options["reduce"]]);
  if (series.length === 0 || frame === undefined) return <Empty theme={theme}>The query gives no series in this range.</Empty>;
  // The default least width of a column is 150 px: a narrow panel then hides its last columns.
  return <Table data={frame} width={width} height={height} columnMinWidth={Math.max(40, Math.floor(width / (frame.fields.length + 1)))} ariaLabel={panel.title || "Table"} />;
};

/** The polar point of an angle on a circle, with 0 at the top and the angle clockwise */
const polar = (cx: number, cy: number, r: number, angle: number): [number, number] => [cx + r * Math.sin(angle), cy - r * Math.cos(angle)];

/** The path of an arc of a ring from `a0` to `a1`, in radians */
const arcPath = (cx: number, cy: number, r: number, inner: number, a0: number, a1: number): string => {
  const sweep = Math.min(a1 - a0, Math.PI * 2 - 1e-6);
  const large = sweep > Math.PI ? 1 : 0;
  const [x0, y0] = polar(cx, cy, r, a0);
  const [x1, y1] = polar(cx, cy, r, a0 + sweep);
  if (inner <= 0) return `M${cx},${cy} L${x0},${y0} A${r},${r} 0 ${large} 1 ${x1},${y1} Z`;
  const [x2, y2] = polar(cx, cy, inner, a0 + sweep);
  const [x3, y3] = polar(cx, cy, inner, a0);
  return `M${x0},${y0} A${r},${r} 0 ${large} 1 ${x1},${y1} L${x2},${y2} A${inner},${inner} 0 ${large} 0 ${x3},${y3} Z`;
};

/** A gauge: a dial of 240 degrees for each series, at most 4, with its value and the word of its level */
const GaugePanel = ({ panel, series, theme, width, height }: Omit<PanelDrawProps, "answer" | "range"> & { readonly series: readonly SeriesRow[] }): ReactNode => {
  const values = reducedOf(panel, series).slice(0, 4);
  if (values.length === 0) return <Empty theme={theme}>No data</Empty>;
  const min = numberOption(panel, "min", 0);
  const max = numberOption(panel, "max", 1);
  const thresholds = thresholdsOf(panel.options);
  const c = colorsOf(theme);
  const each = Math.floor(width / values.length);
  const size = Math.max(40, Math.min(each, height));
  const r = size / 2 - 6;
  const start = (-2 * Math.PI) / 3;
  const whole = (4 * Math.PI) / 3;
  return (
    <div style={{ display: "flex", justifyContent: "space-around" }}>
      {values.map((one) => {
        const share = scaleShare(one.value ?? min, min, max);
        const state = one.value === undefined ? { name: undefined, level: undefined } : stateOf(one.value, valueNamesOf(panel.options), thresholds);
        const text = one.value === undefined ? "No data" : (state.name ?? formatValue(one.value, unitOf(panel)));
        return (
          <svg key={one.name} role="img" aria-label={`${one.name}: ${text}${state.level === undefined ? "" : `, ${LEVEL_WORD[state.level]}`}`} width={each} height={size} data-gauge={one.name}>
            <title>{`${one.name}: ${text}`}</title>
            <path d={arcPath(each / 2, size / 2 + 6, r, r * 0.78, start, start + whole)} fill={c.border} />
            {share > 0 ? <path data-share={share.toFixed(3)} d={arcPath(each / 2, size / 2 + 6, r, r * 0.78, start, start + whole * share)} fill={levelColor(theme, state.level, "green")} /> : null}
            <text x={each / 2} y={size / 2 + 6} textAnchor="middle" dominantBaseline="middle" fill={c.text} fontSize={Math.max(11, r / 3)}>
              {text}
            </text>
            <text x={each / 2} y={size / 2 + 6 + r / 2.6} textAnchor="middle" fill={c.muted} fontSize={11}>
              {state.level === undefined ? (values.length > 1 ? one.name : "") : LEVEL_WORD[state.level]}
            </text>
          </svg>
        );
      })}
    </div>
  );
};

/** A pie chart: a slice for each series, and a legend with the share of each one */
const PiePanel = ({ panel, series, theme, width, height }: Omit<PanelDrawProps, "answer" | "range"> & { readonly series: readonly SeriesRow[] }): ReactNode => {
  const slices = slicesOf(reducedOf(panel, series).map((one) => ({ name: one.name, value: one.value ?? 0 })));
  if (slices.length === 0) return <Empty theme={theme}>No value above 0</Empty>;
  const narrow = width < 360;
  const size = Math.max(60, Math.min(narrow ? width : width * 0.55, narrow ? height * 0.6 : height));
  const r = size / 2 - 4;
  const inner = panel.options["donut"] === true ? r * 0.55 : 0;
  let angle = 0;
  const c = colorsOf(theme);
  return (
    <div style={{ display: "flex", flexDirection: narrow ? "column" : "row", gap: 8, alignItems: "center" }}>
      <svg role="img" aria-label={`Pie chart of ${slices.length} slices`} width={size} height={size}>
        {slices.map((slice, i) => {
          const from = angle;
          angle += slice.share * Math.PI * 2;
          const color = slice.other ? c.muted : theme.visualization.getColorByName(colorOf(i));
          return (
            <path key={slice.name} data-slice={slice.name} d={arcPath(size / 2, size / 2, r, inner, from, angle)} fill={color} stroke={c.canvas} strokeWidth={1}>
              <title>{`${slice.name}: ${formatValue(slice.value, unitOf(panel))}, ${shareText(slice.share, 1)}`}</title>
            </path>
          );
        })}
      </svg>
      <ul aria-label="Slices" style={{ listStyle: "none", margin: 0, padding: 0, fontSize: theme.typography.bodySmall.fontSize, minWidth: 0 }}>
        {slices.map((slice, i) => (
          <li key={slice.name} style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 2, flex: "0 0 auto", background: slice.other ? c.muted : theme.visualization.getColorByName(colorOf(i)) }} />
            <span style={{ overflowWrap: "anywhere" }}>{slice.name}</span>
            <span style={{ color: c.muted }}>{shareText(slice.share, 1)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
};

/** The width of the names of the rows of a timeline, a status history and a heatmap */
const nameWidth = (width: number): number => Math.min(140, Math.max(60, Math.floor(width * 0.22)));

/** The rows of a timeline: a name on the left, and a band of the range on the right */
const RowFrame = ({ width, label, rows, children }: { readonly width: number; readonly label: string; readonly rows: number; readonly children: (band: number, row: number) => ReactNode }): ReactNode => {
  const row = 24;
  return (
    <svg role="img" aria-label={label} width={width} height={rows * (row + 4)}>
      {children(width - nameWidth(width) - 4, row)}
    </svg>
  );
};

/** A state timeline: the spans of the states of each series as bands, each with its value or name and its level */
const StateTimelinePanel = ({ panel, series, range, theme, width }: Omit<PanelDrawProps, "answer" | "height"> & { readonly series: readonly SeriesRow[] }): ReactNode => {
  const shown = series.slice(0, 12);
  const unit = unitOf(panel);
  const names = valueNamesOf(panel.options);
  const thresholds = thresholdsOf(panel.options);
  const runs = shown.map((one) => runsOf(one.points, (value) => stateOf(value, names, thresholds)));
  if (shown.length === 0) return <Empty theme={theme}>The query gives no series in this range.</Empty>;
  const c = colorsOf(theme);
  const left = nameWidth(width);
  const span = Math.max(1, range.toMs - range.fromMs);
  return (
    <>
      <RowFrame width={width} label={`State timeline of ${shown.length} series`} rows={shown.length}>
        {(band, row) =>
          shown.map((one, i) => (
            <g key={panelSeriesName(one.labels)} data-row={panelSeriesName(one.labels)} transform={`translate(0 ${i * (row + 4)})`}>
              <text x={0} y={row / 2} dominantBaseline="middle" fill={c.text} fontSize={12}>
                {panelSeriesName(one.labels).slice(0, 18)}
              </text>
              {(runs[i] ?? []).map((run) => {
                const x = left + 4 + (Math.max(0, run.fromMs - range.fromMs) / span) * band;
                const w = Math.max(1, ((Math.min(range.toMs, run.toMs) - Math.max(range.fromMs, run.fromMs)) / span) * band);
                const text = stateText(run, run.value, unit);
                return (
                  <g key={run.fromMs} data-run={run.level ?? "none"}>
                    <rect x={x} y={0} width={w} height={row} fill={levelColor(theme, run.level)} opacity={0.85}>
                      <title>{`${text}, ${timeText(run.fromMs)} to ${timeText(run.toMs)}`}</title>
                    </rect>
                    {w > text.length * 6.5 ? (
                      <text x={x + 4} y={row / 2} dominantBaseline="middle" fill={theme.colors.getContrastText(levelColor(theme, run.level))} fontSize={11} pointerEvents="none">
                        {text}
                      </text>
                    ) : null}
                  </g>
                );
              })}
            </g>
          ))
        }
      </RowFrame>
      <LevelLegend theme={theme} levels={levelsIn(runs.flat())} />
    </>
  );
};

/** A status history: the cells of the states of each series, each with its value or name and its level */
const StatusHistoryPanel = ({ panel, series, range, theme, width }: Omit<PanelDrawProps, "answer" | "height"> & { readonly series: readonly SeriesRow[] }): ReactNode => {
  const shown = series.slice(0, 12);
  if (shown.length === 0) return <Empty theme={theme}>The query gives no series in this range.</Empty>;
  const unit = unitOf(panel);
  const names = valueNamesOf(panel.options);
  const thresholds = thresholdsOf(panel.options);
  const columns = numberOption(panel, "columns", 24);
  const cells = shown.map((one) => cellsOf(one.points, range.fromMs, range.toMs, columns).map((cell) => ({ ...cell, ...stateOf(cell.value, names, thresholds) })));
  const c = colorsOf(theme);
  const left = nameWidth(width);
  const span = Math.max(1, range.toMs - range.fromMs);
  return (
    <>
      <RowFrame width={width} label={`Status history of ${shown.length} series`} rows={shown.length}>
        {(band, row) =>
          shown.map((one, i) => (
            <g key={panelSeriesName(one.labels)} data-row={panelSeriesName(one.labels)} transform={`translate(0 ${i * (row + 4)})`}>
              <text x={0} y={row / 2} dominantBaseline="middle" fill={c.text} fontSize={12}>
                {panelSeriesName(one.labels).slice(0, 18)}
              </text>
              {(cells[i] ?? []).map((cell) => {
                const x = left + 4 + ((cell.fromMs - range.fromMs) / span) * band;
                const w = Math.max(1, ((cell.toMs - cell.fromMs) / span) * band - 2);
                return (
                  <rect key={cell.fromMs} data-cell={cell.level ?? "none"} x={x} y={0} width={w} height={row} rx={2} fill={levelColor(theme, cell.level)} opacity={0.85}>
                    <title>{`${stateText(cell, cell.value, unit)} at ${timeText(cell.fromMs)}`}</title>
                  </rect>
                );
              })}
            </g>
          ))
        }
      </RowFrame>
      <LevelLegend theme={theme} levels={levelsIn(cells.flat())} />
    </>
  );
};

/** This function gives the numeric order of a label `le` of a histogram bucket, so the rows go from the smallest bucket. */
const leOrder = (labels: Readonly<Record<string, string>>): number => {
  const le = labels["le"];
  if (le === undefined) return Number.NaN;
  return le === "+Inf" ? Number.POSITIVE_INFINITY : Number(le);
};

/** A heatmap: a row of cells for each series, more opaque for a larger value. The buckets of a histogram go from the smallest. */
const HeatmapPanel = ({ panel, series, range, theme, width, height }: Omit<PanelDrawProps, "answer"> & { readonly series: readonly SeriesRow[] }): ReactNode => {
  const shown = [...series].sort((a, b) => leOrder(b.labels) - leOrder(a.labels) || 0).slice(0, 40);
  if (shown.length === 0) return <Empty theme={theme}>The query gives no series in this range.</Empty>;
  const columns = numberOption(panel, "columns", 40);
  const cells = shown.map((one) => cellsOf(one.points, range.fromMs, range.toMs, columns));
  const values = cells.flat().map((cell) => cell.value);
  const { low, high } = extentOf(values) ?? { low: 0, high: 0 };
  const c = colorsOf(theme);
  const left = nameWidth(width);
  const band = width - left - 4;
  const row = Math.max(6, Math.min(24, Math.floor((height - 20) / shown.length)));
  const color = theme.visualization.getColorByName("orange");
  const span = Math.max(1, range.toMs - range.fromMs);
  const unit = unitOf(panel);
  return (
    <>
      <svg role="img" aria-label={`Heatmap of ${shown.length} series`} width={width} height={shown.length * row}>
        {shown.map((one, i) => (
          <g key={panelSeriesName(one.labels)} data-row={panelSeriesName(one.labels)} transform={`translate(0 ${i * row})`}>
            {row >= 10 ? (
              <text x={0} y={row / 2} dominantBaseline="middle" fill={c.text} fontSize={Math.min(12, row - 2)}>
                {panelSeriesName(one.labels).slice(0, 18)}
              </text>
            ) : null}
            {(cells[i] ?? []).map((cell) => (
              <rect
                key={cell.fromMs}
                data-heat={scaleShare(cell.value, low, high).toFixed(2)}
                x={left + 4 + ((cell.fromMs - range.fromMs) / span) * band}
                y={0}
                width={Math.max(1, ((cell.toMs - cell.fromMs) / span) * band - 1)}
                height={row - 1}
                fill={color}
                opacity={high > low ? 0.08 + 0.92 * scaleShare(cell.value, low, high) : 0.6}
              >
                <title>{`${panelSeriesName(one.labels)}: ${formatValue(cell.value, unit)} at ${timeText(cell.fromMs)}`}</title>
              </rect>
            ))}
          </g>
        ))}
      </svg>
      <p style={{ margin: "4px 0 0", color: c.muted, fontSize: theme.typography.bodySmall.fontSize }}>
        Light: {formatValue(low, unit)} · Dark: {formatValue(high, unit)}
      </p>
    </>
  );
};

/** A histogram: the count of the values of all series in bins of the same width */
const HistogramPanel = ({ panel, series, theme, width, height }: Omit<PanelDrawProps, "answer" | "range"> & { readonly series: readonly SeriesRow[] }): ReactNode => {
  const bins = binsOf(
    series.flatMap((one) => one.points.map((p) => p.value)),
    numberOption(panel, "bins", 12),
  );
  if (bins.length === 0) return <Empty theme={theme}>The query gives no values in this range.</Empty>;
  const c = colorsOf(theme);
  const most = extentOf(bins.map((b) => b.count))?.high ?? 0;
  const plot = Math.max(20, height - 22);
  const w = width / bins.length;
  const unit = unitOf(panel);
  const color = theme.visualization.getColorByName("blue");
  return (
    <svg role="img" aria-label={`Histogram of ${bins.length} bins`} width={width} height={plot + 20}>
      {bins.map((bin, i) => {
        const h = most === 0 ? 0 : (bin.count / most) * plot;
        return (
          <rect key={bin.from} data-bin={bin.count} x={i * w + 1} y={plot - h} width={Math.max(1, w - 2)} height={h} fill={color} opacity={0.85}>
            <title>{`${formatValue(bin.from, unit)} to ${formatValue(bin.to, unit)}: ${bin.count}`}</title>
          </rect>
        );
      })}
      <line x1={0} x2={width} y1={plot} y2={plot} stroke={c.border} />
      <text x={0} y={plot + 14} fill={c.muted} fontSize={11}>
        {formatValue(bins[0]?.from, unit)}
      </text>
      <text x={width} y={plot + 14} textAnchor="end" fill={c.muted} fontSize={11}>
        {formatValue(bins.at(-1)?.to, unit)}
      </text>
    </svg>
  );
};

/** An XY chart: the values of each series against the values of the first series, as points */
const XyPanel = ({ panel, series, theme, width, height }: Omit<PanelDrawProps, "answer" | "range"> & { readonly series: readonly SeriesRow[] }): ReactNode => {
  const sets = xySeries(series);
  const pairs = sets.flatMap((s) => s.pairs);
  if (pairs.length === 0) return <Empty theme={theme}>An XY chart needs two series with points at the same times.</Empty>;
  const c = colorsOf(theme);
  const { low: x0, high: x1 } = extentOf(pairs.map((p) => p[0])) ?? { low: 0, high: 0 };
  const { low: y0, high: y1 } = extentOf(pairs.map((p) => p[1])) ?? { low: 0, high: 0 };
  const pad = 28;
  const sx = (x: number): number => pad + scaleShare(x, x0, x1) * (width - pad - 8);
  const sy = (y: number): number => height - pad - scaleShare(y, y0, y1) * (height - pad - 8);
  const xName = series[0] === undefined ? "x" : panelSeriesName(series[0].labels);
  const unit = unitOf(panel);
  const xUnit = typeof panel.options["xUnit"] === "string" ? panel.options["xUnit"] : undefined;
  return (
    <svg role="img" aria-label={`XY chart of ${sets.length} series against ${xName}`} width={width} height={height}>
      <line x1={pad} x2={width} y1={height - pad} y2={height - pad} stroke={c.border} />
      <line x1={pad} x2={pad} y1={0} y2={height - pad} stroke={c.border} />
      {sets.map((set, i) => (
        <g key={set.name} data-xy={set.name} fill={theme.visualization.getColorByName(colorOf(i + 1))}>
          {set.pairs.map(([x, y], k) => (
            <circle key={k} cx={sx(x)} cy={sy(y)} r={3}>
              <title>{`${set.name}: ${formatValue(y, unit)} at ${xName} ${formatValue(x, xUnit)}`}</title>
            </circle>
          ))}
        </g>
      ))}
      <text x={pad} y={height - 8} fill={c.muted} fontSize={11}>
        {formatValue(x0, xUnit)}
      </text>
      <text x={width - 4} y={height - 8} textAnchor="end" fill={c.muted} fontSize={11}>
        {`${xName} ${formatValue(x1, xUnit)}`}
      </text>
    </svg>
  );
};

/** A node graph: the services on a circle, and an arrow for each call with its value */
const NodeGraphPanel = ({ panel, series, theme, width, height }: Omit<PanelDrawProps, "answer" | "range"> & { readonly series: readonly SeriesRow[] }): ReactNode => {
  const source = typeof panel.options["source"] === "string" ? panel.options["source"] : "client";
  const target = typeof panel.options["target"] === "string" ? panel.options["target"] : "server";
  const graph = callGraphOf(series, source, target, reducerOf(panel.options["reduce"]));
  if (graph.nodes.length === 0) return <Empty theme={theme}>{`A node graph needs series with the labels ${source} and ${target}.`}</Empty>;
  const c = colorsOf(theme);
  const r = Math.max(30, Math.min(width, height) / 2 - 40);
  const place = new Map(graph.nodes.map((node, i) => [node.id, polar(width / 2, height / 2, graph.nodes.length === 1 ? 0 : r, (i / graph.nodes.length) * Math.PI * 2)] as const));
  const node = 16;
  const unit = unitOf(panel);
  const line = theme.visualization.getColorByName("blue");
  return (
    <svg role="img" aria-label={`Node graph of ${graph.nodes.length} services and ${graph.edges.length} calls`} width={width} height={height}>
      <defs>
        <marker id={`arrow-${panel.id}`} viewBox="0 0 10 10" refX={10} refY={5} markerWidth={6} markerHeight={6} orient="auto-start-reverse">
          <path d="M0,0 L10,5 L0,10 Z" fill={line} />
        </marker>
      </defs>
      {graph.edges.map((edge) => {
        const [ax, ay] = place.get(edge.from) ?? [0, 0];
        const [bx, by] = place.get(edge.to) ?? [0, 0];
        const d = Math.hypot(bx - ax, by - ay) || 1;
        const [ux, uy] = [(bx - ax) / d, (by - ay) / d];
        return (
          <g key={`${edge.from}>${edge.to}`} data-edge={`${edge.from}>${edge.to}`}>
            <line x1={ax + ux * node} y1={ay + uy * node} x2={bx - ux * node} y2={by - uy * node} stroke={line} strokeWidth={1.5} markerEnd={`url(#arrow-${panel.id})`}>
              <title>{`${edge.from} to ${edge.to}: ${formatValue(edge.value, unit)}`}</title>
            </line>
          </g>
        );
      })}
      {graph.nodes.map((one) => {
        const [x, y] = place.get(one.id) ?? [0, 0];
        return (
          <g key={one.id} data-node={one.id}>
            <circle cx={x} cy={y} r={node} fill={c.canvas} stroke={theme.visualization.getColorByName("green")} strokeWidth={2}>
              <title>{`${one.id}: ${formatValue(one.total, unit)}`}</title>
            </circle>
            <text x={x} y={y + node + 12} textAnchor="middle" fill={c.text} fontSize={11}>
              {one.id}
            </text>
          </g>
        );
      })}
    </svg>
  );
};

/** The color name of each severity level of a log record */
const SEVERITY_COLOR: Readonly<Record<string, string>> = { TRACE: "purple", DEBUG: "blue", INFO: "green", WARN: "orange", ERROR: "red", FATAL: "dark-red", UNSET: "text" };

/** A logs panel: the records of a LogQL log query, the newest first, with the time, the severity word and the body */
const LogsPanel = ({ panel, rows, theme }: { readonly panel: DashboardPanel; readonly rows: readonly LogRow[]; readonly theme: GrafanaTheme2 }): ReactNode => {
  if (rows.length === 0) return <Empty theme={theme}>No log record in this range.</Empty>;
  const c = colorsOf(theme);
  const wrap = panel.options["wrap"] === true;
  const time = panel.options["time"] !== false;
  const mono: CSSProperties = { fontFamily: theme.typography.fontFamilyMonospace, fontSize: theme.typography.bodySmall.fontSize };
  return (
    <ol aria-label="Log records" style={{ listStyle: "none", margin: 0, padding: 0, ...mono }}>
      {rows.map((row, i) => {
        const severity = severityName(row.severity);
        return (
          <li key={`${row.timeMs}-${i}`} data-log={severity} style={{ display: "flex", gap: 8, padding: "1px 0", borderBottom: `1px solid ${c.border}`, whiteSpace: wrap ? "pre-wrap" : "nowrap" }}>
            <span aria-hidden="true" style={{ width: 3, flex: "0 0 auto", background: theme.visualization.getColorByName(SEVERITY_COLOR[severity] ?? "text") }} />
            {time ? <span style={{ color: c.muted, flex: "0 0 auto" }}>{timeText(row.timeMs)}</span> : null}
            <span style={{ flex: "0 0 auto", minWidth: 40 }}>{severity}</span>
            <span style={{ overflow: wrap ? "visible" : "hidden", textOverflow: "ellipsis", overflowWrap: "anywhere", minWidth: 0 }}>{row.body}</span>
          </li>
        );
      })}
    </ol>
  );
};

/** A traces panel: the traces of a search, each with its root, its service, its duration bar and its errors */
const TracesPanel = ({ rows, theme }: { readonly rows: readonly TraceRow[]; readonly theme: GrafanaTheme2 }): ReactNode => {
  if (rows.length === 0) return <Empty theme={theme}>No trace in this range.</Empty>;
  const c = colorsOf(theme);
  const longest = Math.max(1, ...rows.map((r) => r.durationMs));
  return (
    <ol aria-label="Traces" style={{ listStyle: "none", margin: 0, padding: 0, fontSize: theme.typography.bodySmall.fontSize }}>
      {rows.map((row) => (
        <li key={row.traceId} data-trace={row.traceId} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: "0 8px", padding: "3px 0", borderBottom: `1px solid ${c.border}` }}>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            <strong>{row.service}</strong> {row.name}
          </span>
          <span style={{ color: row.failed > 0 ? theme.visualization.getColorByName("red") : c.muted }}>
            {durationText(row.durationMs)}
            {row.failed > 0 ? ` · ${row.failed} error${row.failed === 1 ? "" : "s"}` : ""}
          </span>
          <span aria-hidden="true" style={{ gridColumn: "1 / span 2", height: 4, marginTop: 2, borderRadius: 2, width: `${Math.max(1, (row.durationMs / longest) * 100)}%`, background: theme.visualization.getColorByName(row.failed > 0 ? "red" : "blue") }} />
        </li>
      ))}
    </ol>
  );
};

/** A flame graph panel: the layout of the profiles view, with no zoom */
const FlamePanel = ({ answer, theme, width }: { readonly answer: Extract<PanelAnswer, { kind: "flame" }>; readonly theme: GrafanaTheme2; readonly width: number }): ReactNode => {
  const graph = answer.graph;
  const rects = useMemo(() => (graph === undefined ? [] : flameLayout(graph.root, [], 2 / Math.max(1, width))), [graph, width]);
  if (graph === undefined || graph.root.total <= 0) return <Empty theme={theme}>No profile in this range.</Empty>;
  const row = 18;
  const depth = Math.max(0, ...rects.map((r) => r.depth)) + 1;
  const dark = theme.isDark;
  return (
    <svg role="img" aria-label={`Flame graph of ${graph.profiles} profiles`} width={width} height={depth * row}>
      {rects.map((rect) => {
        const w = rect.width * width;
        return (
          <g key={rect.path.join(".")} data-frame={rect.node.name}>
            <rect x={rect.x * width} y={rect.depth * row} width={Math.max(1, w - 1)} height={row - 1} fill={`hsl(${frameHue(rect.node.name)} ${dark ? "60%" : "80%"} ${dark ? "40%" : "62%"})`}>
              <title>{`${rect.node.name}: ${flameValueText(rect.node.total, graph.sampleUnit)} (${shareText(rect.node.total, graph.root.total)}), self ${flameValueText(rect.node.self, graph.sampleUnit)}`}</title>
            </rect>
            {w > 40 ? (
              <text x={rect.x * width + 3} y={rect.depth * row + row / 2} dominantBaseline="middle" fontSize={11} fill={dark ? "#fff" : "#111"} pointerEvents="none">
                {rect.node.name.slice(0, Math.floor(w / 6.5))}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
};

/** The parts of a line of Markdown, as React text. A link opens in the same tab, and only a safe address is kept. */
const Parts = ({ parts, theme }: { readonly parts: readonly Inline[]; readonly theme: GrafanaTheme2 }): ReactNode =>
  parts.map((part, i) => {
    if (part.href !== undefined)
      return (
        <a key={i} href={part.href} style={{ color: colorsOf(theme).link }}>
          {part.text}
        </a>
      );
    if (part.code === true)
      return (
        <code key={i} style={{ fontFamily: theme.typography.fontFamilyMonospace }}>
          {part.text}
        </code>
      );
    if (part.strong === true) return <strong key={i}>{part.text}</strong>;
    if (part.em === true) return <em key={i}>{part.text}</em>;
    return <span key={i}>{part.text}</span>;
  });

/** A text panel: a small part of Markdown, or plain text. Each part is text, never HTML. */
const TextPanel = ({ panel, theme }: { readonly panel: DashboardPanel; readonly theme: GrafanaTheme2 }): ReactNode => {
  const content = typeof panel.options["content"] === "string" ? panel.options["content"] : "";
  if (content.trim() === "") return <Empty theme={theme}>No text</Empty>;
  if (panel.options["mode"] === "plain") return <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{content}</p>;
  return (
    <div data-markdown="" style={{ display: "grid", gap: 6 }}>
      {markdownBlocks(content).map((block, i) => {
        if (block.type === "heading") {
          const size = [0, 20, 17, 15, 14][block.level] ?? 14;
          return (
            <div key={i} role="heading" aria-level={block.level + 1} style={{ fontSize: size, fontWeight: 600 }}>
              <Parts parts={block.parts} theme={theme} />
            </div>
          );
        }
        if (block.type === "code")
          return (
            <pre key={i} style={{ margin: 0, padding: 6, overflowX: "auto", fontFamily: theme.typography.fontFamilyMonospace, background: colorsOf(theme).border }}>
              {block.text}
            </pre>
          );
        if (block.type === "list") {
          const items = block.items.map((item, k) => (
            <li key={k}>
              <Parts parts={item} theme={theme} />
            </li>
          ));
          return block.ordered ? (
            <ol key={i} style={{ margin: 0, paddingLeft: 20 }}>
              {items}
            </ol>
          ) : (
            <ul key={i} style={{ margin: 0, paddingLeft: 20 }}>
              {items}
            </ul>
          );
        }
        return (
          <p key={i} style={{ margin: 0 }}>
            <Parts parts={block.parts} theme={theme} />
          </p>
        );
      })}
    </div>
  );
};

/** The draw of a panel by its type */
export const PanelDraw = ({ panel, answer, range, theme, width, height }: PanelDrawProps): ReactNode => {
  if (width <= 0 || height <= 0) return null;
  if (panel.type === "text") return <TextPanel panel={panel} theme={theme} />;
  if (answer.kind === "logs") return <LogsPanel panel={panel} rows={answer.rows} theme={theme} />;
  if (answer.kind === "traces") return <TracesPanel rows={answer.rows} theme={theme} />;
  if (answer.kind === "flame") return <FlamePanel answer={answer} theme={theme} width={width} />;
  if (answer.kind === "none") return <Empty theme={theme}>The panel has no query.</Empty>;
  const series = answer.result.series;
  const base = { panel, series, theme, width, height };
  switch (panel.type) {
    case "timeseries":
      return <SeriesPanel {...base} range={range} bars={false} />;
    case "barchart":
      return <SeriesPanel {...base} range={range} bars />;
    case "stat":
      return <StatPanel {...base} />;
    case "gauge":
      return <GaugePanel {...base} />;
    case "bargauge":
      return <BarGaugePanel {...base} />;
    case "table":
      return <TablePanel {...base} />;
    case "piechart":
      return <PiePanel {...base} />;
    case "state-timeline":
      return <StateTimelinePanel {...base} range={range} />;
    case "status-history":
      return <StatusHistoryPanel {...base} range={range} />;
    case "heatmap":
      return <HeatmapPanel {...base} range={range} />;
    case "histogram":
      return <HistogramPanel {...base} />;
    case "xychart":
      return <XyPanel {...base} />;
    case "nodeGraph":
      return <NodeGraphPanel {...base} />;
    default:
      return <Empty theme={theme}>{`A ${panel.type} panel does not draw series.`}</Empty>;
  }
};
