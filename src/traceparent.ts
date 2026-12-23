/**
 * The W3C `traceparent` as text and as a span context. The entries `/spans` and `/context` use it, so it imports
 * `@opentelemetry/api` only.
 */
import { isSpanContextValid, type SpanContext } from "@opentelemetry/api";

/** The form of version `00` of a W3C `traceparent`. A later version can add fields after the flags. */
const TRACEPARENT = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(-.*)?$/;

/**
 * The remote span context of a W3C `traceparent`, or undefined when the value is not valid. The version `ff` is not
 * valid, and the version `00` has no more fields. A trace id or a span id of only zeros is not valid.
 */
export function parseTraceparent(value: string): SpanContext | undefined {
  // Lower case only, as the W3C propagator of `@opentelemetry/core` reads it
  const match = TRACEPARENT.exec(value.trim());
  if (!match) return undefined;
  const [, version, traceId, spanId, flags, rest] = match;
  if (version === "ff" || (version === "00" && rest !== undefined)) return undefined;
  const spanContext: SpanContext = {
    traceId: traceId as string,
    spanId: spanId as string,
    traceFlags: Number.parseInt(flags as string, 16),
    isRemote: true,
  };
  return isSpanContextValid(spanContext) ? spanContext : undefined;
}

/** The W3C `traceparent` of version `00` of a span context */
export function formatTraceparent(spanContext: SpanContext): string {
  const flags = (spanContext.traceFlags & 0xff).toString(16).padStart(2, "0");
  return `00-${spanContext.traceId}-${spanContext.spanId}-${flags}`;
}
