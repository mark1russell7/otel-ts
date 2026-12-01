/**
 * The entry `@mark1russell7/otel-ts/node/env`: the export settings of a Node service, from a file in its own folder.
 *
 * A service that exports only when its settings name an endpoint uses `loadOtelEnv()` and `spanProcessorsFromEnv()`.
 * The first reads the `OTEL_*` variables of a file in the folder of the service. The second loads the exporters of the
 * entry `/node/export` only when `OTEL_EXPORTER_OTLP_ENDPOINT` has a value:
 *
 * ```ts no-run
 * import { join } from "node:path";
 * import { startNodeContext } from "@mark1russell7/otel-ts/node/context";
 * import { loadOtelEnv, spanProcessorsFromEnv } from "@mark1russell7/otel-ts/node/env";
 *
 * loadOtelEnv(join(serviceHome, "otel.env"));
 * const telemetry = startNodeContext({ serviceName: "my-service", spanProcessors: await spanProcessorsFromEnv() });
 * ```
 *
 * These functions are not in `/node/context`, because the memory gate of that entry holds each byte of a small service.
 *
 * @packageDocumentation
 */
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import type { SpanProcessor } from "@opentelemetry/sdk-trace";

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
