---
"@mark1russell7/otel-sink": patch
---

A test holds the telemetry of each route. It has one case for each route of the entry `/routes`: one SERVER span in the trace of the caller, the duration of the request, and a CLIENT span for each read of the store. A new route with no case fails the test.
