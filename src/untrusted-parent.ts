/**
 * The mark of a remote parent from a caller that is not trusted. `incomingContext` of `/context` sets it with trust
 * "trace", and the sampler of the Node entries reads it (node-sampler.ts). The mark is the span context of the caller
 * itself. Thus it holds only while that span context is the parent: a local span in the same context takes its place.
 */
import { createContextKey, trace, type Context, type SpanContext } from "@opentelemetry/api";

/** The key of the mark. `createContextKey` gives a symbol of the registry, so two copies of otel-ts share the key. */
const UNTRUSTED_PARENT = createContextKey("@mark1russell7/otel-ts/context untrusted parent");

/** This function gives `context` with `parent`, a span context that a caller which is not trusted sent, as its parent. */
export function withUntrustedParent(context: Context, parent: SpanContext): Context {
  return trace.setSpanContext(context, parent).setValue(UNTRUSTED_PARENT, parent);
}

/** This function gives the parent span context of `context` when a caller that is not trusted sent it. */
export function untrustedParent(context: Context): SpanContext | undefined {
  const parent = trace.getSpanContext(context);
  return parent !== undefined && context.getValue(UNTRUSTED_PARENT) === parent ? parent : undefined;
}
