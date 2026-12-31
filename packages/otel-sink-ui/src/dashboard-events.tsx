/**
 * The events on the time panels of a dashboard. The page turns them on with the option `events` of the mount. Then
 * each panel with a time axis has the bar of the kinds, the marks and the regions of `EventsOnChart`. The panels of one
 * time range share one read of the route `chart-events`. After a change of a note, each panel reads the events again.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { context, trace, type Context } from "@opentelemetry/api";
import { useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { ChartEventsContext, EVENT_BAR_PX, EventsOnChart, type ChartEventSettings } from "./chart-events-view.tsx";
import type { DashboardEvents } from "./chart-events.ts";
import type { DashboardQuery } from "./dashboard.ts";
import type { SinkQuery, TimeRange } from "./model.ts";
import type { PanelTypeId } from "./panel-types.ts";
import { pageContext, tracedCall } from "./telemetry.ts";

/** The id of the read of the events in the third argument of the query function. No panel has it, because a snapshot skips it. */
export const EVENTS_CALL = "$events";

/** The panel types with a time axis from the start to the end of the range */
const TIME_PANELS: ReadonlySet<PanelTypeId> = new Set<PanelTypeId>(["timeseries", "barchart", "state-timeline", "status-history", "heatmap"]);

/** The count of the ranges whose events stay. In the live mode, the panels of one dashboard can have different ranges. */
const KEPT_RANGES = 8;

/** The least height of the chart under the bar of the kinds, in pixels */
const LEAST_CHART_PX = 40;

/**
 * This function gives a query function that sends equal reads one time: a second read with the same parameters gets the
 * promise of the first one. A failed read does not stay, so the next chart with the same parameters reads again.
 */
export const sharedReads = (read: SinkQuery): SinkQuery => {
  const answers = new Map<string, Promise<unknown>>();
  return (route, params) => {
    const key = JSON.stringify([route, params]);
    const known = answers.get(key);
    if (known !== undefined) return known;
    const answer = read(route, params);
    answers.set(key, answer);
    answer.catch(() => {
      if (answers.get(key) === answer) answers.delete(key);
    });
    const oldest = answers.keys().next();
    if (answers.size > KEPT_RANGES && oldest.done !== true) answers.delete(oldest.value);
    return answer;
  };
};

/** The inputs of the events of a dashboard */
interface DashboardEventsInput {
  readonly events: DashboardEvents | undefined;
  readonly query: DashboardQuery;
  readonly traceparent: (() => string) | undefined;
  /** A new number reads the events again */
  readonly reload: number;
  /** This function gets the start and the end of each read. The dashboard does not refresh while a read runs. */
  readonly onLoading: (id: string, busy: boolean) => void;
}

/** The names of the changes of a note in the span of the write */
const NOTE_OPERATIONS = { POST: "add note", PUT: "change note", DELETE: "delete note" } as const;

/** This hook gives the settings of the events for the panels of a dashboard, or undefined when the page gives none. */
export const useDashboardEvents = ({ events, query, traceparent, reload, onLoading }: DashboardEventsInput): ChartEventSettings | undefined => {
  const [written, setWritten] = useState(0);
  // The page can give new functions at each render. A new function does not read the events again.
  const latest = useRef({ events, traceparent });
  latest.current = { events, traceparent };
  /** The count of the reads. It gives each read an id of its own. */
  const reads = useRef(0);
  const on = events !== undefined;
  const service = events?.service ?? "";
  const names = events?.names?.join(",");
  const writes = events?.write !== undefined;
  const traces = events?.onTrace !== undefined;
  return useMemo((): ChartEventSettings | undefined => {
    if (!on) return undefined;
    const from = (): Context => pageContext(latest.current.traceparent);
    return {
      from,
      query: sharedReads((route, params) => {
        // The draw of the events is active here. With no context manager there is no active span, and the page gives the parent.
        const active = context.active();
        const id = `${EVENTS_CALL} ${String(++reads.current)}`;
        onLoading(id, true);
        return tracedCall({ operation: route, from: trace.getSpanContext(active) === undefined ? from() : active }, ({ traceparent: sent }) =>
          query(route, params, { traceparent: sent, panel: EVENTS_CALL }),
        ).finally(() => onLoading(id, false));
      }),
      service,
      reload: reload + written,
      names: names === undefined ? undefined : names.split(","),
      write: writes
        ? async (request) => {
            const answer = await tracedCall({ operation: NOTE_OPERATIONS[request.method], from: from() }, async () => latest.current.events?.write?.(request));
            setWritten((n) => n + 1);
            return answer;
          }
        : undefined,
      onTrace: traces ? (traceId) => latest.current.events?.onTrace?.(traceId) : undefined,
    };
  }, [on, query, onLoading, service, names, writes, traces, reload, written]);
};

interface PanelEventsProps {
  readonly type: PanelTypeId;
  readonly range: TimeRange;
  readonly theme: GrafanaTheme2;
  readonly height: number;
  /** The draw of the panel for a height: the height of the panel without the bar of the kinds */
  readonly children: (height: number) => ReactNode;
}

/** A panel with the events of its range. A panel with no time axis, and a dashboard with no events, draw as they are. */
export const EventsOnPanel = ({ type, range, theme, height, children }: PanelEventsProps): ReactNode => {
  const settings = useContext(ChartEventsContext);
  if (settings === undefined || !TIME_PANELS.has(type)) return children(height);
  return (
    <EventsOnChart range={range} theme={theme} compact>
      {children(Math.max(LEAST_CHART_PX, height - EVENT_BAR_PX))}
    </EventsOnChart>
  );
};
