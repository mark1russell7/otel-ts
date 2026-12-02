---
"@mark1russell7/otel-sink": patch
---

The sink takes the types of the OTLP JSON body of logs from `@mark1russell7/otel-ts/otlp`, and exports them as before. `OtlpLogRecord` has the new optional field `severityText`, and the new type `OtlpScope` gives the scope of a group of records. A test sends the records of `@mark1russell7/otel-ts/page-health` through `POST /v1/logs`, and finds them with `GET /api/events?name=browser.page.*`.
