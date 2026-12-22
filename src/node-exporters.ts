/**
 * The span and log processors of a Node service (docs/CONTEXT-DESIGN.md, section 4).
 *
 * The NodeSDK makes its processors from the `OTEL_*` variables, but it has no
 * public way to add a processor to them. So otel-ts makes them: the context
 * processor of C3 first, then one processor for each exporter that the
 * variables name. The metric readers stay those of the SDK. The sampler is the sampler that the variables name, with
 * the rule for a caller that is not trusted (node-sampler.ts).
 *
 * An OTLP exporter loads only when the variables name its signal and its protocol (`loadPeer`).
 *
 * Each batch processor counts the records that it drops or fails to export, with the metrics of the SDK about itself
 * (`otel.sdk.processor.span.processed` and `otel.sdk.processor.log.processed`, each with `error.type`).
 */
import { createNoopMeter, metrics, type Counter, type Meter, type MeterProvider } from "@opentelemetry/api";
import {
  BatchLogRecordProcessor,
  ConsoleLogRecordExporter,
  SimpleLogRecordProcessor,
  type LogRecordExporter,
  type LogRecordProcessor,
} from "@opentelemetry/sdk-logs";
import { AggregationType, InstrumentType, type AggregationSelector } from "@opentelemetry/sdk-metrics";
import { BatchSpanProcessor, ConsoleSpanExporter, SimpleSpanProcessor, type SpanExporter, type SpanProcessor } from "@opentelemetry/sdk-trace";
import { createContextLogRecordProcessor, createContextSpanProcessor, defaultAggregation } from "./context-processors.js";
import { loadPeer, preloadPeer } from "./node-peer.js";

type Env = Readonly<Record<string, string | undefined>>;

/** A signal that has exporters */
export type OtlpSignal = "traces" | "logs" | "metrics";
/** An exporter name of `OTEL_TRACES_EXPORTER`, `OTEL_LOGS_EXPORTER` and `OTEL_METRICS_EXPORTER` that otel-ts makes */
export type ExporterName = "otlp" | "console";
/** An OTLP protocol that otel-ts sends */
export type OtlpProtocol = "http/protobuf" | "http/json";

/**
 * The exporters of `OTEL_<SIGNAL>_EXPORTER`, a list with commas. Default:
 * `otlp`. With `none` in the list: no exporter. Another name is an error.
 */
export function exporterNames(signal: OtlpSignal, env: Env): ExporterName[] {
  const variable = `OTEL_${signal.toUpperCase()}_EXPORTER`;
  const names = [...new Set((env[variable] ?? "").split(",").map((name) => name.trim().toLowerCase()).filter(Boolean))];
  if (names.length === 0) return ["otlp"];
  if (names.includes("none")) return [];
  for (const name of names) {
    if (name !== "otlp" && name !== "console") throw new RangeError(`${variable} has "${name}": otel-ts makes "otlp", "console" or "none"`);
  }
  return names as ExporterName[];
}

/**
 * The protocol of `OTEL_EXPORTER_OTLP_<SIGNAL>_PROTOCOL`, else of
 * `OTEL_EXPORTER_OTLP_PROTOCOL`. Default: `http/protobuf`, as the SDK.
 */
export function otlpProtocol(signal: OtlpSignal, env: Env): OtlpProtocol {
  const variable = `OTEL_EXPORTER_OTLP_${signal.toUpperCase()}_PROTOCOL`;
  // An empty variable is not set, as in the specification of the variables
  const set = (name: string): string | undefined => env[name]?.trim() || undefined;
  const value = set(variable) ?? set("OTEL_EXPORTER_OTLP_PROTOCOL") ?? "http/protobuf";
  if (value === "http/protobuf" || value === "http/json") return value;
  throw new RangeError(`the OTLP protocol of ${signal} is "${value}": otel-ts sends "http/protobuf" or "http/json". For grpc, give the exporter in the options.`);
}

/**
 * The aggregation of `OTEL_EXPORTER_OTLP_METRICS_DEFAULT_HISTOGRAM_AGGREGATION`:
 * `explicit_bucket_histogram` (default) or `base2_exponential_bucket_histogram`.
 * Another value is an error.
 */
export function histogramAggregation(env: Env): AggregationSelector {
  const variable = "OTEL_EXPORTER_OTLP_METRICS_DEFAULT_HISTOGRAM_AGGREGATION";
  const value = (env[variable] ?? "").trim().toLowerCase();
  if (value === "" || value === "explicit_bucket_histogram") return defaultAggregation;
  if (value === "base2_exponential_bucket_histogram") {
    return (type) => (type === InstrumentType.HISTOGRAM ? { type: AggregationType.EXPONENTIAL_HISTOGRAM } : { type: AggregationType.DEFAULT });
  }
  throw new RangeError(`${variable} has "${value}": otel-ts makes "explicit_bucket_histogram" or "base2_exponential_bucket_histogram"`);
}

/**
 * The package of the OTLP exporter of each signal and protocol. The entries `/node` and `/node/export` load each one
 * only when the variables name it. The test of the entries reads this table for the README.
 */
export const OTLP_EXPORTER_PACKAGES: Readonly<Record<OtlpSignal, Readonly<Record<OtlpProtocol, string>>>> = {
  traces: { "http/json": "@opentelemetry/exporter-trace-otlp-http", "http/protobuf": "@opentelemetry/exporter-trace-otlp-proto" },
  logs: { "http/json": "@opentelemetry/exporter-logs-otlp-http", "http/protobuf": "@opentelemetry/exporter-logs-otlp-proto" },
  metrics: { "http/json": "@opentelemetry/exporter-metrics-otlp-http", "http/protobuf": "@opentelemetry/exporter-metrics-otlp-proto" },
};

/** The package of the OTLP exporter of `signal` with `protocol`. */
export function otlpExporterPackage(signal: OtlpSignal, protocol: OtlpProtocol): string {
  return OTLP_EXPORTER_PACKAGES[signal][protocol];
}

/** The setting that names the OTLP exporter of `signal`, for the error of a missing package. */
export function otlpSetting(signal: OtlpSignal, protocol: OtlpProtocol): string {
  return `OTEL_${signal.toUpperCase()}_EXPORTER=otlp with the protocol ${protocol}`;
}

/**
 * This function loads, with `import()`, the OTLP exporter of each signal of `signals` that the variables name. The
 * synchronous functions after it then use these ES modules. Thus an ES module program loads no CommonJS copy of the
 * exporter and of its dependencies. A missing package is an error that names the package and the setting.
 */
export async function preloadOtlpExporters(env: Env, signals: readonly OtlpSignal[] = ["traces", "logs", "metrics"]): Promise<void> {
  await Promise.all(
    signals
      .filter((signal) => exporterNames(signal, env).includes("otlp"))
      .map((signal) => {
        const protocol = otlpProtocol(signal, env);
        return preloadPeer(otlpExporterPackage(signal, protocol), otlpSetting(signal, protocol));
      }),
  );
}

/** A new OTLP trace exporter with `protocol`. It loads its package at the first call. */
function otlpTraceExporter(protocol: OtlpProtocol): SpanExporter {
  const { OTLPTraceExporter } = loadPeer<typeof import("@opentelemetry/exporter-trace-otlp-http")>(
    otlpExporterPackage("traces", protocol),
    otlpSetting("traces", protocol),
  );
  return new OTLPTraceExporter();
}

/** A new OTLP log record exporter with `protocol`. It loads its package at the first call. */
function otlpLogExporter(protocol: OtlpProtocol): LogRecordExporter {
  const { OTLPLogExporter } = loadPeer<typeof import("@opentelemetry/exporter-logs-otlp-http")>(
    otlpExporterPackage("logs", protocol),
    otlpSetting("logs", protocol),
  );
  return new OTLPLogExporter();
}

/**
 * The meter provider of the batch processors, for the metrics of the SDK about itself. It passes only the counts of lost
 * records, thus the points of a counter with `error.type`. It finds the global meter provider at the first loss, because
 * a program makes the processors before it registers that provider. A program with no loss gets no metric from here: with
 * one, a program that only traces has an export of metrics at its stop, and waits for the retries of that export.
 */
const LOSS_METERS: MeterProvider = {
  getMeter: (scope, version, options) => {
    const lossCounter = (name: string, counterOptions?: Parameters<Meter["createCounter"]>[1]): Counter => {
      let counter: Counter | undefined;
      return {
        add: (count, attributes) => {
          if (attributes?.["error.type"] === undefined) return;
          (counter ??= metrics.getMeter(scope, version, options).createCounter(name, counterOptions)).add(count, attributes);
        },
      };
    };
    // The no-op meter is one shared object, so this object only inherits from it.
    return Object.assign(Object.create(createNoopMeter()) as Meter, { createCounter: lossCounter });
  },
};

/**
 * The span processors: the context processor (when `contextAttributes` is
 * true), then a processor for `exporter`, or for each exporter of the
 * variables. No exporter gives no processor.
 * An OTLP exporter reads its endpoint, headers and timeout from `process.env`.
 */
export function nodeSpanProcessors(env: Env, exporter?: SpanExporter, contextAttributes = true): SpanProcessor[] {
  const exporting: SpanProcessor[] = exporter
    ? [new BatchSpanProcessor({ exporter, selfObsMeterProvider: LOSS_METERS })]
    : exporterNames("traces", env).map((name) =>
        name === "console"
          ? new SimpleSpanProcessor({ exporter: new ConsoleSpanExporter() })
          : new BatchSpanProcessor({ exporter: otlpTraceExporter(otlpProtocol("traces", env)), selfObsMeterProvider: LOSS_METERS }),
      );
  if (exporting.length === 0) return [];
  return contextAttributes ? [createContextSpanProcessor(), ...exporting] : exporting;
}

/**
 * The log record processors: the context processor (when `contextAttributes`
 * is true), then a processor for `exporter`, or for each exporter of the
 * variables. No exporter gives no processor.
 * An OTLP exporter reads its endpoint, headers and timeout from `process.env`.
 */
export function nodeLogRecordProcessors(env: Env, exporter?: LogRecordExporter, contextAttributes = true): LogRecordProcessor[] {
  const exporting: LogRecordProcessor[] = exporter
    ? [new BatchLogRecordProcessor({ exporter, selfObsMeterProvider: LOSS_METERS })]
    : exporterNames("logs", env).map((name) =>
        name === "console"
          ? new SimpleLogRecordProcessor({ exporter: new ConsoleLogRecordExporter() })
          : new BatchLogRecordProcessor({ exporter: otlpLogExporter(otlpProtocol("logs", env)), selfObsMeterProvider: LOSS_METERS }),
      );
  if (exporting.length === 0) return [];
  return contextAttributes ? [createContextLogRecordProcessor(), ...exporting] : exporting;
}
