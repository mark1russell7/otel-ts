---
"@mark1russell7/otel-ts": patch
---

The entry `/context` has the new function `linkedContext(from)`. It gives a context whose `setValue()` adds a link and copies no map. Use it where a hot path adds more than one value for each call. `MAX_CONTEXT_LINKS` (32) is the most links before the next value drops the hidden values.

PATCH: a new export, before 1.0.0.
