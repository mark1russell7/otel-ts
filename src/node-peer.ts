/**
 * The load of an optional peer package when a setting needs it. The entry `/node/export` loads each OTLP exporter
 * only for the signal and the protocol that the variables name. Thus a service that sends only spans as OTLP JSON
 * installs only `@opentelemetry/exporter-trace-otlp-http` of the six exporters.
 *
 * The load is synchronous, through `require()`, so the functions of the entries `/node` and `/node/export` keep their
 * synchronous signatures. Each exporter package has a CommonJS build.
 */
import { createRequire } from "node:module";

const load = createRequire(import.meta.url);

/**
 * This function gives the module of the peer package `name`. A missing package is an error that names the package
 * and the setting that needs it.
 */
export function loadPeer<T>(name: string, setting: string): T {
  try {
    return load(name) as T;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "MODULE_NOT_FOUND" && error instanceof Error && error.message.includes(name)) {
      throw new Error(`${setting} needs the package ${name}. Install it next to @mark1russell7/otel-ts.`, { cause: error });
    }
    throw error;
  }
}
