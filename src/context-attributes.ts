/**
 * The span processor of the context keys and the logger provider that adds them (docs/CONTEXT-DESIGN.md, section 4):
 * each span and each log record gets the value of each defined context key of its context, as an attribute.
 *
 * This file loads `@opentelemetry/api` only, and its types come from `@opentelemetry/sdk-trace`. Thus the entry
 * `/node/context` installs the keys with no SDK of metrics or logs. The log record processor and the metric view are
 * in context-processors.ts.
 */
import { context, type Context, type Logger, type LoggerProvider, type LogRecord } from "@opentelemetry/api";
import type { SpanProcessor } from "@opentelemetry/sdk-trace";
import { contextValues } from "./context-keys.js";

/** The attributes to add to a record that starts in the context `from` */
export type ContextAttributesReader = (from: Context) => Readonly<Record<string, string>>;

/** The mark of a processor of `createContextSpanProcessor()`, so a start installs one only */
const CONTEXT_PROCESSOR = Symbol.for("@mark1russell7/otel-ts/context span processor");

/** Sets the attributes of `read` on each span as it starts. An attribute that the caller set is kept. */
export function createAttributesSpanProcessor(read: ContextAttributesReader): SpanProcessor {
  return {
    onStart(span, parentContext) {
      for (const [key, value] of Object.entries(read(parentContext))) {
        if (span.attributes[key] === undefined) span.setAttribute(key, value);
      }
    },
    onEnd() {},
    forceFlush: () => Promise.resolve(),
    shutdown: () => Promise.resolve(),
  };
}

/** Sets the value of each defined context key on each span */
export function createContextSpanProcessor(): SpanProcessor {
  return Object.assign(createAttributesSpanProcessor(contextValues), { [CONTEXT_PROCESSOR]: true });
}

/** True for a processor of `createContextSpanProcessor()` */
export function isContextSpanProcessor(processor: SpanProcessor): boolean {
  return (processor as { [CONTEXT_PROCESSOR]?: boolean })[CONTEXT_PROCESSOR] === true;
}

/** A logger provider that a start flushes and stops */
interface StoppableLoggerProvider extends LoggerProvider {
  forceFlush(): Promise<void>;
  shutdown(): Promise<void>;
}

/**
 * A logger provider of the API that adds the value of each defined context key to each log record, before the
 * record goes to `provider`. An attribute that the caller set is kept. The record keeps its context, so the
 * provider gives it the trace id and the span id of the active span.
 *
 * A start uses it for a logger provider that a factory of the program made: the start cannot add a processor
 * to a provider of the SDK after the factory made it.
 */
export function withContextAttributes<P extends StoppableLoggerProvider>(provider: P): StoppableLoggerProvider {
  return {
    getLogger: (name, version, options) => contextLogger(provider.getLogger(name, version, options)),
    forceFlush: () => provider.forceFlush(),
    shutdown: () => provider.shutdown(),
  };
}

function contextLogger(logger: Logger): Logger {
  return {
    emit(record: LogRecord) {
      const values = contextValues(record.context ?? context.active());
      if (Object.keys(values).length === 0) return logger.emit(record);
      logger.emit({ ...record, attributes: { ...values, ...record.attributes } });
    },
    enabled: (options) => logger.enabled(options),
  };
}
