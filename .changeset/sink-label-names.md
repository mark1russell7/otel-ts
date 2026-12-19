---
"@mark1russell7/otel-sink": patch
---

The route `GET /api/names` has the new signal `labels`. `?of=labels` gives the attribute keys of the log records and the events of the window. `?of=labels&label=<key>` gives the values of one key, as the text that a LogQL matcher compares. The key `service` gives the services. Each row has its count, its newest time and its services. The root entry has the new exports `labelsQuery` and `SERVICE_LABEL`. PATCH: a new feature before 1.0.0.
