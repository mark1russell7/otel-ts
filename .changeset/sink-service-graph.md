---
"@mark1russell7/otel-sink": patch
"@mark1russell7/otel-sink-ui": patch
---

The sink has the new route `GET /api/service-graph`. It gives the services as nodes and the calls between two services as edges. A call is a span whose parent span has another service. Each edge has its calls, its rate, its errors and the p50 and p95 of its durations. The root entry of the sink has the new export `serviceGraph` and the types `ServiceGraph`, `ServiceGraphNode` and `ServiceGraphEdge`, and `QUERY_ROUTES` has the new route. The traces tab of the views has the new saved view "Graph": it draws the services and the calls, and a table gives the rate, the errors and the p95 of each edge. The root entry of the views has the new exports `readServiceGraph`, `graphLayout`, `serviceGraphParams`, `sampleServiceGraph`, `edgePath`, `edgeMiddle`, `rateText`, `errorShareText`, `GRAPH_BOX`, `GRAPH_EDGE_LIMIT` and the types `ServiceGraphView`, `GraphNode`, `GraphEdge`, `GraphLayout` and `PlacedNode`. `SavedView` has the new value `graph`, and `SinkRoute` has the new route `service-graph`. PATCH: a new feature before 1.0.0.
