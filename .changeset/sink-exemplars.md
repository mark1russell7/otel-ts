---
"@mark1russell7/otel-sink": minor
"@mark1russell7/otel-ts": patch
---

The sink keeps the exemplars of each metric point, and `GET /api/points` gives them in `exemplars`. It keeps 16 exemplars of each point at most: an even spread of their values, with the smallest and the largest. The link from metrics to traces now has the key `exemplar` and the precision `exact`: `linkTarget` gives the trace of the exemplar with the largest value. A point with no exemplar keeps the link by resource and time, which the new field `fallback` of the link names. The entry `@mark1russell7/otel-ts/otlp` has the new type `OtlpExemplar` and the optional field `exemplars` of a number point and a histogram point.

otel-sink: MINOR, because the key of one link changes, and before 1.0.0 a breaking change raises MINOR. otel-ts: PATCH, a new optional type before 1.0.0.
