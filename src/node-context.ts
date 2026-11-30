/**
 * The entry `@mark1russell7/otel-ts/node/context`: the context of a Node service that exports nothing, with no
 * SDK of `@opentelemetry/sdk-node`.
 *
 * It registers the one context (docs/CONTEXT-DESIGN.md) as the entry `/node` does with export off:
 * AsyncLocalStorage, the propagator of otel-ts (the trace context on each call, the baggage on internal calls
 * only), and a tracer provider with the resource of the service. Each span gets a trace id, so the ids go
 * through the service and into its own log lines. With the option `meterProvider`, it also registers the meter
 * provider of the service.
 *
 * The entry `/node` loads `@opentelemetry/sdk-node` and each exporter also with export off. This entry loads
 * none of them, and no instrumentation. Thus a small service pays only for the context. A service that exports
 * imports `/node`.
 *
 * A service that exports only when its settings name an endpoint uses `loadOtelEnv()` and `spanProcessorsFromEnv()`.
 * The first reads the `OTEL_*` variables of a file in the folder of the service. The second loads the exporters of the
 * entry `/node/export` only when `OTEL_EXPORTER_OTLP_ENDPOINT` has a value:
 *
 * ```ts no-run
 * import { join } from "node:path";
 * import { loadOtelEnv, spanProcessorsFromEnv, startNodeContext } from "@mark1russell7/otel-ts/node/context";
 *
 * loadOtelEnv(join(serviceHome, "otel.env"));
 * const telemetry = startNodeContext({ serviceName: "my-service", spanProcessors: await spanProcessorsFromEnv() });
 * ```
 *
 * Only one part of a program registers the context: `startNodeContext()` and `startNodeTelemetry()` refuse each
 * other until the `shutdown()` of the first.
 *
 * @packageDocumentation
 */
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import type { Attributes } from "@opentelemetry/api";
import type { SpanProcessor } from "@opentelemetry/sdk-trace";
import type { NodeMeterProviderFactory } from "./node-meter.js";
import { registerNodeContext } from "./node-registration.js";

export type { NodeMeterProvider, NodeMeterProviderFactory } from "./node-meter.js";

/** The configuration of `startNodeContext()` */
export interface NodeContextOptions {
  /** The service name. Default: `OTEL_SERVICE_NAME`, else "node-service". */
  serviceName?: string;
  /**
   * The attributes of the resource of the service, for example `service.version` and `service.instance.id`
   * (the copy of the service). They win over the detected attributes and over `OTEL_RESOURCE_ATTRIBUTES`.
   */
  resourceAttributes?: Attributes;
  /**
   * The span processors. Default: none, and no span leaves the process. A test gives a processor with the
   * exporter of its capture.
   */
  spanProcessors?: readonly SpanProcessor[];
  /**
   * The meter provider of the service, from the resource of the service. Default: none, and the meters of the API
   * record nothing. `exportMeterProvider()` of the entry `/node/export` gives one that exports the metrics.
   */
  meterProvider?: NodeMeterProviderFactory;
  /** The environment of the service name and of `OTEL_NODE_RESOURCE_DETECTORS`. Default: `process.env`. */
  env?: NodeJS.ProcessEnv;
}

/** The result of `startNodeContext()` */
export interface NodeContext {
  /**
   * Flush the span processors and the meter provider, stop the two providers, and remove the registration of the
   * context. A second call does nothing. A service of `@mark1russell7/service` calls it in its last stage, `flush the output`.
   */
  shutdown(): Promise<void>;
}

/**
 * Register the context of a Node service that exports nothing. A second call before the `shutdown()` of the
 * first is an error. It adds no listener for a signal: the service calls `shutdown()` at its stop.
 */
export function startNodeContext(options: NodeContextOptions = {}): NodeContext {
  const registration = registerNodeContext("startNodeContext()", options);
  return { shutdown: () => registration.stop() };
}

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
 */
export async function spanProcessorsFromEnv(env: NodeJS.ProcessEnv = process.env): Promise<SpanProcessor[]> {
  if (!env["OTEL_EXPORTER_OTLP_ENDPOINT"]) return [];
  const { exportSpanProcessors } = await import("./node-export.js");
  return exportSpanProcessors({ env });
}
