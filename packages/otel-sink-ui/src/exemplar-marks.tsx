/**
 * The marks of the exemplars on a chart. Each mark is a diamond at the time and the value of its exemplar, in the color
 * of its series. A click on a mark opens its trace. The marks use `EventsCanvas` of @grafana/ui, as the exemplars of
 * the time series panel of Grafana do.
 */
import { FieldType, toDataFrame, type DataFrame } from "@grafana/data";
import { EventsCanvas, type UPlotConfigBuilder } from "@grafana/ui";
import { useCallback, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { MARK_SIZE, markPlace, type ExemplarMark } from "./exemplars.ts";

interface ExemplarMarksProps {
  readonly config: UPlotConfigBuilder;
  readonly marks: readonly ExemplarMark[];
  /** This function gives the color of the series of a mark, from its index. The index -1 is a mark of no series. */
  readonly color: (series: number) => string;
  /** This function gives the text of a mark for its button and its tooltip. */
  readonly text: (mark: ExemplarMark) => string;
  readonly onOpen: (mark: ExemplarMark) => void;
}

/** The parts of a uPlot chart that the marks read */
interface Plot {
  readonly scales: Readonly<Record<string, unknown>>;
  /** The series of the chart. The first one is the time. */
  readonly series: readonly { readonly scale?: string | undefined }[];
  /** The plot box in canvas pixels */
  readonly bbox: { readonly width: number; readonly height: number };
  /** This function gives the place of a value on a scale, in CSS pixels from the plot box. */
  valToPos(value: number, scale: string): number;
}

/**
 * The scale of the values of a mark: the scale of its series, else the scale of the first series, else the first scale
 * that is not `x` or `y`, as in the exemplars of Grafana. Grafana gives a scale the name of its unit.
 */
const valueScale = (u: Plot, series: number): string | undefined =>
  (series >= 0 ? u.series[series + 1]?.scale : undefined) ?? u.series[1]?.scale ?? Object.keys(u.scales).find((key) => key !== "x" && key !== "y");

/** The marks of the exemplars of one chart, over its plot box */
export const ExemplarMarks = ({ config, marks, color, text, onOpen }: ExemplarMarksProps): ReactNode => {
  const plot = useRef<Plot | undefined>(undefined);
  useLayoutEffect(() => {
    config.addHook("init", (u) => {
      plot.current = u;
    });
  }, [config]);
  // One frame of events: the index of each mark. EventsCanvas draws each row again after each draw of the chart.
  const events = useMemo<DataFrame[]>(() => [toDataFrame({ name: "exemplars", fields: [{ name: "mark", type: FieldType.number, values: marks.map((_, i) => i) }] })], [marks]);
  const place = useCallback(
    (frame: DataFrame, row: number) => {
      const u = plot.current;
      const mark = marks[frame.fields[0]?.values[row] as number];
      const scale = u === undefined || mark === undefined ? undefined : valueScale(u, mark.series);
      if (u === undefined || mark === undefined || scale === undefined) return undefined;
      const ratio = window.devicePixelRatio || 1;
      return markPlace(u.valToPos(mark.timeMs, "x"), u.valToPos(mark.value, scale), u.bbox.width / ratio, u.bbox.height / ratio);
    },
    [marks],
  );
  const render = useCallback(
    (frame: DataFrame, row: number) => {
      const mark = marks[frame.fields[0]?.values[row] as number];
      if (mark === undefined) return null;
      const label = text(mark);
      return (
        <button
          type="button"
          data-exemplar={mark.traceId}
          aria-label={label}
          title={label}
          onClick={() => onOpen(mark)}
          style={{
            position: "absolute",
            width: MARK_SIZE,
            height: MARK_SIZE,
            left: 0,
            top: 0,
            padding: 0,
            border: "1px solid rgba(0, 0, 0, 0.6)",
            background: color(mark.series),
            transform: "translate(-50%, -50%) rotate(45deg)",
            cursor: "pointer",
          }}
        />
      );
    },
    [marks, color, text, onOpen],
  );
  return <EventsCanvas id="exemplars" config={config} events={events} mapEventToXYCoords={place} renderEventMarker={render} />;
};
