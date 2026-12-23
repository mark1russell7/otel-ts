---
"@mark1russell7/otel-ts": patch
---

The records of a crash, a discard and a hang of a page have the trace id and the span id of the last active span of the load. `watchPageHealth()` gives the live mark a function that reads the active span, and `liveMark.trace` replaces it for a page with no SDK. The ids come from the live mark of a `page-lifecycle-tracker` later than 0.1.3. With 0.1.3, the records have no trace id, as before. This is a new option, so before 1.0.0 it is a patch.
