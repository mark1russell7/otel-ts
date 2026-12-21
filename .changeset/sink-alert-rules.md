---
"@mark1russell7/otel-sink": patch
---

The sink evaluates alert rules. A rule is a PromQL or LogQL query with a reducer, a threshold and a pending time. Each change of the state of an instance is the event `otel_sink.alert.state`, and each notice is the event `otel_sink.alert.notification` with the values of CAP 1.2. Contact points, a policy tree and silences are data. The sink adds `GET /api/alerts`, the option `alerting` of `declare`, the variable `SINK_ALERTS`, the module `alerting.ts` and three metrics. This is a new feature with no change to the old API, so before 1.0.0 it is a patch. A rule with no data sends a notice by default, as in Grafana. The option `alertLimits` gives a time limit for each rule, a time budget for each tick and a time limit for each delivery. By default, a failure of the alerting worker is an error log record with the trace of its tick.
