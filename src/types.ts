import type { ContextManager } from "@opentelemetry/api";
import type { StateTransition } from "page-lifecycle-tracker";

export type MetricsTemporality = "cumulative" | "delta";

/**
 * The names of the context managers of otel-ts. Each entry has some of them:
 * - "async": the `AsyncContextManager` of async-browser-context. Only in
 *   `@mark1russell7/otel-ts`, where it is the default. Its runtime patches
 *   `Promise.prototype.then`, the timers, the event listeners and other
 *   callback APIs, so their callbacks keep the active span. After a native
 *   `await`, the span stays only in code that the Vite plugin or the Babel
 *   preset of async-browser-context transforms. On Node.js, it uses the
 *   native `AsyncLocalStorage`.
 * - "zone": `ZoneContextManager` (zone.js). Only in
 *   `@mark1russell7/otel-ts/zone`, where it is the default. It keeps the
 *   active span across timers, events and `then` callbacks, but not after a
 *   native `await`.
 * - "stack": `StackContextManager`. In each entry, and the default of
 *   `@mark1russell7/otel-ts/core`. It patches nothing, and it keeps the active
 *   span only in synchronous code.
 */
export type ContextManagerName = "async" | "stack" | "zone";

/**
 * A value of the `contextManager` option: a name, or a `ContextManager`
 * instance of the app. `Name` is the names that the entry has.
 */
export type ContextManagerOption<Name extends ContextManagerName = ContextManagerName> =
  | Name
  | ContextManager;

/** How histogram instruments aggregate their measurements */
export type HistogramAggregation = "explicit" | "exponential";

/**
 * The configuration of `init()`. `Name` is the context manager names that the
 * entry has. Each entry exports `OtelTsConfig` with its own names.
 */
export interface OtelTsConfig<Name extends ContextManagerName = ContextManagerName> {
  /** OTLP HTTP endpoint. Default: "http://localhost:4318" */
  endpoint?: string;

  /** Service name for resource identification. Default: "frontend-app" */
  serviceName?: string;

  /** Service version. Default: "0.0.0" */
  serviceVersion?: string;

  /**
   * Sets the `service.instance.id` resource attribute, which Prometheus and
   * Mimir turn into the `instance` label. Every SDK instance must have its
   * own value, or many browsers write to the same metric series.
   * Default: a new random UUID v4 for every `init()` call (see
   * `createInstanceId()`), shared by the metrics, logs and traces resources.
   * Never persisted, never derived from the session ID.
   */
  serviceInstanceId?: string;

  /** Additional resource attributes */
  resourceAttributes?: Record<string, string>;

  /**
   * Put the browser attributes of the semantic conventions on the resource:
   * `browser.brands`, `browser.platform`, `browser.mobile`,
   * `browser.language` and `user_agent.original`, from `navigator`.
   * Default: true
   */
  browserAttributes?: boolean;

  // --- Tracing ---

  /** Enable tracing. Default: true */
  tracing?: boolean;

  /**
   * The context manager of the tracer provider. Default: "async" in
   * `@mark1russell7/otel-ts`, "zone" in `@mark1russell7/otel-ts/zone` and
   * "stack" in `@mark1russell7/otel-ts/core`.
   */
  contextManager?: ContextManagerOption<Name>;

  /**
   * Propagate trace context to these other origins. Requests to the origin of
   * the page always get it. Each origin in the list must allow the
   * `traceparent` header in its CORS preflight. Default: none
   */
  propagateTraceHeaderCorsUrls?: Array<string | RegExp>;

  // --- Metrics ---

  /** Enable metrics. Default: true */
  metrics?: boolean;

  /**
   * Metrics export interval in ms. Default: 15000. Telemetry is also flushed
   * whenever the page is hidden.
   */
  metricsExportIntervalMs?: number;

  /**
   * Aggregation temporality requested from the OTLP metrics exporter.
   * "cumulative" exports running totals; "delta" exports counters and
   * histograms as the change since the previous export (up-down counters stay
   * cumulative). Default: "cumulative"
   */
  metricsTemporality?: MetricsTemporality;

  /**
   * Aggregation for histogram instruments.
   * "explicit": explicit-bucket histograms, with the boundaries from the
   * instrument's advice or the SDK defaults. Every backend stores these.
   * "exponential": base-2 exponential histograms, for every histogram
   * instrument (advice boundaries are ignored). Mimir stores each one as a
   * single native-histogram series; this needs native-histogram ingestion
   * turned on (`native_histograms_ingestion_enabled`), or the data is lost.
   * Default: "explicit"
   */
  histogramAggregation?: HistogramAggregation;

  // --- Logs ---

  /** Enable logs. Default: true */
  logs?: boolean;

  // --- Auto-Instrumentations ---

  /** Enable document-load instrumentation. Default: true. Needs a DOM. */
  instrumentDocumentLoad?: boolean;

  /** Enable fetch instrumentation. Default: true */
  instrumentFetch?: boolean;

  /** Enable XMLHttpRequest instrumentation. Default: true */
  instrumentXhr?: boolean;

  /** Enable user-interaction instrumentation. Default: true. Needs a DOM. */
  instrumentUserInteraction?: boolean;

  /** Enable long-task instrumentation. Default: true */
  instrumentLongTask?: boolean;

  // --- The monitors of lag ---

  /**
   * Start the browser monitors of `@mark1russell7/lag` in a page: the lag of the main thread, the long animation
   * frames, the Web Vitals (INP, LCP, CLS) and the changes of the page lifecycle. Default: true. Needs a DOM.
   *
   * Their metrics go to the meter provider of the instance, with the route of the page in `url.template`. The code
   * of lag loads on demand after `init()`, so the entry chunk of an app does not have it. Give `false` when the app
   * starts the monitors itself with the entry `/lag`.
   */
  lagMonitors?: boolean | LagMonitorsOptions;

  // --- Faro ---

  /**
   * Enable Grafana Faro integration. Default: true. Faro starts only when
   * `faroCollectorUrl` is set and there is a DOM.
   */
  faro?: boolean;

  /**
   * Faro collector URL. Faro has nowhere to send data without it, so it does
   * not start. Omit for local OTLP-only mode.
   */
  faroCollectorUrl?: string;

  /** Faro app name. Defaults to serviceName. */
  faroAppName?: string;

  // --- Session ---

  /**
   * Enable session tracking. Default: true. The session ID lives in
   * sessionStorage (in memory where there is none) and rotates after 30
   * minutes without activity. When false, each `init()` call gets a new
   * random session ID that is not stored.
   *
   * The session ID is set as the `session.id` attribute of every log record
   * and span, never on the resource.
   */
  sessionTracking?: boolean;

  // --- Context keys ---

  /**
   * Copy the context keys to each span and each log record. Default: true.
   * The common keys (`enduser.id`, `session.id`, `request.id`, `record.id`)
   * and the keys of `defineContextKeys` that `withContext` put in the active
   * context become attributes. When false, otel-ts installs no processor of
   * the context keys, and only the session processor sets `session.id`.
   */
  contextAttributes?: boolean;
  /**
   * The values of the context keys for each span and each log record that no
   * `withContext` covers, for example the person of the page in `enduser.id`.
   * The automatic spans of a page (its load, a click, a fetch) start outside
   * each call of the app, so only this option gives them the person.
   *
   * A value is a string, or a function that `init()` calls at each span and
   * each log record. An attribute of the caller wins, then `withContext`, then
   * this option, then the session. Each key must be a defined context key:
   * else `init()` throws. The values go on no metric point and in no baggage.
   * With `contextAttributes: false`, they go nowhere. Default: none.
   */
  defaultContext?: DefaultContext;

  // --- Debug ---

  /** Emit the configuration as a debug log record of otel-ts when `init()` runs. Default: false */
  debug?: boolean;
}

/**
 * The default value of each context key: a string, or a function that gives the value of this moment. A function that
 * gives `undefined` or `null` adds no attribute, for example before a login.
 */
export type DefaultContext = Readonly<Record<string, string | null | undefined | (() => string | null | undefined)>>;

/**
 * The options of the monitors of lag that `init()` starts in a page. Each series of the monitors has the route of the
 * page in `url.template`. Its values are a closed set, so the number of series stays small: an id in a path does not
 * make a new series.
 */
export interface LagMonitorsOptions {
  /**
   * The closed set of the values of `url.template`: the routes of the app. A route that is not in the set becomes
   * `_OTHER`. Default: no routes, so each series has `_OTHER`.
   */
  readonly routes?: readonly string[];
  /**
   * The route of the page at the time of a value, for example the route template of the router of the app
   * (`/users/:id`). Default: `location.pathname`.
   */
  readonly route?: () => string | undefined;
  /**
   * The monitors that run. `full` starts each monitor. `phone` stops the monitors that cost a callback in each frame,
   * in each idle period or in each heartbeat, and it reads the memory each minute. `auto` gives `phone` to a phone and
   * `full` to each other device. Default: `full`. The entry `/lag` has the rule of each part (`LAG_PROFILE_PARTS`).
   */
  readonly profile?: "auto" | "full" | "phone";
}

export interface ResolvedConfig {
  endpoint: string;
  serviceName: string;
  serviceVersion: string;
  serviceInstanceId: string;
  resourceAttributes: Record<string, string>;
  browserAttributes: boolean;
  tracing: boolean;
  contextManager: ContextManagerOption;
  propagateTraceHeaderCorsUrls: Array<string | RegExp>;
  metrics: boolean;
  metricsExportIntervalMs: number;
  metricsTemporality: MetricsTemporality;
  histogramAggregation: HistogramAggregation;
  logs: boolean;
  instrumentDocumentLoad: boolean;
  instrumentFetch: boolean;
  instrumentXhr: boolean;
  instrumentUserInteraction: boolean;
  instrumentLongTask: boolean;
  /** The options of the monitors of lag, or undefined when they are off */
  lagMonitors: LagMonitorsOptions | undefined;
  faro: boolean;
  faroCollectorUrl: string | undefined;
  faroAppName: string | undefined;
  sessionTracking: boolean;
  contextAttributes: boolean;
  /** The reader of the default context: it gives no value when the option is not set */
  defaultContext: () => Record<string, string>;
  debug: boolean;
}

/** What started a flush */
export interface FlushCause {
  /**
   * The lifecycle transition that started the flush: to `hidden`, `frozen`
   * or `terminated` (page-lifecycle-tracker). Undefined for a call of
   * `forceFlush()` or `shutdown()`.
   */
  readonly transition?: StateTransition;
  /**
   * @deprecated otel-ts no longer passes the page event. It flushes in the
   * `export` phase of the shared lifecycle tracker, after the monitors of the
   * page recorded the transition, so a listener does not need the event.
   */
  readonly event?: Event;
}

export interface OtelTsInstance {
  /**
   * Flush pending telemetry and shut down all providers. Runs once; later
   * calls return the same promise.
   */
  shutdown(): Promise<void>;

  /**
   * Export pending telemetry now; providers keep running. Also runs
   * automatically whenever the page is hidden.
   */
  forceFlush(): Promise<void>;

  /**
   * Register a function that runs synchronously just before each flush:
   * every page hide, the shutdown when the page is discarded, and every
   * manual `forceFlush()` or `shutdown()`. Values it records go out in that
   * flush, whatever order the page's `pagehide` listeners run in (Chromium
   * runs window listeners in registration order). Listeners run in
   * registration order; one that throws doesn't stop the others or the
   * flush, and only the first error is logged. They don't run after
   * shutdown, and a returned promise isn't awaited.
   *
   * The listener gets the cause of the flush. For a page hide it has the
   * `visibilitychange` or `pagehide` event, so a listener can handle that
   * event before the flush even when its own listener of that event would
   * run too late, as in Chromium.
   *
   * @returns A function that removes the listener
   */
  onBeforeFlush(listener: (cause: FlushCause) => void): () => void;

  /**
   * Get the current session ID: the value the next log record or span gets.
   * Counts as activity, like emitting a log record or starting a span.
   */
  getSessionId(): string;

  /** Get a named Meter for creating instruments (histograms, gauges, counters) */
  getMeter(name: string): import("@opentelemetry/api").Meter;

  /** Get a named Logger for emitting log records */
  getLogger(name: string): import("@opentelemetry/api").Logger;
}
