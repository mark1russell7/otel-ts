---
"@mark1russell7/otel-ts": minor
"@mark1russell7/otel-sink": minor
---

BREAKING: our own telemetry names are in our own namespaces, so a later version of the semantic conventions cannot take them.

- The attributes `page.*` of page health are `otel_ts.page.*`, for example `otel_ts.page.load.id`.
- The events `browser.page.*` are `otel_ts.page.*`, for example `otel_ts.page.crash`. The values of `PAGE_HEALTH_EVENTS` change with them.
- The attributes `error.record.id`, `error.code`, `error.causes`, `error.procedure` and `error.input_digest` are `otel_ts.error.*`. The attributes `exception.type` and `exception.message` do not change.
- The attributes of the store metrics of the sink are `otel_sink.signal`, `otel_sink.retention.rule` and `otel_sink.prune.reason` (before: `signal`, `rule` and `reason`).

Records in a store keep the names that they came with. A query over an old window asks for the two names, for example `GET /api/events?name=browser.page.*` and `GET /api/events?name=otel_ts.page.*`. A retention rule for `browser.page.*` needs a second rule for `otel_ts.page.*`.
