/**
 * The types of the logger provider of a Node service, for the option `loggerProvider` of `startNodeContext()`. The
 * entries `/node/context` and `/node/export` use them. This module has types only, so an entry that imports it
 * loads no package.
 */
import type { LoggerProvider } from "@opentelemetry/api";
import type { Resource } from "@opentelemetry/resources";

/** A logger provider that the context flushes and stops. The `LoggerProvider` of `@opentelemetry/sdk-logs` is one. */
export interface NodeLoggerProvider extends LoggerProvider {
  forceFlush(): Promise<void>;
  shutdown(): Promise<void>;
}

/**
 * This function makes the logger provider of a service from the resource of the service. Thus the log records have
 * the resource of the spans. `exportLoggerProvider()` of the entry `/node/export` gives one.
 */
export type NodeLoggerProviderFactory = (resource: Resource) => NodeLoggerProvider;
