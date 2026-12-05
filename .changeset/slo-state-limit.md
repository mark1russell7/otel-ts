---
"@mark1russell7/otel-sink": patch
---

A flips indicator of an SLO can give `maxGapMs`: the longest time that one state record gives the state. After it, the time is no data, not bad time. Thus a lost flip does not make a stale state hold for the whole window. `measureStates` gives the measure from the state records. With no `maxGapMs`, the measure does not change. This is a patch: a new option before 1.0, and its default keeps the old behavior.
