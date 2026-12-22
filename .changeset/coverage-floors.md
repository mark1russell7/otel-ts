---
"@mark1russell7/otel-sink": patch
---

The sink checks the coverage of the context keys against floors. A floor is data: a service, a signal, a key and the least share of the records that carry the key. The sink adds the variable `SINK_COVERAGE`, the option `coverage` of `declare`, the worker `coverage-check`, `GET /api/coverage/floors`, three metrics and the functions `coverageCheck`, `coverageFloorReadings`, `coverageGateOf` and `coverageGateProblems`. This is a new feature with no change to the old API, so before 1.0.0 it is a patch.
