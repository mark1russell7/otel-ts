---
"@mark1russell7/otel-ts": minor
---

The samplers of the entries `/node` and `/node/context` do not follow the sampled flag of a caller that is not trusted. Such a caller is one that `incomingContext` read with trust `"trace"`, the default, also through `runInIncomingSpan`. Before, an outside caller forced the sampling of each request with the flag `01`, and each sampled trace costs money at its store. Now the service decides as for a new trace of its own, with its ratio, and the span keeps the trace id of the caller. The flag `00` of such a caller does not stop the sampling. A caller with trust `"all"` does not change. A service that follows the decision of its caller must give trust `"all"` to that caller. MINOR before 1.0.0: a change of behavior.
