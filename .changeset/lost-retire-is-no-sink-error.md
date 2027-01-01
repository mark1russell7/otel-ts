---
"@mark1russell7/otel-sink": patch
---

A lost request body is an error of the client. `POST /api/trace-shape/retired` and the `POST` routes of the Prometheus API record the status 400 when the client closes the connection before its body arrived. Before, the span and the duration had the status 500, so a fault of the client counted as an error of the sink. The body of a retire now has the limit of the notes and the silences: 64 KiB, not 8 MiB. Each valid input is smaller.
