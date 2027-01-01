---
"@mark1russell7/otel-sink": patch
---

A lost request body is an error of the client. When the client closes the connection before its body arrives, the sink records the status 400, not 500. This applies to the routes of the OTLP receiver, the `POST` routes of the Prometheus API and `POST /api/trace-shape/retired`. An export with a lost body now has the outcome `refused` in `otel_sink.intake.exports`, not `failed`.

The body of a retire now has the limit of the notes and the silences: 64 KiB, not 8 MiB. Each valid input is smaller.
