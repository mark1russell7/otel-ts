import { context, logs, propagation, trace } from "@opentelemetry/api";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { LoggerProvider } from "@opentelemetry/sdk-logs";
import type { FlushCause, LagMonitorsOptions, OtelTsConfig, OtelTsInstance, ResolvedConfig } from "./types.js";
import { buildResource } from "./resource.js";
import { createSessionTracker } from "./session.js";
import type { SessionIdReader } from "./session-processors.js";
import { defaultContextReader } from "./default-context.js";
import { createInstanceId, randomUuid } from "./id.js";
import { setupTracing } from "./tracing.js";
import { claimContextRegistration } from "./context-propagator.js";
import { shareLoggerProvider, unshareLoggerProvider } from "./logs-api.js";
import {
  createContextManager,
  type EntryContextManagers,
} from "./context-manager.js";
import { setupMetrics } from "./metrics.js";
import { setupLogs } from "./logs.js";
import { lossMeters } from "./loss-meters.js";
import { setupFaro } from "./faro.js";
import { registerLifecycleHandlers } from "./lifecycle.js";
import { createBeforeFlushListeners } from "./before-flush.js";
import { diagnostics } from "./log.js";
import { runInSpan } from "./span-run.js";
import { hasDom } from "./env.js";
import {
  DEFAULT_METRICS_EXPORT_INTERVAL_MS,
  DEFAULT_OTLP_ENDPOINT,
  DEFAULT_SERVICE_NAME,
  DEFAULT_SERVICE_VERSION,
  SESSION_TTL_MS,
} from "./constants.js";

/** The scope of the diagnostics of a start */
const SCOPE = "@mark1russell7/otel-ts";

function resolveConfig(
  config: OtelTsConfig = {},
  managers: EntryContextManagers,
): ResolvedConfig {
  return {
    endpoint: config.endpoint ?? DEFAULT_OTLP_ENDPOINT,
    serviceName: config.serviceName ?? DEFAULT_SERVICE_NAME,
    serviceVersion: config.serviceVersion ?? DEFAULT_SERVICE_VERSION,
    // A new writer identity for every init(). An empty string would map to
    // an empty `instance` label, which is the same as none, so replace it too.
    serviceInstanceId: config.serviceInstanceId || createInstanceId(),
    resourceAttributes: config.resourceAttributes ?? {},
    browserAttributes: config.browserAttributes ?? true,
    tracing: config.tracing ?? true,
    contextManager: config.contextManager ?? managers.defaultName,
    // The same origin only, as in OpenTelemetry. Before, all origins got the
    // headers: a cross-origin request then needs a CORS preflight that allows
    // `traceparent`, and a server without it refuses the request.
    propagateTraceHeaderCorsUrls: config.propagateTraceHeaderCorsUrls ?? [],
    metrics: config.metrics ?? true,
    metricsExportIntervalMs:
      config.metricsExportIntervalMs ?? DEFAULT_METRICS_EXPORT_INTERVAL_MS,
    metricsTemporality: config.metricsTemporality ?? "cumulative",
    histogramAggregation: config.histogramAggregation ?? "explicit",
    logs: config.logs ?? true,
    instrumentDocumentLoad: config.instrumentDocumentLoad ?? true,
    instrumentFetch: config.instrumentFetch ?? true,
    instrumentXhr: config.instrumentXhr ?? true,
    instrumentUserInteraction: config.instrumentUserInteraction ?? true,
    instrumentLongTask: config.instrumentLongTask ?? true,
    lagMonitors: lagMonitorsOf(config.lagMonitors),
    faro: config.faro ?? true,
    faroCollectorUrl: config.faroCollectorUrl,
    faroAppName: config.faroAppName,
    sessionTracking: config.sessionTracking ?? true,
    contextAttributes: config.contextAttributes ?? true,
    defaultContext: defaultContextReader(config.defaultContext ?? {}),
    debug: config.debug ?? false,
  };
}

/** The options of the monitors of lag: on by default, off only with `false` */
function lagMonitorsOf(option: OtelTsConfig["lagMonitors"]): LagMonitorsOptions | undefined {
  if (option === false) return undefined;
  return option === undefined || option === true ? {} : option;
}

/** Session IDs for this instance: tracked and rotated, or one fixed ID */
function createSessionIdReader(sessionTracking: boolean): SessionIdReader {
  if (sessionTracking) return createSessionTracker(SESSION_TTL_MS);

  const sessionId = randomUuid();
  return () => sessionId;
}

/**
 * The `init()` of each entry. `managers` are the context managers of the
 * entry: the entry imports at most one context library.
 */
export function initWith(
  managers: EntryContextManagers,
  config?: OtelTsConfig,
): OtelTsInstance {
  const resolved = resolveConfig(config, managers);

  // First, so that a manager that the entry does not have throws before
  // anything starts
  const contextManager = resolved.tracing
    ? createContextManager(resolved.contextManager, managers)
    : undefined;

  // Tracing registers the globals of the context: only one part of a program
  // does that. A second init() before the shutdown() of the first throws here.
  const releaseRegistration = contextManager
    ? claimContextRegistration("init()")
    : undefined;

  // The providers that started, so a failure after the claim can stop them
  const providers: Provider[] = [];
  try {
    return startInstance(resolved, contextManager, releaseRegistration, providers);
  } catch (error) {
    // A part failed after the claim. Stop the parts that started, and give
    // back the claim: else no later init() or startNodeTelemetry() of the
    // program could start, and no instance could call shutdown()
    void Promise.allSettled(providers.map((p) => p.shutdown()));
    releaseContext(releaseRegistration);
    throw error;
  }
}

/** A provider of a signal that init() started */
type Provider = { forceFlush(): Promise<void>; shutdown(): Promise<void> };

/**
 * Remove the globals of the context and give back the claim, so a next
 * init() registers its own. Without a claim, init() registered nothing.
 */
function releaseContext(releaseRegistration: (() => void) | undefined): void {
  if (!releaseRegistration) return;
  for (const api of [trace, propagation, context, logs]) api.disable();
  unshareLoggerProvider();
  releaseRegistration();
}

/** The parts of init() after the claim. Each provider that starts goes into `providers`. */
function startInstance(
  resolved: ResolvedConfig,
  contextManager: ReturnType<typeof createContextManager> | undefined,
  releaseRegistration: (() => void) | undefined,
  providers: Provider[],
): OtelTsInstance {
  // Read again for every log record and span, so they follow rotations
  const getSessionId = createSessionIdReader(resolved.sessionTracking);

  // Start or resume the session now: a page load counts as activity
  const sessionId = getSessionId();

  // One resource, so metrics, logs and traces share the service.instance.id
  const resource = buildResource(resolved);

  // Faro instruments the page (errors, web vitals, views) and needs a DOM.
  // Without a collector URL it has nowhere to send data and logs an error.
  const faroUrl =
    resolved.faro && hasDom() ? resolved.faroCollectorUrl : undefined;

  // The batch processors count the records that they lose on the meter
  // provider of this instance. It starts after the tracing, and a loss comes
  // only after a record, so the provider is read at the first loss.
  const losses = lossMeters(() => meterProvider);

  if (contextManager) {
    providers.push(
      setupTracing(resource, resolved, getSessionId, contextManager, losses, faroUrl),
    );
  }

  const meterProvider = resolved.metrics
    ? setupMetrics(resource, resolved)
    : new MeterProvider();

  providers.push(meterProvider);

  const loggerProvider = resolved.logs
    ? setupLogs(resource, resolved, getSessionId, losses)
    : new LoggerProvider();

  providers.push(loggerProvider);

  // The owner of the globals also registers its logger provider, so a library
  // that logs through the API (for example reportError of /error) reaches it.
  // The copies of @opentelemetry/api-logs get the same provider.
  if (
    releaseRegistration &&
    resolved.logs &&
    logs.setGlobalLoggerProvider(loggerProvider)
  ) {
    shareLoggerProvider(loggerProvider);
  }

  // After the tracing, so Faro reads the context of otel-ts
  if (faroUrl) {
    setupFaro(resolved, faroUrl);
  }

  // Run synchronously before every flush (page hide, shutdown, manual), so
  // values they record are in it whatever order pagehide listeners run in
  // The diagnostics of this instance go to its own logger provider: the
  // global provider is set only when this instance owns the registration
  // A flush and a load of code run outside each span of the app. Such a record gets a span of its own, so it has a trace id
  const log = diagnostics(SCOPE, {
    provider: loggerProvider,
    withoutSpan: (emit) => runInSpan(trace.getTracer(SCOPE).startSpan("otel_ts.diagnostic"), context.active(), emit),
  });
  const beforeFlush = createBeforeFlushListeners((message, error) => {
    log.error(message, error);
  });
  let shutdownPromise: Promise<void> | undefined;
  // The monitors of lag in a page, after their code loads
  let pageLag: { stop(): void } | undefined;

  const forceFlush = async (cause: FlushCause = {}): Promise<void> => {
    // Shut-down providers can't flush; wait for their final flush instead
    if (shutdownPromise) return shutdownPromise;
    beforeFlush.run(cause);
    await Promise.allSettled(providers.map((p) => p.forceFlush()));
  };

  const shutdown = (cause: FlushCause = {}): Promise<void> => {
    if (!shutdownPromise) {
      beforeFlush.run(cause);
      // ??= in case a listener called shutdown() itself
      shutdownPromise ??= (async () => {
        removeLifecycleHandlers();
        // After the flush listeners, so the final values of the monitors are in the final export
        pageLag?.stop();
        await Promise.allSettled(providers.map((p) => p.shutdown()));
        releaseContext(releaseRegistration);
      })();
    }
    return shutdownPromise;
  };

  const removeLifecycleHandlers = registerLifecycleHandlers({
    flush: forceFlush,
    shutdown,
  });

  if (resolved.debug) {
    log.debug("Initialized", {
      endpoint: resolved.endpoint,
      serviceName: resolved.serviceName,
      serviceInstanceId: resolved.serviceInstanceId,
      sessionId,
      tracing: resolved.tracing,
      metrics: resolved.metrics,
      logs: resolved.logs,
      faro: Boolean(faroUrl),
      lagMonitors: Boolean(resolved.lagMonitors),
    });
  }

  const instance: OtelTsInstance = {
    // A call of the app has no page event
    shutdown: () => shutdown(),
    forceFlush: () => forceFlush(),
    onBeforeFlush: (listener) => beforeFlush.add(listener),
    getSessionId,
    getMeter: (name: string) => meterProvider.getMeter(name),
    getLogger: (name: string) => loggerProvider.getLogger(name),
  };

  // The monitors of lag need a page. Their code loads on demand, so the entry chunk of an app does not have it, and
  // init() does not wait for it.
  const lagMonitors = resolved.lagMonitors;
  if (lagMonitors && hasDom()) {
    void import("./page-lag.js")
      .then(({ startPageLag }) => {
        if (!shutdownPromise) pageLag = startPageLag(instance, lagMonitors);
      })
      .catch((error: unknown) => {
        log.error("The monitors of lag did not start", error);
      });
  }

  return instance;
}
