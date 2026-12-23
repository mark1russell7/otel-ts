---
"@mark1russell7/otel-sink": minor
---

The shape of the traces reads the anchors of each token shape from `@mark1russell7/text/redact` (the field `anchors` of `SecretShape`). The export `SECRET_ANCHORS` goes away: read `anchors` of the shapes in `SECRET_SHAPES`. A shape of the caller with `anchors` now uses the filter in SQLite.
