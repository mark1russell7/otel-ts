---
"@mark1russell7/otel-sink": patch
---

`sloCrossings(state, budgets, timeMs)` gives the crossings of the fast and slow burn alerts of the SLOs, one tick at a time, from the answers of `GET /api/slo`. An alert starts at its threshold and stops below the threshold times `1 - hysteresis`. Each crossing carries its evidence (the query, the value, the threshold and the burn rate of each window), so an event of the crossing keeps its meaning after a prune.
