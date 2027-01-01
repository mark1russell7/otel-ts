/**
 * The draw of each panel type. The time series, the bar chart, the stat, the bar gauge and the table use the
 * components of @grafana/ui: TimeSeries, BigValue, BarGauge and Table. @grafana/ui has no component for the other
 * types, so they draw SVG or HTML with the colors of the theme of Grafana. Each draw only draws the data of
 * `panel-data.ts`. A color of a status level always shows with its word: OK, Warning or Bad.
 */
import {
  applyFieldOverrides,
  dateTime,
  FieldColorModeId,
  FieldType,
  formattedValueToString,
  getValueFormat,
  ThresholdsMode,
  toDataFrame,
  VizOrientation,
  type DataFrame,
  type DisplayValue,
  type FieldSparkline,
  type GrafanaTheme2,
} from "@grafana/data";
import { BarGaugeDisplayMode, GraphDrawStyle, GraphThresholdsStyleMode, LegendDisplayMode, StackingMode, VisibilityMode } from "@grafana/schema";
import { Badge, BarGauge, BigValue, BigValueColorMode, BigValueGraphMode, Table, TimeSeries, TooltipPlugin2 } from "@grafana/ui";
import { useContext, useMemo, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import { BADGE, STATE_BADGE } from "./alert-state.ts";
import { alertCounts, labelsText, type AlertRuleRow } from "./alerts.ts";
import { transformAnswer, type DashboardPanel, type PanelAnswer } from "./dashboard.ts";
import {
  displayValue,
  fieldConfigOf,
  formatPanelUnit,
  LEVEL_COLORS,
  legendOf,
  optionsFor,
  tooltipOf,
  tooltipOrder,
  type FieldConfig,
  type FieldOptions,
  type Thresholds,
  type ValueDisplay,
} from "./field-options.ts";
import { alertRows, dashboardRows, type DashboardCards } from "./list-panels.ts";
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
  xySeries,
  type Inline,
  type ValueState,
} from "./panel-data.ts";
import type { Level } from "./panel-types.ts";
import { flameLayout, frameHue, shareText } from "./profiles.ts";
import { profileValueText } from "./units.ts";
import { colorOf, seriesFrames } from "./query-parts.tsx";
import { colorsOf, useTimeText, ZoneContext } from "./shared.ts";
import { zonedText } from "./time-zone.ts";
import { durationText, type TraceRow } from "./traces.ts";
import type { PanelFrame } from "./transformations.ts";
import { ChartZoom } from "./zoom.tsx";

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
  /** This function opens a dashboard of a dashboard list. With none, the titles of the list are only text. */
  readonly onOpenDashboard?: ((uid: string) => void) | undefined;
}

/** This function writes a number with a unit of Grafana that is not in `PANEL_UNITS`, for example `12 req/s` for the unit `reqps`. */
const grafanaText = (value: number, unit: string, decimals: number | undefined): string => formattedValueToString(getValueFormat(unit === "" ? "short" : unit)(value, decimals));

/**
 * This function writes a value with its unit, for example `1.5 s` for the unit `s`. A unit of `PANEL_UNITS` writes its
 * text with `@mark1russell7/quantity`, and another unit of Grafana writes the text of Grafana.
 */
export const formatValue = (value: number | undefined, unit: string | undefined, decimals?: number): string =>
  value === undefined || !Number.isFinite(value) ? "No data" : (formatPanelUnit(value, unit, decimals) ?? grafanaText(value, unit ?? "", decimals));

/** This function gives the options of the value field of a series: the defaults of the panel, then each override that applies. */
const seriesOptions = (config: FieldConfig, labels: Readonly<Record<string, string>>): FieldOptions => optionsFor(config, { name: "Value", type: "number", labels });

/** This function gives the text and the color of a value with the options of its field. */
const showValue = (value: number | undefined, options: FieldOptions, range?: { readonly min: number; readonly max: number }): ValueDisplay =>
  displayValue(value ?? null, options, grafanaText, range);

/** This function gives the writer of the values of a panel: the unit and the decimals of the defaults of the panel. */
const writerOf = (panel: DashboardPanel): ((value: number | undefined) => string) => {
  const { unit, decimals } = fieldConfigOf(panel).defaults;
  return (value) => formatValue(value, unit, decimals);
};

/** This function gives the thresholds of Grafana of a field, for a BarGauge or the threshold lines of a time series. */
const grafanaThresholds = (thresholds: Thresholds | undefined, plain: string): { mode: ThresholdsMode; steps: { value: number; color: string }[] } =>
  thresholds === undefined
    ? { mode: ThresholdsMode.Absolute, steps: [{ value: -Infinity, color: plain }] }
    : { mode: thresholds.mode === "percentage" ? ThresholdsMode.Percentage : ThresholdsMode.Absolute, steps: thresholds.steps.map((step) => ({ value: step.value ?? -Infinity, color: step.color })) };

/** This function gives the display value of Grafana of a display: its text, and its color or `plain`. */
const grafanaDisplay = (theme: GrafanaTheme2, shown: ValueDisplay, value: number | undefined, plain = "green", title?: string): DisplayValue => ({
  numeric: value ?? Number.NaN,
  text: shown.text,
  color: theme.visualization.getColorByName(shown.color ?? plain),
  ...(title === undefined ? {} : { title }),
});

/**
 * This function puts the field options of a panel on the frames of Grafana: the display name, the fixed color and the
 * thresholds of each field, and a display of each value with the unit, the decimals and the value mappings.
 */
const withFieldOptions = (frames: DataFrame[], config: FieldConfig, theme: GrafanaTheme2, lines: boolean): DataFrame[] => {
  for (const frame of frames) {
    for (const field of frame.fields) {
      if (field.type === FieldType.time) continue;
      const labels = field.labels ?? {};
      const options = optionsFor(config, { name: field.name, type: field.type === FieldType.number ? "number" : field.type === FieldType.boolean ? "boolean" : "string", labels });
      if (options.displayName !== undefined) {
        field.config.displayName = options.displayName;
        field.state = { ...field.state, displayName: options.displayName };
      }
      if (options.color?.mode === "fixed" && options.color.fixedColor !== undefined) field.config.color = { mode: FieldColorModeId.Fixed, fixedColor: options.color.fixedColor };
      if (options.thresholds !== undefined) {
        field.config.thresholds = grafanaThresholds(options.thresholds, "green");
        if (lines) field.config.custom = { ...field.config.custom, thresholdsStyle: { mode: GraphThresholdsStyleMode.Line } };
      }
      field.display = (value: unknown): DisplayValue => {
        const number = typeof value === "number" ? value : undefined;
        const shown = typeof value === "string" ? displayValue(value, options, grafanaText) : showValue(number, options);
        return { numeric: number ?? Number.NaN, text: shown.text, ...(shown.color === undefined ? {} : { color: theme.visualization.getColorByName(shown.color) }) };
      };
    }
  }
  return frames;
};


/** This function gives the color of a state: the color of its level, else the color of a plain mark. */
const levelColor = (theme: GrafanaTheme2, level: Level | undefined, plain = "blue"): string => theme.visualization.getColorByName(level === undefined ? plain : LEVEL_COLORS[level]);

/** This function gives the text of a state: its name, else its value with the unit, then the word of its level. */
const stateText = (state: ValueState, value: number, write: (value: number) => string): string =>
  `${state.name ?? write(value)}${state.level === undefined ? "" : ` (${LEVEL_WORD[state.level]})`}`;

/** This function gives the state of a value with the options of its field: the text of a value mapping, and the level of its color. */
const stateFor =
  (options: FieldOptions) =>
  (value: number): ValueState => {
    const shown = showValue(value, options);
    return { name: shown.mapped ? shown.text : undefined, level: shown.level };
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
  const config = useMemo(() => fieldConfigOf(panel), [panel]);
  const legend = legendOf(panel.options);
  const tooltip = tooltipOf(panel.options);
  const frames = useMemo(() => {
    const name = (labels: Readonly<Record<string, string>>): string => seriesOptions(config, labels).displayName ?? panelSeriesName(labels);
    return withFieldOptions(seriesFrames(series, theme, name, style, config.defaults.unit), config, theme, !bars);
  }, [series, theme, bars, stacked, fill, config]);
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
      legend={{
        showLegend: legend.showLegend && height > 140 && (series.length > 1 || legend.calcs.length > 0),
        displayMode: legend.displayMode === "table" ? LegendDisplayMode.Table : LegendDisplayMode.List,
        placement: legend.placement,
        calcs: [...legend.calcs],
      }}
    >
      {(builder, aligned) => (
        <>
          <ChartZoom config={builder} />
          {tooltip.mode === "none" ? null : (
            <TooltipPlugin2
              config={builder}
              hoverMode={(tooltip.mode === "single" ? 0 : 1) as ComponentProps<typeof TooltipPlugin2>["hoverMode"]}
              render={(_u, dataIdxs, seriesIdx) => <SeriesTooltip frame={aligned} dataIdxs={dataIdxs} seriesIdx={tooltip.mode === "single" ? seriesIdx : null} sort={tooltip.sort} theme={theme} />}
            />
          )}
        </>
      )}
    </TimeSeries>
  );
};

/** The tooltip of a time series: the time of the pointer, and the value of each series, or of the nearest series */
const SeriesTooltip = ({
  frame,
  dataIdxs,
  seriesIdx,
  sort,
  theme,
}: {
  readonly frame: DataFrame;
  readonly dataIdxs: readonly (number | null)[];
  readonly seriesIdx: number | null;
  readonly sort: "none" | "asc" | "desc";
  readonly theme: GrafanaTheme2;
}): ReactNode => {
  const timeText = useTimeText();
  const at = dataIdxs.find((i) => i !== null) ?? null;
  const time = at === null ? undefined : frame.fields[0]?.values[at];
  const rows = frame.fields.flatMap((field, i) => {
    if (i === 0 || field.type !== FieldType.number || (seriesIdx !== null && i !== seriesIdx)) return [];
    const index = dataIdxs[i] ?? at;
    const value = index === null ? undefined : field.values[index];
    const number = typeof value === "number" ? value : undefined;
    const shown = field.display?.(value);
    return [{ name: field.state?.displayName ?? field.name, value: number, text: shown === undefined ? String(value ?? "") : formattedValueToString(shown), color: field.config.color?.fixedColor ?? "text" }];
  });
  const c = colorsOf(theme);
  return (
    <div data-testid="series-tooltip" style={{ padding: 6, background: c.canvas, border: `1px solid ${c.border}`, fontSize: theme.typography.bodySmall.fontSize, display: "grid", gap: 2 }}>
      {typeof time === "number" ? <strong>{timeText(time)}</strong> : null}
      {tooltipOrder(rows, sort).map((row) => (
        <span key={row.name} style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 2, background: theme.visualization.getColorByName(row.color) }} />
          <span style={{ flex: "1 1 auto" }}>{row.name}</span>
          <span>{row.text}</span>
        </span>
      ))}
    </div>
  );
};

/** The values of the series of a panel: the name, the value by the reducer, the points and the field options of the series */
interface Reduced {
  readonly name: string;
  readonly value: number | undefined;
  readonly series: SeriesRow;
  readonly options: FieldOptions;
}

const reducedOf = (panel: DashboardPanel, series: readonly SeriesRow[]): Reduced[] => {
  const reducer = reducerOf(panel.options["reduce"]);
  const config = fieldConfigOf(panel);
  return series.map((one) => {
    const options = seriesOptions(config, one.labels);
    return { name: options.displayName ?? panelSeriesName(one.labels), value: reduceSeries(one.points, reducer), series: one, options };
  });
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
  return (
    <div style={{ display: "flex", height }}>
      {values.map((one) => {
        const shown = showValue(one.value, one.options);
        const level = shown.level;
        const sparkline = panel.options["graph"] === false ? undefined : sparklineOf(one.series, theme);
        return (
          <div key={one.name} data-stat={one.name} title={level === undefined ? one.name : `${one.name}: ${LEVEL_WORD[level]}`} style={{ position: "relative" }}>
            <BigValue
              theme={theme}
              width={each}
              height={height}
              value={grafanaDisplay(theme, shown, one.value, "green", values.length > 1 ? one.name : undefined)}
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
  const itemW = vertical ? Math.max(24, Math.floor(width / values.length) - 4) : width;
  const itemH = vertical ? height : Math.max(20, Math.floor(height / values.length) - 4);
  return (
    <div style={{ display: "flex", flexDirection: vertical ? "row" : "column", gap: 4 }}>
      {values.map((one) => {
        const min = one.options.min ?? Math.min(0, ...found);
        const max = one.options.max ?? Math.max(1, ...found);
        const shown = showValue(one.value, one.options, { min, max });
        const level = shown.level;
        const plain = one.options.thresholds === undefined ? "blue" : "green";
        const display = (value: unknown): DisplayValue => {
          const number = typeof value === "number" ? value : undefined;
          return grafanaDisplay(theme, showValue(number, one.options, { min, max }), number, plain);
        };
        return (
          <div key={one.name} data-bar={one.name} data-level={level ?? "none"} title={`${one.name}: ${shown.text}${level === undefined ? "" : ` (${LEVEL_WORD[level]})`}`}>
            <BarGauge
              theme={theme}
              width={itemW}
              height={itemH}
              field={{ min, max, thresholds: grafanaThresholds(one.options.thresholds, plain) }}
              display={display}
              value={{ ...grafanaDisplay(theme, shown, one.value, plain, one.name), percent: scaleShare(one.value ?? min, min, max) }}
              orientation={vertical ? VizOrientation.Vertical : VizOrientation.Horizontal}
              displayMode={mode}
            />
          </div>
        );
      })}
      <LevelLegend theme={theme} levels={levelsIn(values.map((v) => ({ name: undefined, level: showValue(v.value, v.options).level })))} />
    </div>
  );
};

/** The type of Grafana of the type of a field of a frame */
const GRAFANA_TYPE = { time: FieldType.time, number: FieldType.number, string: FieldType.string, boolean: FieldType.boolean } as const;

/** A table: the Table of @grafana/ui, with one row for each series, its labels and its value. With transformations, it shows the frames of the transformations. */
const TablePanel = ({ panel, series, frames, theme, width, height }: Omit<PanelDrawProps, "answer" | "range"> & { readonly series: readonly SeriesRow[]; readonly frames: readonly PanelFrame[] | undefined }): ReactNode => {
  const byName = panel.options["sort"] === "name";
  const config = useMemo(() => fieldConfigOf(panel), [panel]);
  const frame = useMemo(() => {
    let data: DataFrame;
    if (frames !== undefined) {
      const first = frames[0];
      if (first === undefined) return undefined;
      data = toDataFrame({ name: first.name, fields: first.fields.map((f) => ({ name: f.name, type: GRAFANA_TYPE[f.type], values: [...f.values], ...(f.labels === undefined ? {} : { labels: { ...f.labels } }) })) });
    } else {
      const rows = reducedOf(panel, series).sort((a, b) => (byName ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : (b.value ?? -Infinity) - (a.value ?? -Infinity)));
      const keys = [...new Set(rows.flatMap((r) => Object.keys(r.series.labels)))].filter((k) => k !== "__name__").sort();
      data = toDataFrame({
        fields: [
          ...keys.map((key) => ({ name: key, type: FieldType.string, values: rows.map((r) => r.series.labels[key] ?? "") })),
          { name: "Value", type: FieldType.number, values: rows.map((r) => r.value ?? null) },
        ],
      });
    }
    const [done] = applyFieldOverrides({ data: [data], fieldConfig: { defaults: {}, overrides: [] }, replaceVariables: (v: string) => v, theme, timeZone: "browser" });
    return done === undefined ? undefined : withFieldOptions([done], config, theme, false)[0];
  }, [series, frames, theme, config, byName, panel.options["reduce"]]);
  if (frame === undefined || (frames === undefined && series.length === 0)) return <Empty theme={theme}>{frames === undefined ? "The query gives no series in this range." : "The transformations give no frame."}</Empty>;
  // The default least width of a column is 150 px: a narrow panel then hides its last columns.
  const more = frames !== undefined && frames.length > 1;
  const tableHeight = more ? Math.max(40, height - 20) : height;
  return (
    <>
      {more ? (
        <p data-testid="frames-note" style={{ margin: 0, height: 20, color: colorsOf(theme).muted, fontSize: theme.typography.bodySmall.fontSize }}>
          {`The table shows frame 1 of ${frames.length}. A Join or Reduce transformation makes one frame.`}
        </p>
      ) : null}
      <Table data={frame} width={width} height={tableHeight} columnMinWidth={Math.max(40, Math.floor(width / (frame.fields.length + 1)))} ariaLabel={panel.title || "Table"} />
    </>
  );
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
  const c = colorsOf(theme);
  const each = Math.floor(width / values.length);
  const size = Math.max(40, Math.min(each, height));
  const r = size / 2 - 6;
  const start = (-2 * Math.PI) / 3;
  const whole = (4 * Math.PI) / 3;
  return (
    <div style={{ display: "flex", justifyContent: "space-around" }}>
      {values.map((one) => {
        const min = one.options.min ?? 0;
        const max = one.options.max ?? 1;
        const share = scaleShare(one.value ?? min, min, max);
        const shown = showValue(one.value, one.options, { min, max });
        const state = { level: shown.level };
        const text = shown.text;
        return (
          <svg key={one.name} role="img" aria-label={`${one.name}: ${text}${state.level === undefined ? "" : `, ${LEVEL_WORD[state.level]}`}`} width={each} height={size} data-gauge={one.name}>
            <title>{`${one.name}: ${text}`}</title>
            <path d={arcPath(each / 2, size / 2 + 6, r, r * 0.78, start, start + whole)} fill={c.border} />
            {share > 0 ? <path data-share={share.toFixed(3)} d={arcPath(each / 2, size / 2 + 6, r, r * 0.78, start, start + whole * share)} fill={shown.color === undefined ? levelColor(theme, state.level, "green") : theme.visualization.getColorByName(shown.color)} /> : null}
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
  const write = writerOf(panel);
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
              <title>{`${slice.name}: ${write(slice.value)}, ${shareText(slice.share, 1)}`}</title>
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

/** The box of the time range in an SVG chart, behind its cells. The marks of the events take their places from it. */
const TimePlot = ({ x, width, height }: { readonly x: number; readonly width: number; readonly height: number }): ReactNode => (
  <rect data-time-plot="" x={x} y={0} width={Math.max(0, width)} height={height} fill="transparent" />
);

/** The rows of a timeline: a name on the left, and a band of the range on the right */
const RowFrame = ({ width, label, rows, children }: { readonly width: number; readonly label: string; readonly rows: number; readonly children: (band: number, row: number) => ReactNode }): ReactNode => {
  const row = 24;
  const band = width - nameWidth(width) - 4;
  return (
    <svg role="img" aria-label={label} width={width} height={rows * (row + 4)}>
      <TimePlot x={width - band} width={band} height={rows * (row + 4)} />
      {children(band, row)}
    </svg>
  );
};

/** A state timeline: the spans of the states of each series as bands, each with its value or name and its level */
const StateTimelinePanel = ({ panel, series, range, theme, width }: Omit<PanelDrawProps, "answer" | "height"> & { readonly series: readonly SeriesRow[] }): ReactNode => {
  const timeText = useTimeText();
  const shown = series.slice(0, 12);
  const config = fieldConfigOf(panel);
  const options = shown.map((one) => seriesOptions(config, one.labels));
  const runs = shown.map((one, i) => runsOf(one.points, stateFor(options[i] ?? config.defaults)));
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
                const text = stateText(run, run.value, (value) => showValue(value, options[i] ?? config.defaults).text);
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
  const timeText = useTimeText();
  const shown = series.slice(0, 12);
  if (shown.length === 0) return <Empty theme={theme}>The query gives no series in this range.</Empty>;
  const config = fieldConfigOf(panel);
  const options = shown.map((one) => seriesOptions(config, one.labels));
  const columns = numberOption(panel, "columns", 24);
  const cells = shown.map((one, i) => cellsOf(one.points, range.fromMs, range.toMs, columns).map((cell) => ({ ...cell, ...stateFor(options[i] ?? config.defaults)(cell.value) })));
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
                    <title>{`${stateText(cell, cell.value, (value) => showValue(value, options[i] ?? config.defaults).text)} at ${timeText(cell.fromMs)}`}</title>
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
  const timeText = useTimeText();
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
  const unit = writerOf(panel);
  return (
    <>
      <svg role="img" aria-label={`Heatmap of ${shown.length} series`} width={width} height={shown.length * row}>
        <TimePlot x={left + 4} width={band} height={shown.length * row} />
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
                <title>{`${panelSeriesName(one.labels)}: ${unit(cell.value)} at ${timeText(cell.fromMs)}`}</title>
              </rect>
            ))}
          </g>
        ))}
      </svg>
      <p style={{ margin: "4px 0 0", color: c.muted, fontSize: theme.typography.bodySmall.fontSize }}>
        Light: {unit(low)} · Dark: {unit(high)}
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
  const unit = writerOf(panel);
  const color = theme.visualization.getColorByName("blue");
  return (
    <svg role="img" aria-label={`Histogram of ${bins.length} bins`} width={width} height={plot + 20}>
      {bins.map((bin, i) => {
        const h = most === 0 ? 0 : (bin.count / most) * plot;
        return (
          <rect key={bin.from} data-bin={bin.count} x={i * w + 1} y={plot - h} width={Math.max(1, w - 2)} height={h} fill={color} opacity={0.85}>
            <title>{`${unit(bin.from)} to ${unit(bin.to)}: ${bin.count}`}</title>
          </rect>
        );
      })}
      <line x1={0} x2={width} y1={plot} y2={plot} stroke={c.border} />
      <text x={0} y={plot + 14} fill={c.muted} fontSize={11}>
        {unit(bins[0]?.from)}
      </text>
      <text x={width} y={plot + 14} textAnchor="end" fill={c.muted} fontSize={11}>
        {unit(bins.at(-1)?.to)}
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
  const unit = writerOf(panel);
  const xUnit = typeof panel.options["xUnit"] === "string" ? panel.options["xUnit"] : undefined;
  return (
    <svg role="img" aria-label={`XY chart of ${sets.length} series against ${xName}`} width={width} height={height}>
      <line x1={pad} x2={width} y1={height - pad} y2={height - pad} stroke={c.border} />
      <line x1={pad} x2={pad} y1={0} y2={height - pad} stroke={c.border} />
      {sets.map((set, i) => (
        <g key={set.name} data-xy={set.name} fill={theme.visualization.getColorByName(colorOf(i + 1))}>
          {set.pairs.map(([x, y], k) => (
            <circle key={k} cx={sx(x)} cy={sy(y)} r={3}>
              <title>{`${set.name}: ${unit(y)} at ${xName} ${formatValue(x, xUnit)}`}</title>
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
  const unit = writerOf(panel);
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
              <title>{`${edge.from} to ${edge.to}: ${unit(edge.value)}`}</title>
            </line>
          </g>
        );
      })}
      {graph.nodes.map((one) => {
        const [x, y] = place.get(one.id) ?? [0, 0];
        return (
          <g key={one.id} data-node={one.id}>
            <circle cx={x} cy={y} r={node} fill={c.canvas} stroke={theme.visualization.getColorByName("green")} strokeWidth={2}>
              <title>{`${one.id}: ${unit(one.total)}`}</title>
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
  const timeText = useTimeText();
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
    <svg role="img" aria-label={`Flame graph of ${graph.profiles} profiles, ${profileValueText(graph.root.total, graph.sampleUnit)} of ${graph.sampleType || "values"}`} width={width} height={depth * row}>
      {rects.map((rect) => {
        const w = rect.width * width;
        return (
          <g key={rect.path.join(".")} data-frame={rect.node.name}>
            <rect x={rect.x * width} y={rect.depth * row} width={Math.max(1, w - 1)} height={row - 1} fill={`hsl(${frameHue(rect.node.name)} ${dark ? "60%" : "80%"} ${dark ? "40%" : "62%"})`}>
              <title>{`${rect.node.name}: ${profileValueText(rect.node.total, graph.sampleUnit)} (${shareText(rect.node.total, graph.root.total)}), self ${profileValueText(rect.node.self, graph.sampleUnit)}`}</title>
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

/** The last line of a list that has more rows than its limit */
const MoreRows = ({ more, theme }: { readonly more: number; readonly theme: GrafanaTheme2 }): ReactNode => (more === 0 ? null : <p style={{ margin: "4px 0 0", color: colorsOf(theme).muted }}>{`${more} more`}</p>);

/** An alert list panel: each alert with the word of its state, its rule, its labels and the start of the state */
const AlertListPanel = ({ panel, rules, unread, theme }: { readonly panel: DashboardPanel; readonly rules: readonly AlertRuleRow[]; readonly unread: number; readonly theme: GrafanaTheme2 }): ReactNode => {
  const zone = useContext(ZoneContext);
  const { rows, more } = useMemo(() => alertRows(rules, panel.options), [rules, panel.options]);
  // An unknown rule can fire, so the panel does not tell that no alert has a state of the list.
  const unknown = alertCounts({ rules }).unknown + unread;
  if (rules.length + unread === 0) return <Empty theme={theme}>The sink has no alert rules.</Empty>;
  if (rows.length + unknown === 0) return <Empty theme={theme}>No alert has a state of this list.</Empty>;
  const c = colorsOf(theme);
  return (
    <div style={{ fontSize: theme.typography.bodySmall.fontSize }}>
      <ol aria-label="Alerts" style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {rows.map(({ rule, instance }) => {
          const labels = labelsText(instance.labels);
          return (
            <li key={`${rule.id} ${instance.instance}`} data-alert={instance.state} style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr)", gap: "2px 8px", alignItems: "center", padding: "4px 0", borderBottom: `1px solid ${c.border}` }}>
              <Badge color={STATE_BADGE[instance.state].color} text={STATE_BADGE[instance.state].text} style={BADGE} />
              <strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{rule.title}</strong>
              <span style={{ gridColumn: "1 / span 2", color: c.muted, overflowWrap: "anywhere" }}>
                {labels === "" ? "" : `${labels} · `}
                {`since ${zonedText(instance.sinceMs, zone).slice(0, 16)}`}
                {instance.silencedBy.length > 0 ? " · silenced" : ""}
                {instance.error === null ? "" : ` · ${instance.error}`}
              </span>
            </li>
          );
        })}
      </ol>
      <MoreRows more={more} theme={theme} />
      {unknown === 0 ? null : (
        <p data-alert-unknown={unknown} style={{ margin: "4px 0 0", color: c.muted }}>
          {unknown === 1 ? "1 rule has an unknown state" : `${unknown} rules have an unknown state`}
        </p>
      )}
    </div>
  );
};

/** A dashboard list panel: each dashboard with its star and its tags. A click on a title opens the dashboard. */
const DashboardListPanel = ({ panel, dashboards, theme, onOpen }: { readonly panel: DashboardPanel; readonly dashboards: DashboardCards; readonly theme: GrafanaTheme2; readonly onOpen: ((uid: string) => void) | undefined }): ReactNode => {
  const { rows, more } = useMemo(() => dashboardRows(dashboards, panel.options), [dashboards, panel.options]);
  if (rows.length === 0) return <Empty theme={theme}>No dashboard agrees with this list.</Empty>;
  const c = colorsOf(theme);
  return (
    <div style={{ fontSize: theme.typography.bodySmall.fontSize }}>
      <ul aria-label="Dashboards" style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {rows.map((card) => (
          <li key={card.uid} data-dashboard={card.uid} style={{ display: "flex", flexWrap: "wrap", gap: "2px 8px", alignItems: "center", padding: "4px 0", borderBottom: `1px solid ${c.border}` }}>
            {onOpen === undefined ? (
              <span>{card.title}</span>
            ) : (
              <button type="button" onClick={() => onOpen(card.uid)} style={{ padding: 0, border: 0, background: "none", color: c.link, cursor: "pointer", textAlign: "left" }}>
                {card.title}
              </button>
            )}
            {card.starred ? <span style={{ color: c.muted }}>starred</span> : null}
            {card.tags.length === 0 ? null : <span style={{ color: c.muted, overflowWrap: "anywhere" }}>{card.tags.join(", ")}</span>}
          </li>
        ))}
      </ul>
      <MoreRows more={more} theme={theme} />
    </div>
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
export const PanelDraw = ({ panel, answer, range, theme, width, height, onOpenDashboard }: PanelDrawProps): ReactNode => {
  if (width <= 0 || height <= 0) return null;
  if (panel.type === "text") return <TextPanel panel={panel} theme={theme} />;
  if (answer.kind === "logs") return <LogsPanel panel={panel} rows={answer.rows} theme={theme} />;
  if (answer.kind === "traces") return <TracesPanel rows={answer.rows} theme={theme} />;
  if (answer.kind === "flame") return <FlamePanel answer={answer} theme={theme} width={width} />;
  if (answer.kind === "alerts") return <AlertListPanel panel={panel} rules={answer.rules} unread={answer.unread ?? 0} theme={theme} />;
  if (answer.kind === "dashboards") return <DashboardListPanel panel={panel} dashboards={answer.dashboards} theme={theme} onOpen={onOpenDashboard} />;
  if (panel.type === "dashlist") return <Empty theme={theme}>This page gives no list of dashboards.</Empty>;
  if (answer.kind === "none") return <Empty theme={theme}>The panel has no query.</Empty>;
  const transformed = transformAnswer(panel, answer);
  const series = transformed.answer.kind === "series" ? transformed.answer.result.series : [];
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
      return <TablePanel {...base} frames={transformed.frames} />;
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
