---
"@mark1russell7/otel-sink": patch
---

The sink answers the query APIs of Loki, Prometheus and Tempo. Thus a Grafana server with no change reads the sink as three data sources in Explore. The new routes run the LogQL, PromQL and TraceQL subsets of the sink and give the documented shapes of each API. A trace by its id is protobuf with `Accept: application/protobuf`. The root entry has the new exports `grafana`, `GRAFANA_ROUTES` and `labelNameOf`. CI starts a Grafana server in Docker and reads one log, one series and one trace through it. PATCH: a new feature before 1.0.0.
