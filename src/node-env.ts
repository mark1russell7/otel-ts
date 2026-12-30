/**
 * The entry `@mark1russell7/otel-ts/node/env`: the export settings of a Node service, from a file in its own folder.
 *
 * A service that exports only when its settings name an endpoint uses these functions:
 *
 * - `loadOtelEnv()` reads the `OTEL_*` variables of a file in the folder of the service.
 * - `spanProcessorsFromEnv()`, `meterProviderFromEnv()` and `loggerProviderFromEnv()` load the exporters of the entry
 *   `/node/export` only when `OTEL_EXPORTER_OTLP_ENDPOINT` has a value.
 * - `startRuntimeMetrics()` records the metrics of the Node runtime, for example the delay of the event loop. When lag is
 *   installed, it also records the blocks of the event loop. `withRuntimeMetrics()` starts them for a started context,
 *   and its `shutdown()` stops the two.
 *
 * ```ts no-run
 * import { join } from "node:path";
 * import { startNodeContext } from "@mark1russell7/otel-ts/node/context";
 * import { loadOtelEnv, loggerProviderFromEnv, meterProviderFromEnv, spanProcessorsFromEnv, withRuntimeMetrics } from "@mark1russell7/otel-ts/node/env";
 *
 * loadOtelEnv(join(serviceHome, "otel.env"));
 * const meterProvider = await meterProviderFromEnv();
 * const loggerProvider = await loggerProviderFromEnv();
 * const context = startNodeContext({
 *   serviceName: "my-service",
 *   spanProcessors: await spanProcessorsFromEnv(),
 *   ...(meterProvider === undefined ? {} : { meterProvider }),
 *   ...(loggerProvider === undefined ? {} : { loggerProvider }),
 * });
 * const telemetry = meterProvider === undefined ? context : withRuntimeMetrics(context);
 * // At the stop of the service:
 * await telemetry.shutdown();
 * ```
 *
 * These functions are not in `/node/context`, because the memory gate of that entry holds each byte of a small service.
 *
 * @packageDocumentation
 */
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import type { Meter, MeterProvider } from "@opentelemetry/api";
import type { SpanProcessor } from "@opentelemetry/sdk-trace";
import type { NodeLoggerProviderFactory } from "./node-logger.js";
import type { GoneGaugeOptions, NodeMeterProviderFactory } from "./node-meter.js";
export type { GoneGaugeOptions } from "./node-meter.js";

/** The optional peer package of the metrics of the Node runtime */
export const RUNTIME_METRICS_PACKAGE = "@opentelemetry/instrumentation-runtime-node";

/** The optional peer package of the blocks of the event loop. `startRuntimeMetrics()` loads its entry `/node`. */
const LAG_PACKAGE = "@mark1russell7/lag";

/** The name of the meter of the blocks. The entry `/lag` gives the monitors of a page a meter with the same name. */
const LAG_METER = "lag";

/** What `loadOtelEnv()` did with the variables of a settings file */
export interface OtelEnvLoad {
  /** The `OTEL_*` variables that the file set. */
  readonly set: readonly string[];
  /** The `OTEL_*` variables of the file that the environment already had. They keep the value of the environment. */
  readonly kept: readonly string[];
  /** The variables of the file with no `OTEL_` prefix. The function does not set them. */
  readonly ignored: readonly string[];
}

/**
 * Read the settings file `file` (the format of `node --env-file`), and set each of its `OTEL_*` variables that `env`
 * does not have. The OTLP exporters read their endpoint from `process.env`, so a service gives `process.env`. A
 * missing file sets nothing. The other variables of the file stay out: the file changes only the telemetry.
 *
 * A file in the folder of one service keeps the endpoint in that service. A global variable also goes to the other
 * programs of the computer, for example to the collector at that endpoint.
 */
export function loadOtelEnv(file: string, env: NodeJS.ProcessEnv = process.env): OtelEnvLoad {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (thrown) {
    if ((thrown as NodeJS.ErrnoException).code === "ENOENT") return { set: [], kept: [], ignored: [] };
    throw thrown;
  }
  const set: string[] = [];
  const kept: string[] = [];
  const ignored: string[] = [];
  for (const [name, value] of Object.entries(parseEnv(text))) {
    if (!name.startsWith("OTEL_") || value === undefined) ignored.push(name);
    else if (env[name] !== undefined) kept.push(name);
    else {
      env[name] = value;
      set.push(name);
    }
  }
  return { set, kept, ignored };
}

/**
 * The span processors that export the spans, for the option `spanProcessors` of `startNodeContext()`. With no value
 * in `OTEL_EXPORTER_OTLP_ENDPOINT`, it gives none and it does not load the entry `/node/export`, which loads the
 * exporters. Else it gives `exportSpanProcessors({ env })` of that entry, thus none with `OTEL_TRACES_EXPORTER=none`.
 * It loads the trace exporter with `import()` first, so an ES module program loads no CommonJS copy of it.
 */
export async function spanProcessorsFromEnv(env: NodeJS.ProcessEnv = process.env): Promise<SpanProcessor[]> {
  if (!env["OTEL_EXPORTER_OTLP_ENDPOINT"]) return [];
  const { exportSpanProcessors, preloadOtlpExporters } = await import("./node-export.js");
  await preloadOtlpExporters(env, ["traces"]);
  return exportSpanProcessors({ env });
}

/**
 * The meter provider that exports the metrics, for the option `meterProvider` of `startNodeContext()`. With no value in
 * `OTEL_EXPORTER_OTLP_ENDPOINT`, it gives `undefined` and it does not load the entry `/node/export`. Else it gives
 * `exportMeterProvider({ env })` of that entry, thus `undefined` with `OTEL_METRICS_EXPORTER=none`. It loads the metric
 * exporter with `import()` first, so an ES module program loads no CommonJS copy of it.
 *
 * With `dropGoneGauges: true` in `options`, the export has no gauge of a thing that is gone, for example a removed drive.
 */
export async function meterProviderFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  options: GoneGaugeOptions = {},
): Promise<NodeMeterProviderFactory | undefined> {
  if (!env["OTEL_EXPORTER_OTLP_ENDPOINT"]) return undefined;
  const { exportMeterProvider, preloadOtlpExporters } = await import("./node-export.js");
  await preloadOtlpExporters(env, ["metrics"]);
  return exportMeterProvider({ ...options, env });
}

/**
 * The logger provider that exports the log records, for the option `loggerProvider` of `startNodeContext()`. With no
 * value in `OTEL_EXPORTER_OTLP_ENDPOINT`, it gives `undefined` and it does not load the entry `/node/export`. Else it
 * gives `exportLoggerProvider({ env })` of that entry, thus `undefined` with `OTEL_LOGS_EXPORTER=none`. It loads the log
 * exporter with `import()` first, so an ES module program loads no CommonJS copy of it.
 *
 * A log record of the API then gets its severity, the trace context and the context values of its call. The
 * `shutdown()` of the context exports the last records.
 */
export async function loggerProviderFromEnv(env: NodeJS.ProcessEnv = process.env): Promise<NodeLoggerProviderFactory | undefined> {
  if (!env["OTEL_EXPORTER_OTLP_ENDPOINT"]) return undefined;
  const { exportLoggerProvider, preloadOtlpExporters } = await import("./node-export.js");
  await preloadOtlpExporters(env, ["logs"]);
  return exportLoggerProvider({ env });
}

/** The recording of the metrics of the Node runtime, from `startRuntimeMetrics()` */
export interface RuntimeMetrics {
  /** Stop the recording. Call it before the `shutdown()` of the context. A second call does nothing. */
  stop(): void;
}

/**
 * Record the metrics of the Node runtime with two optional peers. Each one records when it is installed:
 *
 * - `@opentelemetry/instrumentation-runtime-node` records the delay of the event loop (`nodejs.eventloop.delay.*`), its
 *   use (`nodejs.eventloop.utilization`), the collections of the heap (`v8js.gc.duration`) and the memory of the heap.
 *   The names are those of the semantic conventions.
 * - `recordEventLoop()` of `@mark1russell7/lag/node` records the blocks of the event loop on the meter `lag`. A block is a
 *   gap of more than 50 ms between two ticks of a timer: the long task of a service. `lag.event_loop.blocks` counts the
 *   blocks, and `lag.event_loop.block.duration` gets the duration of each block in seconds. The semantic conventions have
 *   no name for a block. An older lag with no `recordEventLoop()` records nothing.
 *
 * The metrics go to `meterProvider`. The default is the global meter provider, which `startNodeContext()` sets with its
 * option `meterProvider`. With no meter provider, the metrics record nothing, so call this function only with one. When
 * neither package is installed, the function gives `undefined` and records nothing.
 */
export async function startRuntimeMetrics(meterProvider?: MeterProvider): Promise<RuntimeMetrics | undefined> {
  // The two loads start nothing. Thus a failed load leaves nothing to stop.
  const [runtime, recordEventLoop] = await Promise.all([loadRuntimeInstrumentation(), loadRecordEventLoop()]);
  if (runtime === undefined && recordEventLoop === undefined) return undefined;
  const provider = meterProvider ?? (await import("@opentelemetry/api")).metrics.getMeterProvider();
  const stops: Array<() => void> = [];
  // The first call stops each started recording. The list is then empty, so a second call does nothing.
  const stop = (): void => {
    for (const stopOne of stops.splice(0).reverse()) stopOne();
  };
  try {
    if (runtime !== undefined) {
      // A new instrumentation is enabled at once. It records nothing until it has a meter provider.
      const instrumentation = new runtime.RuntimeNodeInstrumentation();
      instrumentation.setMeterProvider(provider);
      stops.push(() => instrumentation.disable());
    }
    if (recordEventLoop !== undefined) {
      const blocks = recordEventLoop(provider.getMeter(LAG_METER));
      stops.push(() => blocks.stop());
    }
  } catch (error) {
    stop();
    throw error;
  }
  return { stop };
}

/** The module of `@opentelemetry/instrumentation-runtime-node`, or `undefined` when the package is not installed */
async function loadRuntimeInstrumentation(): Promise<typeof import("@opentelemetry/instrumentation-runtime-node") | undefined> {
  try {
    return await import("@opentelemetry/instrumentation-runtime-node");
  } catch (error) {
    const { isMissing } = await import("./node-peer.js");
    if (isMissing(error, RUNTIME_METRICS_PACKAGE)) return undefined;
    throw error;
  }
}

/** The function `recordEventLoop()` of lag: it records the blocks of the event loop on `meter` until its `stop()`. */
type RecordEventLoop = (meter: Meter) => { stop(): void };

/** The part of the entry `@mark1russell7/lag/node` that `startRuntimeMetrics()` uses. An older lag does not have it. */
interface LagNodeEntry {
  readonly recordEventLoop?: unknown;
}

/**
 * The function `recordEventLoop()` of `@mark1russell7/lag/node`, or `undefined` when lag is not installed. An older lag has
 * no entry `/node`, or an entry with no `recordEventLoop()`. Then the function also gives `undefined`.
 */
async function loadRecordEventLoop(): Promise<RecordEventLoop | undefined> {
  let entry: LagNodeEntry;
  try {
    // The types of the entry come from the installed lag, which can be a version with no `recordEventLoop()`.
    entry = (await import("@mark1russell7/lag/node")) as unknown as LagNodeEntry;
  } catch (error) {
    const { isMissing, isUnexported } = await import("./node-peer.js");
    if (isMissing(error, LAG_PACKAGE) || isUnexported(error, LAG_PACKAGE, "./node")) return undefined;
    throw error;
  }
  return typeof entry.recordEventLoop === "function" ? (entry.recordEventLoop as RecordEventLoop) : undefined;
}

/** A started telemetry that a service stops at its end, for example the result of `startNodeContext()` */
export interface StoppableTelemetry {
  /** Flush and stop the telemetry. */
  shutdown(): Promise<void>;
}

/**
 * Record the metrics of the Node runtime for the started context `context`, with `startRuntimeMetrics()`. The function
 * gives a context. Its `shutdown()` stops `context` first, then the metrics, and a second call does nothing. Use it for a
 * host that takes its context synchronously, for example `runProcedureHost()` of `@procedures/server`.
 *
 * The order keeps the last reading. The stop of `context` exports the last reading of its meter provider. That reading has
 * the gauges of the runtime (for example `nodejs.eventloop.utilization`) only while the metrics run.
 *
 * Give it only a context with a meter provider. A failed start of the metrics does not stop the service. In that case,
 * `shutdown()` stops `context` and then rejects with the error of the start.
 */
export function withRuntimeMetrics(context: StoppableTelemetry): StoppableTelemetry {
  const runtime = startRuntimeMetrics().then(
    (metrics) => ({ metrics }),
    (error: unknown) => ({ error }),
  );
  let stopping: Promise<void> | undefined;
  return {
    shutdown: () =>
      (stopping ??= (async () => {
        const started = await runtime;
        try {
          await context.shutdown();
        } finally {
          if ("metrics" in started) started.metrics?.stop();
        }
        if ("error" in started) throw started.error;
      })()),
  };
}
