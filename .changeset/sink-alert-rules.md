---
"@mark1russell7/otel-sink": patch
---

The sink evaluates alert rules. A rule is a PromQL or LogQL query with a reducer, a threshold and a pending time. Each change of the state of an instance is the event `otel_sink.alert.state`, and each notice is the event `otel_sink.alert.notification` with the values of CAP 1.2. Contact points, a policy tree and silences are data. The sink adds `GET /api/alerts`, the option `alerting` of `declare`, the variable `SINK_ALERTS`, the module `alerting.ts` and three metrics. This is a new feature with no change to the old API, so before 1.0.0 it is a patch.
