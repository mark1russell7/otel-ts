---
"@mark1russell7/otel-sink": patch
---

The errors query and the trace search take an optional person filter `enduser`: the attribute `enduser.id` of a record, or else of its resource. Each trace of the trace search and of a TraceQL answer gives `endusers`, the persons of its spans. PATCH: a new optional parameter and a new field of a result before 1.0.0.
