---
"@mark1russell7/otel-ts": patch
---

The entry `/node/context` loads less code. It does not load `incomingContext()` now, because the start of a service does not read the headers of a call. The entry `/context` exports the same names as before. PATCH: no change of the API.
