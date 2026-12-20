/**
 * The sampler of the Node entries for a caller that is not trusted (docs/CONTEXT-DESIGN.md, section 5).
 *
 * A parent-based sampler follows the sampled flag of a remote parent. Thus an outside caller can force the sampling of
 * each request, and each sampled trace costs money at its store. For the parent of a caller that is not trusted, this
 * sampler asks the sampler of the service as for a new trace of the service. The span keeps the trace id of the caller.
 */
import { trace, type SpanContext } from "@opentelemetry/api";
import { RandomIdGenerator, type Sampler } from "@opentelemetry/sdk-trace";
import { untrustedParent } from "./untrusted-parent.js";

/**
 * This function gives `sampler` with one change: it does not follow the parent of a caller that is not trusted. For such a
 * parent, `sampler` decides with no parent and with a new random trace id. A ratio sampler decides from the trace id,
 * and the caller chooses the id that it sends. Thus the id of the caller cannot be the input of the decision.
 *
 * All spans that start from the remote parent of one request get the same random id, thus the same decision. The local
 * children of those spans follow them, as the sampler of the service tells.
 */
export function untrustedParentSampler(sampler: Sampler): Sampler {
  const ids = new RandomIdGenerator();
  const draws = new WeakMap<SpanContext, string>();
  return {
    shouldSample(context, traceId, spanName, spanKind, attributes, links) {
      const parent = untrustedParent(context);
      if (parent === undefined) return sampler.shouldSample(context, traceId, spanName, spanKind, attributes, links);
      let draw = draws.get(parent);
      if (draw === undefined) draws.set(parent, (draw = ids.generateTraceId()));
      return sampler.shouldSample(trace.deleteSpan(context), draw, spanName, spanKind, attributes, links);
    },
    toString: () => `UntrustedParent{${sampler.toString()}}`,
  };
}
