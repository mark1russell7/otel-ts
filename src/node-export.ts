/**
 * The entry `@mark1russell7/otel-ts/node/export`: the span processors, the meter provider and the logger provider
 * that export the spans, the metrics and the log records of a program that starts the context with
 * `startNodeContext()` of the entry `/node/context`, with no SDK of `@opentelemetry/sdk-node`.
 *
 * The processors are those of the entry `/node`: the context processor, then one processor for each exporter of
 * `OTEL_TRACES_EXPORTER`, with the protocol of `OTEL_EXPORTER_OTLP_TRACES_PROTOCOL` or `OTEL_EXPORTER_OTLP_PROTOCOL`.
 * Each OTLP exporter loads only when the variables name its signal and its protocol, so a program installs only the
 * exporters that it uses. A program that exports only with an endpoint imports this entry with `import()` when
 * `OTEL_EXPORTER_OTLP_ENDPOINT` has a value:
 *
 * ```ts no-run
 * import { startNodeContext } from "@mark1russell7/otel-ts/node/context";
 *
 * const exporting = process.env["OTEL_EXPORTER_OTLP_ENDPOINT"] ? await import("@mark1russell7/otel-ts/node/export") : undefined;
 * // An ES module program loads the exporters as ES modules first. Else each one loads as a second, CommonJS copy.
 * await exporting?.preloadOtlpExporters(process.env);
 * const meterProvider = exporting?.exportMeterProvider();
 * const loggerProvider = exporting?.exportLoggerProvider();
 * const telemetry = startNodeContext({
 *   serviceName: "my-tool",
 *   spanProcessors: exporting?.exportSpanProcessors() ?? [],
 *   ...(meterProvider ? { meterProvider } : {}),
 *   ...(loggerProvider ? { loggerProvider } : {}),
 * });
 * // The work of the program, then:
 * await telemetry.shutdown();
 * ```
 *
 * @packageDocumentation
 */
import { LoggerProvider, type LogRecordExporter } from "@opentelemetry/sdk-logs";
import { MeterProvider, type PushMetricExporter } from "@opentelemetry/sdk-metrics";
import type { SpanExporter, SpanProcessor } from "@opentelemetry/sdk-trace";
import { contextMetricViews, serviceVersionOf } from "./context-processors.js";
import { histogramAggregation, nodeLogRecordProcessors, nodeSpanProcessors } from "./node-exporters.js";
export { preloadOtlpExporters } from "./node-exporters.js";
import type { NodeLoggerProviderFactory } from "./node-logger.js";
import { metricReaderSettings, nodeMetricReaders } from "./node-metric-exporters.js";
import type { GoneGaugeOptions, NodeMeterProviderFactory } from "./node-meter.js";
export type { GoneGaugeOptions } from "./node-meter.js";

/** The options of `exportSpanProcessors()` */
export interface ExportSpanOptions {
  /**
   * The environment of `OTEL_EXPORTER_OTLP_ENDPOINT`, of the exporter names and of the protocols. Default:
   * `process.env`. An OTLP exporter reads its endpoint, headers and timeout from `process.env`, not from this object.
   */
  env?: NodeJS.ProcessEnv;
  /** The trace exporter. With it, the processors export to it, also with no endpoint. Default: the exporters of the variables. */
  exporter?: SpanExporter;
  /**
   * Put the context processor first: it copies the context keys to each span. Default: true.
   * `startNodeContext()` installs one context processor only, also when the list has one.
   */
  contextAttributes?: boolean;
}

/**
 * The span processors that export the spans, for the option `spanProcessors` of `startNodeContext()`. With no
 * value in `OTEL_EXPORTER_OTLP_ENDPOINT` and no `exporter`, it gives no processor, as the entry `/node` exports
 * nothing then. `OTEL_TRACES_EXPORTER=none` also gives no processor. The `shutdown()` of the context flushes them.
 */
export function exportSpanProcessors(options: ExportSpanOptions = {}): SpanProcessor[] {
  const env = options.env ?? process.env;
  if (options.exporter === undefined && !env["OTEL_EXPORTER_OTLP_ENDPOINT"]) return [];
  return nodeSpanProcessors(env, options.exporter, options.contextAttributes ?? true);
}

/** The options of `exportMeterProvider()` */
export interface ExportMetricOptions extends GoneGaugeOptions {
  /**
   * The environment of `OTEL_EXPORTER_OTLP_ENDPOINT`, of the exporter names, of the protocols, of the export interval
   * and of the histogram aggregation. Default: `process.env`. An OTLP exporter reads its endpoint, headers, timeout
   * and temporality from `process.env`, not from this object.
   */
  env?: NodeJS.ProcessEnv;
  /** The metric exporter. With it, the meter provider exports to it, also with no endpoint. Default: the exporters of the variables. */
  exporter?: PushMetricExporter;
  /** Copy the context keys of low cardinality to each metric point. Default: true. A key of high cardinality goes on no point. */
  contextAttributes?: boolean;
}

/**
 * The meter provider that exports the metrics, for the option `meterProvider` of `startNodeContext()`. It has the
 * resource of the spans, the views of the entry `/node` (the `service.version` of the resource and the context keys with
 * `cardinality: "low"` on each point, no key with `cardinality: "high"`, and the histograms of
 * `OTEL_EXPORTER_OTLP_METRICS_DEFAULT_HISTOGRAM_AGGREGATION`), and one periodic reader for each exporter of `OTEL_METRICS_EXPORTER`. A reader exports each `OTEL_METRIC_EXPORT_INTERVAL` ms (default 60000).
 *
 * With no value in `OTEL_EXPORTER_OTLP_ENDPOINT` and no `exporter`, it gives `undefined`, and the meters of the API
 * record nothing. `OTEL_METRICS_EXPORTER=none` also gives `undefined`. A bad variable is an error here. The
 * `shutdown()` of the context exports the last values.
 */
export function exportMeterProvider(options: ExportMetricOptions = {}): NodeMeterProviderFactory | undefined {
  const env = options.env ?? process.env;
  if (options.exporter === undefined && !env["OTEL_EXPORTER_OTLP_ENDPOINT"]) return undefined;
  const settings = metricReaderSettings(env);
  if (options.exporter === undefined && settings.names.length === 0) return undefined;
  const aggregation = histogramAggregation(env);
  const contextAttributes = options.contextAttributes ?? true;
  return (resource) =>
    new MeterProvider({
      resource,
      readers: nodeMetricReaders(settings, options.exporter, options.dropGoneGauges),
      views: contextMetricViews(aggregation, { serviceVersion: serviceVersionOf(resource), contextAttributes }),
    });
}

/** The options of `exportLoggerProvider()` */
export interface ExportLogOptions {
  /**
   * The environment of `OTEL_EXPORTER_OTLP_ENDPOINT`, of the exporter names and of the protocols. Default:
   * `process.env`. An OTLP exporter reads its endpoint, headers and timeout from `process.env`, not from this object.
   */
  env?: NodeJS.ProcessEnv;
  /** The log record exporter. With it, the logger provider exports to it, also with no endpoint. Default: the exporters of the variables. */
  exporter?: LogRecordExporter;
  /** Put the context processor first: it copies the context keys to each log record. Default: true. */
  contextAttributes?: boolean;
}

/**
 * The logger provider that exports the log records, for the option `loggerProvider` of `startNodeContext()`. It has
 * the resource of the spans and the processors of the entry `/node`: the context processor, then one processor for
 * each exporter of `OTEL_LOGS_EXPORTER`, with the protocol of `OTEL_EXPORTER_OTLP_LOGS_PROTOCOL` or
 * `OTEL_EXPORTER_OTLP_PROTOCOL`. A log record of the API gets the trace context and the context values of its call.
 *
 * With no value in `OTEL_EXPORTER_OTLP_ENDPOINT` and no `exporter`, it gives `undefined`, and the loggers of the API
 * record nothing. `OTEL_LOGS_EXPORTER=none` also gives `undefined`. A bad variable is an error here. The `shutdown()`
 * of the context exports the last records.
 */
export function exportLoggerProvider(options: ExportLogOptions = {}): NodeLoggerProviderFactory | undefined {
  const env = options.env ?? process.env;
  if (options.exporter === undefined && !env["OTEL_EXPORTER_OTLP_ENDPOINT"]) return undefined;
  const processors = nodeLogRecordProcessors(env, options.exporter, options.contextAttributes ?? true);
  if (processors.length === 0) return undefined;
  return (resource) => new LoggerProvider({ resource, processors });
}
