/**
 * The entry `@mark1russell7/otel-ts/context`: the one call that adds context
 * ids, for browsers and Node.js (docs/CONTEXT-DESIGN.md, section 3).
 *
 * This entry depends on `@opentelemetry/api` only. It registers nothing: the
 * context manager, the propagators and the processors come from `init()` or
 * `startNodeTelemetry()`. Without a registered context manager, `withContext`
 * still runs its function, but the values do not stay after an `await`.
 *
 * - The keys are data: `defineContextKeys` names each key, its cardinality and
 *   where it may go. A key that no call defined is refused.
 * - The common keys (`COMMON_CONTEXT_KEYS`: `enduser.id`, `session.id`,
 *   `request.id`, `record.id`, `otel_ts.workspace.id`, `client.address`) are
 *   always defined. `extendContextKeys` adds
 *   the keys of a program part to them.
 * - A key with `propagate: "internal"` goes in the W3C baggage, so the
 *   propagator of otel-ts can send it on an internal call.
 * - The W3C codec (`w3c-context.ts`) reads and writes the trace context and the
 *   baggage of a call when no registered propagator does it.
 * - A key with `propagate: "none"` stays in a context entry of its own. No
 *   baggage propagator sees it, so it never leaves the process.
 * - `linkedContext` (`linked-context.ts`) gives a context that adds a value with no
 *   copy of the other values, for a hot path.
 *
 * @packageDocumentation
 */
export * from "./context-keys.js";
export * from "./incoming-context.js";
export * from "./linked-context.js";
export * from "./w3c-context.js";
