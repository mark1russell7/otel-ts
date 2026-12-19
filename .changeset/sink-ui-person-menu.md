---
"@mark1russell7/otel-sink-ui": patch
---

The traces view has a person menu. It shows when the traces carry persons (`endusers` of otel-sink), and a pick sends `enduser` to the route `traces`, so a reader finds the errors of one person. Each trace line shows its persons. `TraceRow` has `endusers`, `TraceFilter` has `enduser`, and `personChoices`, `personText` and `spanPerson` are new. PATCH: a new feature before 1.0.0.
