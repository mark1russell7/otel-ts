---
"@mark1russell7/otel-sink-ui": patch
---

The profiles view shows the exact spans of a function when the samples of the sink have span ids, with the time of the function in each span. A sink with no span ids gives the list by time window as before. The new fields of `FlameSpans` are optional, so before 1.0.0 it is a patch.
