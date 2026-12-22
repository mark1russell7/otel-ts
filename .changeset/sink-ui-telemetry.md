---
"@mark1russell7/otel-sink-ui": patch
---

The views give their own telemetry through the global OpenTelemetry API: a CLIENT span and a `db.client.operation.duration` point for each query, a span for each panel draw, each link open, each tab change and each reload, and an error record with its trace for each failed read. The package now depends on `@mark1russell7/otel-ts` and `@opentelemetry/api`. PATCH: a new feature before 1.0.0, with no change to the exports.
