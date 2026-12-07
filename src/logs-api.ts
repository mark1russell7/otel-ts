/**
 * The logger provider of a start in each logs API of OpenTelemetry JS (docs/CONTEXT-DESIGN.md, section 4).
 *
 * OpenTelemetry JS has two logs APIs. `@opentelemetry/api` has a logs API from version 1.10, and the SDK 3 registers
 * its logger provider there. The package `@opentelemetry/api-logs` is the older API. It keeps its logger provider in
 * a global of its own. Thus a provider of the first API is not a provider of the second.
 *
 * Before, a start of otel-ts registered its provider in `@opentelemetry/api` only. A library that logs with
 * `@opentelemetry/api-logs` got the no-op logger, and its records went nowhere.
 *
 * Each start gives its provider to the two APIs. The global of `@opentelemetry/api-logs` has a `Symbol.for` key, so
 * each copy of the package in a program reads the same global. This file writes that global and does not import the
 * package. Thus a program installs no new package.
 *
 * The two APIs get the same provider object. Thus a record of each API has the same processors: it gets the trace
 * context and the context keys of its call. A tool that writes one time to each registered provider writes one time.
 *
 * This file loads `@opentelemetry/api` only.
 */
import { createNoopLogger, type LoggerProvider } from "@opentelemetry/api";

/** The key of the global logger provider of `@opentelemetry/api-logs` (its `internal/global-utils`) */
const API_LOGS_GLOBAL = Symbol.for("io.opentelemetry.js.api.logs");

/** The compatibility version of the global of `@opentelemetry/api-logs`. Each copy asks with its own version. */
const API_LOGS_VERSION = 1;

/** The mark of a getter of otel-ts. The stop removes only a getter with this mark. */
const SHARED = Symbol.for("@mark1russell7/otel-ts/shared logger provider");

/** The global of `@opentelemetry/api-logs`: a function that gives the provider to a copy with a compatible version */
type ApiLogsGetter = ((version: number) => LoggerProvider) & { [SHARED]?: true };

/** The global object, with the global of `@opentelemetry/api-logs` */
const globals = globalThis as { [API_LOGS_GLOBAL]?: ApiLogsGetter };

/** The provider for a copy with another compatibility version: each logger does nothing, as in the package */
const NOOP_LOGGER_PROVIDER: LoggerProvider = { getLogger: () => createNoopLogger() };

/**
 * Give `provider` to each copy of `@opentelemetry/api-logs` in the program. A start calls it with the provider that
 * is global in `@opentelemetry/api`. A provider that a part of the program set there first stays, and this call does
 * nothing.
 *
 * A logger that a module takes from a copy after this call writes to `provider`. A logger that a module took before
 * this call stays a no-op logger: the proxy of a copy gets its provider only from a call of that copy.
 */
export function shareLoggerProvider(provider: LoggerProvider): void {
  if (globals[API_LOGS_GLOBAL] !== undefined) return;
  const give = (version: number): LoggerProvider => (version === API_LOGS_VERSION ? provider : NOOP_LOGGER_PROVIDER);
  globals[API_LOGS_GLOBAL] = Object.assign(give, { [SHARED]: true as const });
}

/** Remove the provider of `shareLoggerProvider()`. A provider that another part of the program set stays. */
export function unshareLoggerProvider(): void {
  if (globals[API_LOGS_GLOBAL]?.[SHARED] === true) delete globals[API_LOGS_GLOBAL];
}
