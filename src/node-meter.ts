/**
 * The types of the meter provider of a Node service, for the option `meterProvider` of `startNodeContext()`. The
 * entries `/node/context` and `/node/export` use them. This module has types only, so an entry that imports it
 * loads no package.
 */
import type { MeterProvider } from "@opentelemetry/api";
import type { Resource } from "@opentelemetry/resources";

/** A meter provider that the context flushes and stops. The `MeterProvider` of `@opentelemetry/sdk-metrics` is one. */
export interface NodeMeterProvider extends MeterProvider {
  forceFlush(): Promise<void>;
  shutdown(): Promise<void>;
}

/**
 * This function makes the meter provider of a service from the resource of the service. Thus the metrics have the
 * resource of the spans. `exportMeterProvider()` of the entry `/node/export` gives one.
 */
export type NodeMeterProviderFactory = (resource: Resource) => NodeMeterProvider;

/** The rule of a metric export for the gauges of things that can go, for example the drives of a computer */
export interface GoneGaugeOptions {
  /**
   * Export an observable gauge only with the sets of attributes that its callbacks gave after the last export. Default:
   * false. Without it, the SDK repeats the last value of a thing that is gone, for example a removed drive, until the
   * process stops. Counters, histograms, up-down counters and synchronous gauges do not change.
   */
  dropGoneGauges?: boolean;
}
