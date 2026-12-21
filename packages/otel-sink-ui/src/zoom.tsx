/**
 * The drag to zoom of the charts. The page gives the function that gets the times of a drag, and each chart of the
 * views adds the part `ChartZoom` to its uPlot configuration.
 */
import { type UPlotConfigBuilder, ZoomPlugin } from "@grafana/ui";
import { createContext, useCallback, useContext, useRef, type Context, type ReactNode } from "react";

/** The function that gets the start and the end of a drag on a chart, in milliseconds since the epoch */
export type OnChartRange = (fromMs: number, toMs: number) => void;

/** The context that gives the charts the function of the page. With no function, a drag on a chart does nothing. */
export const ChartRangeContext: Context<OnChartRange | undefined> = createContext<OnChartRange | undefined>(undefined);

/**
 * This part connects a chart to the function of `ChartRangeContext`. A drag over the chart gives its start and end
 * times. A double click gives the range of a zoom out. The part keeps one hook in the uPlot configuration, also when
 * the function changes, because the plugin adds its hooks again for each new function.
 */
export const ChartZoom = ({ config }: { readonly config: UPlotConfigBuilder }): ReactNode => {
  const onRange = useContext(ChartRangeContext);
  const latest = useRef(onRange);
  latest.current = onRange;
  const onZoom = useCallback((range: { from: number; to: number }) => latest.current?.(range.from, range.to), []);
  return <ZoomPlugin config={config} onZoom={onZoom} />;
};
