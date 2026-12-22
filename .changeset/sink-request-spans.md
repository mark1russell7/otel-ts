---
"@mark1russell7/otel-sink": patch
---

Each query and each write of the API is one SERVER span in the trace of its caller, and the histogram `http.server.request.duration` has its duration. Before, a request started no span and did not join the trace. The new option `trustBaggage` of `declare` tells which requests can also give their baggage. The default drops it. This is a new feature with no change to the old API, so before 1.0.0 it is a patch.
