/**
 * The load of an optional peer package when a setting needs it. The entry `/node/export` loads each OTLP exporter
 * only for the signal and the protocol that the variables name. Thus a service that sends only spans as OTLP JSON
 * installs only `@opentelemetry/exporter-trace-otlp-http` of the six exporters.
 *
 * The load is synchronous, through `require()`, so the functions of the entries `/node` and `/node/export` keep their
 * synchronous signatures. Each exporter package has a CommonJS build. But in an ES module program, `require()` loads
 * the CommonJS build of the exporter and of its dependencies. That is a second copy next to their ES modules. An async caller
 * prevents this: `preloadPeer()` loads the package with `import()` first, and `loadPeer()` then gives that module.
 */
import { createRequire } from "node:module";

const load = createRequire(import.meta.url);

/** The peer packages that `preloadPeer()` loaded as ES modules, by name. */
const preloaded = new Map<string, unknown>();

/** The error of a missing peer package: it names the package and the setting that needs it. */
function missingPeer(name: string, setting: string, error: unknown): Error {
  return new Error(`${setting} needs the package ${name}. Install it next to @mark1russell7/otel-ts.`, { cause: error });
}

/**
 * True when `error` is the error of a missing package `name`, from `require()` or from `import()`. A loader that wraps
 * the error (for example a test runner or a bundler) keeps it in `cause`, so the function also reads up to 4 causes.
 */
export function isMissing(error: unknown, name: string, depth = 0): boolean {
  if (!(error instanceof Error) || depth > 4) return false;
  const code = (error as NodeJS.ErrnoException).code;
  if ((code === "MODULE_NOT_FOUND" || code === "ERR_MODULE_NOT_FOUND") && error.message.includes(name)) return true;
  return isMissing(error.cause, name, depth + 1);
}

/**
 * True when `error` is the error of an import of the subpath `subpath` of the package `name`, for example `./node`. The
 * installed version of the package does not export that subpath: it is an older version. The function also reads up to 4
 * causes, as `isMissing()` does.
 */
export function isUnexported(error: unknown, name: string, subpath: string, depth = 0): boolean {
  if (!(error instanceof Error) || depth > 4) return false;
  const code = (error as NodeJS.ErrnoException).code;
  // The message names the package.json file of the package. On Windows, that path has backslashes.
  const message = error.message.replaceAll("\\", "/");
  if (code === "ERR_PACKAGE_PATH_NOT_EXPORTED" && message.includes(`'${subpath}'`) && message.includes(name)) return true;
  return isUnexported(error.cause, name, subpath, depth + 1);
}

/**
 * This function loads the peer package `name` with `import()`, so a later `loadPeer()` of `name` gives its ES module
 * and loads no CommonJS copy. A second call of the same package does nothing. A missing package is an error that
 * names the package and the setting that needs it.
 */
export async function preloadPeer(name: string, setting: string): Promise<void> {
  if (preloaded.has(name)) return;
  try {
    preloaded.set(name, await import(name));
  } catch (error) {
    if (isMissing(error, name)) throw missingPeer(name, setting, error);
    throw error;
  }
}

/**
 * This function gives the module of the peer package `name`: the ES module of `preloadPeer()`, else the CommonJS
 * module of `require()`. A missing package is an error that names the package and the setting that needs it.
 */
export function loadPeer<T>(name: string, setting: string): T {
  if (preloaded.has(name)) return preloaded.get(name) as T;
  try {
    return load(name) as T;
  } catch (error) {
    if (isMissing(error, name)) throw missingPeer(name, setting, error);
    throw error;
  }
}
