/**
 * The mounts of the catalog components of the views. The record of each view names one of these functions in its field
 * `module`. A mount puts one view of the page of the sink views (the logs, the traces, the metrics, the profiles or the alerts) into
 * an element, with no tab bar. The host gives the props and the query function. The view makes each request through that
 * function. It gives each pick of a person to the host as the event `pick`: a trace, a span or a time range. Another block
 * can use a pick as its own props.
 *
 * This is the only module of the catalog that imports React and the Grafana packages.
 */
import { Component, useSyncExternalStore, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { App, type ViewPick } from "../app.tsx";
import { queryLog, type QueryLog } from "../inspector.ts";
import { problemOf, type SinkQuery, type TabId, type ThemeMode } from "../model.ts";
import { labelOf, startOf, type SinkPropsOf } from "./props.ts";
import {
  SINK_EMIT_MESSAGE,
  SINK_FAULT_MESSAGE,
  SINK_PROP_MESSAGE,
  SINK_QUERY_MESSAGE,
  SINK_RENDER_ATTRIBUTES,
  SINK_RENDER_METRICS,
  SINK_RENDER_SPAN,
  SINK_ROWS_MESSAGE,
  type SinkLogger,
  type SinkRenderCause,
  type SinkTelemetry,
} from "./telemetry.ts";
import { dataText, unreadableRows } from "./text.ts";

/** The input of a mount. It is the input of the mount contract of splay, with the query function of the host. */
export interface SinkMountInput<Props> {
  /** The props. They pass the JSON Schema of the record. */
  readonly props?: Props | null | undefined;
  /** The rows. A view takes none: its data comes through `query`. */
  readonly rows?: unknown;
  /** This function gets each event of the view. The event `pick` has the trace, the span and the time range that a person chose. */
  readonly emit: (event: string, payload?: unknown) => void;
  /** The color scheme at the mount. The view follows the property `color-scheme` of its element, and then the scheme of the system. */
  readonly theme: ThemeMode;
  /** The logger of the warnings. It is optional. */
  readonly logger?: SinkLogger | undefined;
  /** The tracer and the meter of the page. With none, a render records nothing. */
  readonly telemetry?: SinkTelemetry | undefined;
  /** The query function of the host: each request of the view goes through it. */
  readonly query: SinkQuery;
  /** The clock of the time ranges. The default is `Date.now`. */
  readonly now?: (() => number) | undefined;
}

/** A view in the element of a host, after its mount. */
export interface SinkMounted<Props> {
  /**
   * This function gives the view new props. The view starts again at them: a prop that the new props do not have gets its
   * default. The rows are ignored.
   */
  update(rows: unknown, props?: Props | null): void;
  /** This function removes the view, its nodes and its listeners. */
  destroy(): void;
}

/** The mount function of a view. */
export type SinkMount<V extends TabId> = (element: HTMLElement, input: SinkMountInput<SinkPropsOf[V]>) => SinkMounted<SinkPropsOf[V]>;

const DARK_QUERY = "(prefers-color-scheme: dark)";

/** This function gives the color scheme of an element: its property `color-scheme` when it names one, else the scheme of the system, else `fallback`. */
const schemeOf = (element: Element, media: MediaQueryList | undefined, fallback: ThemeMode): ThemeMode => {
  const words = (globalThis.getComputedStyle?.(element)?.colorScheme ?? "").split(/\s+/);
  const dark = words.includes("dark");
  const light = words.includes("light");
  if (dark !== light) return dark ? "dark" : "light";
  return media === undefined ? fallback : media.matches ? "dark" : "light";
};

const errorOf = (value: unknown): Error => (value instanceof Error ? value : new Error(typeof value === "string" ? value : problemOf(value)));

/** The text of the data of the view, for a person who does not see it. It follows the queries of the view. */
const DataText = ({ view, log }: { readonly view: TabId; readonly log: QueryLog }): ReactNode => {
  const records = useSyncExternalStore(log.subscribe, log.records);
  return (
    <details data-testid="sink-data-text" style={{ marginTop: 12 }}>
      <summary>The data as text</summary>
      <pre tabIndex={0} aria-label="The data of the view as text" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxWidth: "100%", margin: "8px 0 0", font: "inherit" }}>
        {dataText(view, records).join("\n")}
      </pre>
    </details>
  );
};

/** The boundary of the view: a render that throws shows a text, and the mount gets the error. */
class Boundary extends Component<{ readonly onFault: (error: unknown) => void; readonly children: ReactNode }, { readonly error: Error | undefined }> {
  override state: { readonly error: Error | undefined } = { error: undefined };
  static getDerivedStateFromError(error: unknown): { readonly error: Error } {
    return { error: errorOf(error) };
  }
  override componentDidCatch(error: unknown): void {
    this.props.onFault(error);
  }
  override render(): ReactNode {
    return this.state.error === undefined ? this.props.children : <p role="alert">The view cannot draw: {this.state.error.message}</p>;
  }
}

const mountView =
  <V extends TabId>(view: V): SinkMount<V> =>
  (element, input) => {
    const { emit, telemetry, now } = input;
    const host = element.ownerDocument.createElement("div");
    element.append(host);
    const root = createRoot(host);
    const counter = telemetry?.meter?.createCounter(SINK_RENDER_METRICS.renders, { description: "The renders of a view of the telemetry sink." });
    const histogram = telemetry?.meter?.createHistogram(SINK_RENDER_METRICS.duration, { unit: "s", description: "The time of one render of a view of the telemetry sink." });
    /** This function runs a step of the telemetry or the logger. A fault of the host in it never reaches the view. */
    const safely = (step: () => unknown): void => {
      try {
        step();
      } catch {
        // The host owns its telemetry. A view does not fail on it.
      }
    };
    const warn = (message: string, attributes: Readonly<Record<string, string>>): void =>
      safely(() => input.logger?.warn(message, { [SINK_RENDER_ATTRIBUTES.view]: view, ...attributes }));
    const query: SinkQuery = async (route, params) => {
      let answer: unknown;
      try {
        answer = await input.query(route, params);
      } catch (error) {
        warn(SINK_QUERY_MESSAGE, { [SINK_RENDER_ATTRIBUTES.route]: route, [SINK_RENDER_ATTRIBUTES.reason]: problemOf(error) });
        throw error;
      }
      const unreadable = unreadableRows(route, answer);
      if (unreadable > 0) warn(SINK_ROWS_MESSAGE, { [SINK_RENDER_ATTRIBUTES.route]: route, [SINK_RENDER_ATTRIBUTES.unreadable]: String(unreadable) });
      return answer;
    };
    const log = queryLog(query);
    const media = typeof globalThis.matchMedia === "function" ? globalThis.matchMedia(DARK_QUERY) : undefined;
    let props: SinkPropsOf[V] | null | undefined = input.props;
    let scheme: ThemeMode = input.theme;
    let generation = 0;
    let destroyed = false;
    let fault: unknown;
    const onPick = (pick: ViewPick): void => {
      try {
        emit("pick", pick);
      } catch (error) {
        warn(SINK_EMIT_MESSAGE, { [SINK_RENDER_ATTRIBUTES.reason]: problemOf(error) });
      }
    };
    const tree = (): ReactNode => {
      const { start } = startOf(view, props);
      return (
        <Boundary key={generation} onFault={(error) => void (fault = error)}>
          <section aria-label={labelOf(view, props)} data-sink-view={view} style={{ colorScheme: scheme, maxWidth: "100%" }}>
            <App query={log.query} mode={scheme} tab={view} only title={labelOf(view, props)} now={now} onPick={onPick} {...start}>
              <DataText view={view} log={log} />
            </App>
          </section>
        </Boundary>
      );
    };
    /** This function draws the view. It has one span and two metric points for each call. */
    const render = (cause: SinkRenderCause): void => {
      if (destroyed) return;
      let span: ReturnType<NonNullable<SinkTelemetry["tracer"]>["startSpan"]> | undefined;
      safely(() => void (span = telemetry?.tracer?.startSpan(SINK_RENDER_SPAN, { attributes: { [SINK_RENDER_ATTRIBUTES.view]: view, [SINK_RENDER_ATTRIBUTES.cause]: cause } })));
      if (cause !== "theme") {
        for (const problem of startOf(view, props).problems) warn(SINK_PROP_MESSAGE, { [SINK_RENDER_ATTRIBUTES.prop]: problem.prop, [SINK_RENDER_ATTRIBUTES.reason]: problem.reason });
      }
      const started = performance.now();
      fault = undefined;
      try {
        flushSync(() => root.render(tree()));
      } catch (error) {
        fault = error;
      }
      const seconds = (performance.now() - started) / 1000;
      const failed = fault !== undefined;
      const point = {
        [SINK_RENDER_ATTRIBUTES.view]: view,
        [SINK_RENDER_ATTRIBUTES.cause]: cause,
        [SINK_RENDER_ATTRIBUTES.state]: failed ? "fault" : "ready",
        ...(failed ? { [SINK_RENDER_ATTRIBUTES.error]: errorOf(fault).name } : {}),
      };
      if (failed) {
        const error = errorOf(fault);
        warn(SINK_FAULT_MESSAGE, { [SINK_RENDER_ATTRIBUTES.reason]: error.message });
        safely(() => span?.recordException(error));
        safely(() => span?.setStatus({ code: 2, message: error.message }));
      }
      safely(() => span?.setAttributes({ [SINK_RENDER_ATTRIBUTES.state]: point[SINK_RENDER_ATTRIBUTES.state] }));
      safely(() => span?.end());
      safely(() => counter?.add(1, point));
      safely(() => histogram?.record(seconds, point));
    };
    const onScheme = (): void => {
      const next = schemeOf(element, media, scheme);
      if (next === scheme) return;
      scheme = next;
      render("theme");
    };
    media?.addEventListener("change", onScheme);
    render("create");
    return {
      update(_rows, next): void {
        props = next;
        generation += 1;
        render("update");
      },
      destroy(): void {
        if (destroyed) return;
        media?.removeEventListener("change", onScheme);
        flushSync(() => root.unmount());
        destroyed = true;
        host.remove();
      },
    };
  };

/** This function puts the logs view into an element. The record `sink.logs` names it. */
export const mountSinkLogs: SinkMount<"logs"> = mountView("logs");

/** This function puts the traces view into an element. The record `sink.traces` names it. */
export const mountSinkTraces: SinkMount<"traces"> = mountView("traces");

/** This function puts the metrics view into an element. The record `sink.metrics` names it. */
export const mountSinkMetrics: SinkMount<"metrics"> = mountView("metrics");

/** This function puts the profiles view into an element. The record `sink.profiles` names it. */
export const mountSinkProfiles: SinkMount<"profiles"> = mountView("profiles");

/** This function puts the alerts view into an element. The record `sink.alerts` names it. */
export const mountSinkAlerts: SinkMount<"alerts"> = mountView("alerts");
