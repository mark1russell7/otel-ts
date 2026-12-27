import type { LogRecordProcessor } from "@opentelemetry/sdk-logs";
import type { SpanProcessor } from "@opentelemetry/sdk-trace";
import type { Context } from "@opentelemetry/api";
import { ATTR_SESSION_ID } from "./constants.js";
import { contextValues } from "./context-keys.js";
import type { DefaultContextReader } from "./default-context.js";
import { createAttributesLogRecordProcessor, createAttributesSpanProcessor, type ContextAttributesReader } from "./context-processors.js";

/** Returns the current session ID; called once per log record or span */
export type SessionIdReader = () => string;

/*
 * The OpenTelemetry Browser SDK's session-processor pattern: `session.id` is
 * an attribute of each log record and span, read as the record is created,
 * not a resource attribute. Resources are fixed for the life of a provider,
 * so a resource `session.id` goes stale when the session rotates, and on the
 * metrics resource it inflates Prometheus `target_info`.
 *
 * A `session.id` the caller set explicitly (e.g. on a `session.end` event
 * for the previous session) is kept.
 *
 * These are a case of the processors of the context keys
 * (context-processors.ts), with the session as the source of the value.
 */

/** Sets `session.id` on each log record as it is emitted */
export function createSessionLogRecordProcessor(
  getSessionId: SessionIdReader,
): LogRecordProcessor {
  return createAttributesLogRecordProcessor(() => ({ [ATTR_SESSION_ID]: getSessionId() }));
}

/** Sets `session.id` on each span as it starts */
export function createSessionSpanProcessor(
  getSessionId: SessionIdReader,
): SpanProcessor {
  return createAttributesSpanProcessor(() => ({ [ATTR_SESSION_ID]: getSessionId() }));
}

/*
 * The session and the context keys in one processor, so `session.id` has one
 * writer. A `session.id` that the program put in the context with
 * `withContext` wins over the session of the reader, as an attribute of the
 * caller does.
 */

const NO_DEFAULTS: DefaultContextReader = () => ({});

/** The `session.id` of the reader, then the default context, then the value of each defined context key of `from` */
export function sessionContextReader(getSessionId: SessionIdReader, defaults: DefaultContextReader = NO_DEFAULTS): ContextAttributesReader {
  return (from: Context) => ({ [ATTR_SESSION_ID]: getSessionId(), ...defaults(), ...contextValues(from) });
}

/** Sets `session.id` and each defined context key on each log record as it is emitted */
export function createSessionContextLogRecordProcessor(getSessionId: SessionIdReader, defaults?: DefaultContextReader): LogRecordProcessor {
  return createAttributesLogRecordProcessor(sessionContextReader(getSessionId, defaults));
}

/** Sets `session.id` and each defined context key on each span as it starts */
export function createSessionContextSpanProcessor(getSessionId: SessionIdReader, defaults?: DefaultContextReader): SpanProcessor {
  return createAttributesSpanProcessor(sessionContextReader(getSessionId, defaults));
}
