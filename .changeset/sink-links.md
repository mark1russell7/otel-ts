---
"@mark1russell7/otel-sink": patch
---

The sink gives the links between the signals. `LINKS` holds the 12 directed links between logs, metrics, traces and profiles, and `GET /api/links` gives them. `linkTarget` gives the query of a link for one record. Each query takes `until`, and `GET /api/logs` gives the log records of a window. Six links are live, and the six links of the profiles are missing. This is a new feature with no change to the old API, so before 1.0.0 it is a patch.
