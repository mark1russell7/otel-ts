import type { Resource } from "@opentelemetry/resources";
import { BatchSpanProcessor, RandomIdGenerator, TracerProvider } from "@opentelemetry/sdk-trace";
import { context, propagation, trace, type ContextManager, type MeterProvider } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { getWebAutoInstrumentations } from "@opentelemetry/auto-instrumentations-web";
import { LongTaskInstrumentation } from "@opentelemetry/instrumentation-long-task";
import { registerInstrumentations } from "@opentelemetry/instrumentation";
import type { ResolvedConfig } from "./types.js";
import { hasDom } from "./env.js";
import { ContextPropagator, JUNCTION_IDS, type JunctionIdsSlot } from "./context-propagator.js";
import {
  createSessionContextSpanProcessor,
  createSessionSpanProcessor,
  type SessionIdReader,
} from "./session-processors.js";

export function setupTracing(
  resource: Resource,
  config: ResolvedConfig,
  getSessionId: SessionIdReader,
  contextManager: ContextManager,
  /** The meter provider that counts the lost spans */
  selfObsMeterProvider: MeterProvider,
  /** The URL of the Faro collector, when Faro starts */
  faroUrl?: string,
): TracerProvider {
  // Document-load and user-interaction need a DOM; skip them in Web Workers
  const dom = hasDom();

  const exporter = new OTLPTraceExporter({
    url: `${config.endpoint}/v1/traces`,
  });

  const provider = new TracerProvider({
    resource,
    // A junction root takes the ids that its caller planned (docs/CONTEXT-DESIGN.md, section 10)
    idGenerator: ((globalThis as JunctionIdsSlot)[JUNCTION_IDS] = new RandomIdGenerator()),
    spanProcessors: [
      // session.id and the context keys (docs/CONTEXT-DESIGN.md) in one processor, before the export.
      // With contextAttributes off, session.id only.
      config.contextAttributes
        ? createSessionContextSpanProcessor(getSessionId, config.defaultContext)
        : createSessionSpanProcessor(getSessionId),
      new BatchSpanProcessor({ exporter, selfObsMeterProvider }),
    ],
  });

  // OpenTelemetry JS 3.x has no register() on the provider: the global
  // tracer provider, the enabled context manager, and the propagator of
  // otel-ts (`traceparent` on each call that the instrumentations permit,
  // `baggage` only on an internal call)
  trace.setGlobalTracerProvider(provider);
  context.setGlobalContextManager(contextManager.enable());
  propagation.setGlobalPropagator(new ContextPropagator());

  // The sends of Faro to its collector are telemetry, not calls of the app
  const ignoreUrls = faroUrl ? [faroUrl] : [];

  registerInstrumentations({
    instrumentations: [
      getWebAutoInstrumentations({
        "@opentelemetry/instrumentation-document-load": {
          enabled: config.instrumentDocumentLoad && dom,
        },
        "@opentelemetry/instrumentation-fetch": {
          enabled: config.instrumentFetch,
          propagateTraceHeaderCorsUrls: config.propagateTraceHeaderCorsUrls,
          ignoreUrls,
        },
        "@opentelemetry/instrumentation-xml-http-request": {
          enabled: config.instrumentXhr,
          propagateTraceHeaderCorsUrls: config.propagateTraceHeaderCorsUrls,
          ignoreUrls,
        },
        "@opentelemetry/instrumentation-user-interaction": {
          enabled: config.instrumentUserInteraction && dom,
        },
      }),
      ...(config.instrumentLongTask
        ? [new LongTaskInstrumentation()]
        : []),
    ],
  });

  return provider;
}
