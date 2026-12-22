---
"@mark1russell7/otel-sink-ui": patch
---

The text of a duration and of an error share comes from `@mark1russell7/quantity`. A duration that rounds to the next unit shows in that unit: 999.96 ms gives `1 s`, not `1000 ms`. A duration from 100 ms shows whole milliseconds. PATCH: a fix before 1.0.0.
