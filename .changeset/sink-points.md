---
"@mark1russell7/otel-sink": patch
---

The sink answers queries of metric points. `GET /api/points?name=<name>` gives the points of one metric name, or of a prefix with a last `*`, the newest first. The new exports are `points`, `pointWindowOf`, `pointWindowProblems`, `PointView`, `PointWindow` and `HistogramView`.

This is a patch, because the version is below 1.0.0 and the change adds a feature. It breaks no caller.
