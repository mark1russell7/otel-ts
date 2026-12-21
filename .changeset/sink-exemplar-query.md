---
"@mark1russell7/otel-sink": patch
---

The new route `GET /api/exemplars?query=<PromQL>` gives the exemplars of the series that a PromQL query reads, with the same parameters and the same refusals as `GET /api/promql`. An exemplar of a histogram is on the bucket series that holds its value. `GET` and `POST /api/v1/query_exemplars` of the Prometheus API now give these exemplars with the labels `trace_id` and `span_id`, so Grafana shows a mark for each one. The example data source of Prometheus links `trace_id` to the traces data source. The root entry has the new exports `promqlExemplars`, `MAX_EXEMPLARS`, `PromqlExemplars` and `ExemplarSeries`, and `QUERY_ROUTES` has the new route. PATCH: a new feature before 1.0.0.
