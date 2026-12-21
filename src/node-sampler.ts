/**
 * The sampler of the entry `/node` for a caller that is not trusted (docs/CONTEXT-DESIGN.md, section 5).
 *
 * A parent-based sampler follows the sampled flag of a remote parent. Thus an outside caller can force the sampling of
 * each request, and each sampled trace costs money at its store. For the parent of a caller that is not trusted, this
 * sampler asks the sampler of the service as for a new trace of the service. The span keeps the trace id of the caller.
 */
import { createContextKey, trace, type Context, type SpanContext } from "@opentelemetry/api";
import { RandomIdGenerator, type Sampler } from "@opentelemetry/sdk-trace";

/**
 * The key of the mark that `incomingContext` of `/context` sets with trust "trace". `createContextKey` gives a symbol of
 * the registry, so this key is the key of context.ts, also from another copy of otel-ts.
 */
const UNTRUSTED_PARENT = createContextKey("@mark1russell7/otel-ts/context untrusted parent");

/**
 * The key of the planned trace id that `continueJunction` of `/spans` sets for a caller that is not trusted. The
 * description is the same in spans.ts, so the two get the same key.
 */
const UNTRUSTED_PLAN = createContextKey("@mark1russell7/otel-ts/spans untrusted plan");

/**
 * This function gives the parent span context of `context` when a caller that is not trusted sent it. The mark is the
 * span context of the caller itself. Thus it holds only while that span context is the parent: a local span in the same
 * context takes its place.
 */
function untrustedParent(context: Context): SpanContext | undefined {
  const parent = trace.getSpanContext(context);
  return parent !== undefined && context.getValue(UNTRUSTED_PARENT) === parent ? parent : undefined;
}

/**
 * This function gives `sampler` with one change: it does not follow the parent of a caller that is not trusted. For such a
 * parent, `sampler` decides with no parent and with a new random trace id. A ratio sampler decides from the trace id,
 * and the caller chooses the id that it sends. Thus the id of the caller cannot be the input of the decision. The same
 * holds for the root of a junction (`continueJunction` of `/spans`) with a trace id that a caller that is not trusted planned.
 *
 * All spans that start from the remote parent of one request get the same random id, thus the same decision. The local
 * children of those spans follow them, as the sampler of the service tells.
 */
export function untrustedParentSampler(sampler: Sampler): Sampler {
  const ids = new RandomIdGenerator();
  const draws = new WeakMap<SpanContext, string>();
  return {
    shouldSample(context, traceId, spanName, spanKind, attributes, links) {
      // A junction root with the planned trace id of a caller that is not trusted: a new random id decides
      if (context.getValue(UNTRUSTED_PLAN) === traceId && trace.getSpanContext(context) === undefined) {
        return sampler.shouldSample(context, ids.generateTraceId(), spanName, spanKind, attributes, links);
      }
      const parent = untrustedParent(context);
      if (parent === undefined) return sampler.shouldSample(context, traceId, spanName, spanKind, attributes, links);
      let draw = draws.get(parent);
      if (draw === undefined) draws.set(parent, (draw = ids.generateTraceId()));
      return sampler.shouldSample(trace.deleteSpan(context), draw, spanName, spanKind, attributes, links);
    },
    toString: () => `UntrustedParent{${sampler.toString()}}`,
  };
}
