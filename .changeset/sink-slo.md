---
"@mark1russell7/otel-sink": patch
---

The sink gives the error budget of each SLO. It adds `GET /api/slo`, the SLOs as data in the file of `SINK_SLO`, and the functions `budget`, `downTime`, `sloProblems` and `sloOf`. An SLO has the indicator `flips` (the down time of a check) or `spans` (the spans with the status error). The answer has the spent share of the budget and the burn rates of 5 min, 30 min, 1 h and 6 h. This is a new feature with no change to the old API, so before 1.0.0 it is a patch.
