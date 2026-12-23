/**
 * The telemetry of the views, with no React. Each query gets a span and a point of its duration. Each panel draw and
 * each link open gets a span. Each failed read gets an error record and a log record in the context of its span.
 *
 * The views use the global providers of the OpenTelemetry API. They register no tracer, meter, logger, context
 * manager or propagator: the page starts the SDK, for example with `init()` of `@mark1russell7/otel-ts`. That SDK
 * keeps the context across each `await` in a browser. With no SDK, each record goes to the no-op of the API.
 */
import { context, isSpanContextValid, metrics, SpanKind, SpanStatusCode, trace, TraceFlags, type Attributes, type Context, type Histogram, type Link, type MeterProvider, type Span } from "@opentelemetry/api";
import { realClock, type Clock } from "@mark1russell7/algebra/clock";
import { callTrace, type CallTrace } from "@mark1russell7/otel-ts/call-trace";
import { redactText, reportError } from "@mark1russell7/otel-ts/error";
import { errorType } from "@mark1russell7/otel-ts/error-kind";
import {
  ATTR_DB_OPERATION_NAME,
  ATTR_DB_QUERY_SUMMARY,
  ATTR_DB_QUERY_TEXT,
  ATTR_DB_SYSTEM_NAME,
  ATTR_ERROR_TYPE,
} from "@mark1russell7/otel-ts/semconv";
import { traceIdsOf } from "./dashboard.ts";
import type { SinkQuery } from "./model.ts";
import { SINK_TOO_OLD, tooOldOf } from "./too-old.ts";

/** The name of the scope of the spans, the metric and the log records of the views */
export const TELEMETRY_SCOPE = "@mark1russell7/otel-sink-ui";

/** The value of `db.system.name` for the queries of an otel-sink. The conventions do not define it, so it is the lower-case name of the system. */
export const DB_SYSTEM_NAME_VALUE_OTEL_SINK = "otel-sink";

/** The value of `db.system.name` for the calls of the store of the dashboards. The page gives the store, so the name tells its part and not its product. */
export const DB_SYSTEM_NAME_VALUE_DASHBOARD_STORE = "dashboard-store";

/** The histogram of the duration of each query, in seconds, from the database conventions */
export const METRIC_DB_CLIENT_OPERATION_DURATION = "db.client.operation.duration";

/** The name of a panel of the views, on the span of each draw */
export const ATTR_PANEL = "otel_sink_ui.panel";

/** The id of the panel of a dashboard, on the span of its draw */
export const ATTR_DASHBOARD_PANEL = "otel_sink_ui.dashboard.panel";

/** The type of the panel of a dashboard, for example `timeseries`, on the span of its draw */
export const ATTR_DASHBOARD_PANEL_TYPE = "otel_sink_ui.dashboard.panel_type";

/** The name of the variable of a dashboard whose options a query loads, or that a person picks */
export const ATTR_DASHBOARD_VARIABLE = "otel_sink_ui.dashboard.variable";

/** The value `older` tells that a draw loads an older page of a list. */
export const ATTR_PAGE = "otel_sink_ui.page";

/** The value `true` tells that a newer draw of the same panel took the place of this draw before its data came. */
export const ATTR_DROPPED = "otel_sink_ui.dropped";

/** The source of a link open: `log` for a log record, `span` for a span link, `list` for a row of a list of traces */
export const ATTR_LINK_FROM = "otel_sink_ui.link.from";

/** The sources of a link open, as values of `otel_sink_ui.link.from` */
export type LinkFrom = "log" | "span" | "list" | "exemplar" | "profile";

/** The tab of the views that a user action opens */
export const ATTR_TAB = "otel_sink_ui.tab";

/** The kind of profile that a person chose: `cpu`, `alloc` or `inuse` */
export const ATTR_PROFILE_KIND = "otel_sink_ui.profile.kind";

/** The bucket boundaries of the duration histogram, in seconds, from the advice of the database conventions */
const DURATION_BUCKETS = [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 10];

const tracer = () => trace.getTracer(TELEMETRY_SCOPE);

/**
 * The histogram follows the global meter provider. The metrics API has no proxy provider: an instrument of the no-op
 * provider stays a no-op after the page registers its SDK. Thus the views make the histogram again after each change of
 * the provider.
 */
let histogramFrom: MeterProvider | undefined;
let histogram: Histogram | undefined;
const durationHistogram = (): Histogram => {
  const provider = metrics.getMeterProvider();
  if (histogram === undefined || provider !== histogramFrom) {
    histogram = provider.getMeter(TELEMETRY_SCOPE).createHistogram(METRIC_DB_CLIENT_OPERATION_DURATION, {
      description: "The duration of each query of the views to the sink",
      unit: "s",
      advice: { explicitBucketBoundaries: DURATION_BUCKETS },
    });
    histogramFrom = provider;
  }
  return histogram;
};

/** This function gives the `error.type` of a thrown value: `SINK_TOO_OLD` for a sink that is too old, else its kind, else the name of its class, else `_OTHER`. */
export const errorTypeOf = (error: unknown): string => (tooOldOf(error) === undefined ? errorType(error) : SINK_TOO_OLD);

/** The errors that have an error record. A failed query and the failed draw of its panel give one record, not two. */
const reported = new WeakSet<object>();

/**
 * This function marks `span` as failed with `error`. The first time for each error object, it also makes the error
 * record and emits its log record in the context of the span. The span, the log record and the metric have one `error.type`.
 */
const fail = (span: Span, from: Context, error: unknown, attributes: Readonly<Record<string, string>>): void => {
  const type = errorTypeOf(error);
  span.setAttribute(ATTR_ERROR_TYPE, type);
  const object = typeof error === "object" && error !== null ? error : undefined;
  if (object !== undefined && reported.has(object)) {
    span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? redactText(error.message) : "" });
    return;
  }
  if (object !== undefined) reported.add(object);
  reportError(error, { logger: TELEMETRY_SCOPE, from, attributes: { ...attributes, [ATTR_ERROR_TYPE]: type } });
  // `reportError` sets the type that it knows, and it does not know a sink that is too old.
  span.setAttribute(ATTR_ERROR_TYPE, type);
};

/** The options of `tracedQuery` */
export interface QueryTelemetryOptions {
  /** The monotonic clock of the duration. The default is the clock of the platform. A test gives a fake clock. */
  readonly clock?: Clock | undefined;
}

/** One call of a function of the page: a query of the sink, or a call of the store of the dashboards */
interface PageCall extends QueryTelemetryOptions {
  /** The value of `db.system.name`. The default is `otel-sink`. */
  readonly system?: string | undefined;
  /** The value of `db.operation.name`: the route of a query, or the operation of the store */
  readonly operation: string;
  /** The text of the query */
  readonly text?: unknown;
  /** More attributes of the span */
  readonly attributes?: Readonly<Record<string, string>> | undefined;
  /** The parent of the call. The default is the active context. */
  readonly from?: Context | undefined;
}

/**
 * This function runs one call of a function of the page. The call gets a CLIENT span with the names of the database
 * conventions, and a point of `db.client.operation.duration`. The page function runs with the span active, and it gets
 * the trace of the call for its request. With no SDK, that trace is new or the trace of `from`. A failed call gets
 * `error.type`, an error record and its log record. The function gives the answer and the error of the page as they are.
 */
export const tracedCall = <T>(call: PageCall, work: (trace: CallTrace) => Promise<T>): Promise<T> => {
  const clock = call.clock ?? realClock;
  const system = call.system ?? DB_SYSTEM_NAME_VALUE_OTEL_SINK;
  const parent = call.from ?? context.active();
  const summary = `${system === DB_SYSTEM_NAME_VALUE_OTEL_SINK ? "sink" : system} ${call.operation}`;
  const span = tracer().startSpan(
    summary,
    {
      kind: SpanKind.CLIENT,
      attributes: {
        [ATTR_DB_SYSTEM_NAME]: system,
        [ATTR_DB_OPERATION_NAME]: call.operation,
        [ATTR_DB_QUERY_SUMMARY]: summary,
        ...(typeof call.text === "string" && call.text !== "" ? { [ATTR_DB_QUERY_TEXT]: redactText(call.text) } : {}),
        ...call.attributes,
      },
    },
    parent,
  );
  const active = trace.setSpan(parent, span);
  const start = clock.now();
  const finish = (errorType: string | undefined): void => {
    const attributes = { [ATTR_DB_SYSTEM_NAME]: system, [ATTR_DB_OPERATION_NAME]: call.operation, ...(errorType === undefined ? {} : { [ATTR_ERROR_TYPE]: errorType }) };
    durationHistogram().record(Math.max(0, clock.now() - start) / 1000, attributes, active);
    span.end();
  };
  let answer: Promise<T>;
  try {
    answer = context.with(active, () => work(callTrace({ from: active })));
  } catch (error) {
    answer = Promise.reject(error);
  }
  return answer.then(
    (value) => {
      finish(undefined);
      return value;
    },
    (error: unknown) => {
      fail(span, active, error, { [ATTR_DB_OPERATION_NAME]: call.operation, ...call.attributes });
      finish(errorTypeOf(error));
      throw error;
    },
  );
};

/** This function wraps the query function of a page, so each query is a `tracedCall`. */
export const tracedQuery =
  (query: SinkQuery, options: QueryTelemetryOptions = {}): SinkQuery =>
  (route, params) =>
    tracedCall({ operation: route, text: params["query"], clock: options.clock }, () => query(route, params));

/**
 * This function gives the parent context of a call from the `traceparent` that the page gives. With none, or with a
 * text of another form, the parent is the active context.
 */
export const pageContext = (traceparent: (() => string) | undefined): Context => {
  const text = traceparent?.();
  const ids = text === undefined ? undefined : traceIdsOf(text);
  const active = context.active();
  if (text === undefined || ids === undefined) return active;
  return trace.setSpanContext(active, { ...ids, traceFlags: Number.parseInt(text.trim().slice(-2), 16), isRemote: true });
};

/** The draw of one panel: from the start of its load to the commit of its data or its problem */
export interface PanelDraw {
  /** The context of the draw, with its span active */
  readonly context: Context;
  /** This function runs `fn` in the context of the draw, so each query of `fn` is a child of the draw. */
  run<T>(fn: () => T): T;
  /**
   * This function marks the draw as failed, with an error record when the query did not give one. After the end of the
   * draw, the failure gets a span of its own under the draw. A dropped draw gives no record.
   */
  fail(error: unknown): void;
  /** This function ends the span of the draw. A second end does nothing. */
  end(): void;
  /** This function ends the span of a draw whose data came too late or never, with `otel_sink_ui.dropped`. */
  drop(): void;
}

/** The options of a draw */
export interface DrawOptions {
  /** `older` for the load of an older page of a list */
  readonly page?: "older" | undefined;
  /** More attributes of the span and of its error record */
  readonly attributes?: Readonly<Record<string, string>> | undefined;
  /** The parent of the draw. The default is the active context. */
  readonly from?: Context | undefined;
}

/** This function starts the span `draw <panel>` of one draw of a panel, in the active context. */
export const startDraw = (panel: string, options: DrawOptions = {}): PanelDraw => {
  const parent = options.from ?? context.active();
  const named = { [ATTR_PANEL]: panel, ...options.attributes };
  const start = (from: Context): Span =>
    tracer().startSpan(`draw ${panel}`, { kind: SpanKind.INTERNAL, attributes: { ...named, ...(options.page === undefined ? {} : { [ATTR_PAGE]: options.page }) } }, from);
  const span = start(parent);
  const active = trace.setSpan(parent, span);
  let open = true;
  let dropped = false;
  return {
    context: active,
    run: (fn) => context.with(active, fn),
    fail: (error) => {
      if (dropped) return;
      if (open) {
        fail(span, active, error, named);
        return;
      }
      const late = start(active);
      fail(late, trace.setSpan(active, late), error, named);
      late.end();
    },
    end: () => {
      if (!open) return;
      open = false;
      span.end();
    },
    drop: () => {
      if (!open) return;
      open = false;
      dropped = true;
      span.setAttribute(ATTR_DROPPED, true);
      span.end();
    },
  };
};

/** This function records one user action of the views as a span with no duration of its own, in the active context. */
export const userAction = (name: string, attributes: Attributes = {}, links: readonly Link[] = []): void => {
  tracer().startSpan(name, { kind: SpanKind.INTERNAL, attributes, links: [...links] }, context.active()).end();
};

/**
 * This function records a link open to a trace: the span `open trace` with `otel_sink_ui.link.from`. When the link
 * names a span too, the span of the open has an OpenTelemetry link to it, so a trace view finds the trace that the
 * person read.
 */
export const openTraceAction = (from: LinkFrom, traceId: string, spanId: string | undefined): void => {
  const target = { traceId, spanId: spanId ?? "", traceFlags: TraceFlags.NONE, isRemote: true };
  userAction("open trace", { [ATTR_LINK_FROM]: from }, isSpanContextValid(target) ? [{ context: target }] : []);
};
