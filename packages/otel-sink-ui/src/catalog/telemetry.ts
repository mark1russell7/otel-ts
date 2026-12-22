/**
 * The telemetry of the render of a catalog view: one span and two metric points for each render. The types are the
 * parts of an OpenTelemetry tracer, meter and logger that a view uses, and they match the types of the mount contract of
 * `@mark1russell7/splay/catalog`. The entry has no import of a telemetry package: the host gives the tracer and the meter.
 */

/** The scope of the tracer, the meter and the logger of the views. */
export const SINK_VIEW_SCOPE = "@mark1russell7/otel-sink-ui/catalog";

/** The name of the span of one render of a view. The id of the view is an attribute, so the name has a low cardinality. */
export const SINK_RENDER_SPAN = "otel_sink_ui.view.render";

/** The names of the metrics of the render of a view. */
export const SINK_RENDER_METRICS = {
  /** The count of the renders, by view, cause, state and type of error. */
  renders: "otel_sink_ui.view.renders",
  /** The time of one render in seconds, by view, cause, state and type of error. */
  duration: "otel_sink_ui.view.render.duration",
} as const;

/** The names of the attributes of the span, the metric points and the log records of a view. */
export const SINK_RENDER_ATTRIBUTES = {
  /** The id of the view: `logs`, `traces`, `metrics`, `profiles` or `alerts`. */
  view: "otel_sink_ui.view",
  /** The cause of the render: `create`, `update` or `theme`. */
  cause: "otel_sink_ui.render.cause",
  /** The state after the render: `ready` or `fault`. */
  state: "otel_sink_ui.render.state",
  /** The type of the error of a render that throws. */
  error: "error.type",
  /** The route of the query of a log record. */
  route: "otel_sink_ui.route",
  /** The count of rows of an answer that the view cannot read. */
  unreadable: "otel_sink_ui.rows.unreadable",
  /** The prop that the view cannot use. */
  prop: "otel_sink_ui.prop",
  /** The reason in words. */
  reason: "otel_sink_ui.reason",
} as const;

/** The cause of a render: the mount, new props, or a new color scheme. */
export type SinkRenderCause = "create" | "update" | "theme";

/** The attributes of a span or a metric point. */
export type SinkAttributes = Readonly<Record<string, string | number>>;

/** The part of an OpenTelemetry span that a view uses. */
export interface SinkSpan {
  setAttributes(attributes: SinkAttributes): unknown;
  setStatus(status: { readonly code: number; readonly message?: string }): unknown;
  recordException(exception: Error | string): unknown;
  end(): void;
}

/** The part of an OpenTelemetry tracer that a view uses. */
export interface SinkTracer {
  startSpan(name: string, options?: { readonly attributes?: SinkAttributes }): SinkSpan;
}

/** The part of an OpenTelemetry counter that a view uses. */
export interface SinkCounter {
  add(value: number, attributes?: SinkAttributes): void;
}

/** The part of an OpenTelemetry histogram that a view uses. */
export interface SinkHistogram {
  record(value: number, attributes?: SinkAttributes): void;
}

/** The description of a metric. */
export interface SinkMetricOptions {
  readonly unit?: string;
  readonly description?: string;
  readonly advice?: { readonly explicitBucketBoundaries?: number[] };
}

/** The part of an OpenTelemetry meter that a view uses. */
export interface SinkMeter {
  createCounter(name: string, options?: SinkMetricOptions): SinkCounter;
  createHistogram(name: string, options?: SinkMetricOptions): SinkHistogram;
}

/** The tracer and the meter of the page. With none, a render records nothing. */
export interface SinkTelemetry {
  readonly tracer?: SinkTracer | undefined;
  readonly meter?: SinkMeter | undefined;
}

/** The logger of the warnings of a view. The logger of `diagnostics` of `@mark1russell7/otel-ts/log` fits it. */
export interface SinkLogger {
  /** This function records one warning with its attributes. It does not throw. */
  warn(message: string, attributes: Readonly<Record<string, string>>): void;
}

/** The body of the warning about a prop that a view cannot use. */
export const SINK_PROP_MESSAGE = "The view does not use a prop.";

/** The body of the warning about rows of an answer that a view cannot read. The view shows the other rows. */
export const SINK_ROWS_MESSAGE = "The view cannot read some rows of an answer.";

/** The body of the warning about a query that failed. The view shows the problem. */
export const SINK_QUERY_MESSAGE = "A query of the view failed.";

/** The body of the warning about a render that threw. The view shows a text in its place. */
export const SINK_FAULT_MESSAGE = "The view cannot draw.";

/** The body of the warning about an event handler of the host that threw. */
export const SINK_EMIT_MESSAGE = "The host of the view threw on an event.";
