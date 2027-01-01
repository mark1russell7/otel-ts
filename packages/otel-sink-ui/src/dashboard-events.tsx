/**
 * The events on the time panels of a dashboard. The page turns them on with the option `events` of the mount. Then
 * each panel with a time axis has the bar of the kinds, the marks and the regions of `EventsOnChart`. The panels of one
 * time range share one read of the route `chart-events`. After a change of a note, each panel reads the events again.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { context, trace, type Context } from "@opentelemetry/api";
import { useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { ChartEventsContext, EVENT_BAR_PX, EventsOnChart, type ChartEventSettings } from "./chart-events-view.tsx";
import { EVENTS_CALL, type DashboardEvents, type EventsFailure } from "./chart-events.ts";
import { traceIdsOf, type DashboardQuery } from "./dashboard.ts";
import type { LiveSignal } from "./live-panels.ts";
import { problemOf, type SinkQuery, type TimeRange } from "./model.ts";
import { TIME_PANEL_IDS, type PanelTypeId } from "./panel-types.ts";
import { pageContext, tracedCall } from "./telemetry.ts";

/** The panel types that show the events */
const TIME_PANELS: ReadonlySet<PanelTypeId> = new Set<PanelTypeId>(TIME_PANEL_IDS);

/** The least height of the chart under the bar of the kinds, in pixels */
const LEAST_CHART_PX = 40;

/**
 * This function gives a query function that sends equal reads one time while the first one runs: a second read with the
 * same parameters gets the promise of the first one. An answer does not stay after its end, so a later chart gets fresh
 * events.
 */
export const sharedReads = (read: SinkQuery): SinkQuery => {
  const running = new Map<string, Promise<unknown>>();
  return (route, params) => {
    const key = JSON.stringify([route, params]);
    const known = running.get(key);
    if (known !== undefined) return known;
    const answer = read(route, params).finally(() => running.delete(key));
    running.set(key, answer);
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
  /** The clock of the wall, for the time of a failure */
  readonly now: () => number;
}

/** The names of the changes of a note in the span of the write */
const NOTE_OPERATIONS = { POST: "add note", PUT: "change note", DELETE: "delete note" } as const;

/** This hook gives the settings of the events for the panels of a dashboard, or undefined when the page gives none. */
export const useDashboardEvents = ({ events, query, traceparent, reload, now }: DashboardEventsInput): ChartEventSettings | undefined => {
  const [written, setWritten] = useState(0);
  // The page can give new functions at each render. A new function does not read the events again.
  const latest = useRef({ events, traceparent, now });
  latest.current = { events, traceparent, now };
  const on = events !== undefined;
  const service = events?.service ?? "";
  const names = events?.names?.join(",");
  const writes = events?.write !== undefined;
  const traces = events?.onTrace !== undefined;
  return useMemo((): ChartEventSettings | undefined => {
    if (!on) return undefined;
    const from = (): Context => pageContext(latest.current.traceparent);
    /** One call of the page with a span of its own. The page gets the trace of that span, and the record of a failure. */
    const send = <T,>(operation: EventsFailure["operation"], parent: Context, work: (sent: string) => Promise<T>): Promise<T> => {
      let ids: ReturnType<typeof traceIdsOf>;
      return tracedCall({ operation, from: parent }, ({ traceparent: sent }) => {
        ids = traceIdsOf(sent);
        return work(sent);
      }).catch((error: unknown) => {
        const { events: page, now: time } = latest.current;
        page?.onFailure?.({ kind: "events-failure", operation, message: problemOf(error), traceId: ids?.traceId ?? "", spanId: ids?.spanId ?? "", atMs: time() });
        throw error;
      });
    };
    return {
      from,
      query: sharedReads((_route, params) => {
        // The draw of the events is active here. With no context manager there is no active span, and the page gives the parent.
        const active = context.active();
        return send("chart-events", trace.getSpanContext(active) === undefined ? from() : active, (sent) => query("chart-events", params, { traceparent: sent, panel: EVENTS_CALL }));
      }),
      service,
      reload: reload + written,
      names: names === undefined ? undefined : names.split(","),
      write: writes
        ? async (request) => {
            const answer = await send(NOTE_OPERATIONS[request.method], from(), async (sent) => latest.current.events?.write?.(request, { traceparent: sent }));
            setWritten((n) => n + 1);
            return answer;
          }
        : undefined,
      onTrace: traces ? (traceId) => latest.current.events?.onTrace?.(traceId) : undefined,
    };
  }, [on, query, service, names, writes, traces, reload, written]);
};

/** This function gives the signals of the events that a panel shows in the live mode, for `liveRange`. */
export const eventSignals = (type: PanelTypeId, settings: ChartEventSettings | undefined): readonly LiveSignal[] => (settings !== undefined && TIME_PANELS.has(type) ? ["events"] : []);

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
