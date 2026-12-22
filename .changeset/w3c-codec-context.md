---
"@mark1russell7/otel-ts": minor
---

`incomingContext()` reads `traceparent`, `tracestate` and `baggage` also when the program has no registered propagator for them. Before, it gave the root context, so each call started a new trace. The entry `/context` exports the W3C codec that it uses: `extractW3cTraceContext`, `injectW3cTraceContext`, `encodeW3cBaggage`, `decodeW3cBaggage`, `injectW3cBaggage`, `tracestateMembers`, the limits, and `allowedBaggage`.
