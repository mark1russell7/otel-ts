---
"@mark1russell7/otel-sink": patch
"@mark1russell7/otel-sink-ui": patch
---

The sink has the new route `GET /api/service-graph`. It gives the services as nodes and the calls between two services as edges. A call is a span whose parent span has another service. Each edge has its calls, its rate, its errors and the p50 and p95 of its durations. The root entry of the sink has the new export `serviceGraph`. The traces tab of the views has the new saved view "Graph": it draws the services and the calls, and a table gives the rate, the errors and the p95 of each edge. The model entry has the new exports `readServiceGraph`, `graphLayout`, `serviceGraphParams` and `sampleServiceGraph`. PATCH: a new feature before 1.0.0.
