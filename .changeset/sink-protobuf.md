---
"@mark1russell7/otel-sink": patch
---

The receiver takes OTLP protobuf (`application/x-protobuf`) on `POST /v1/traces`, `/v1/logs` and `/v1/metrics`, with gzip or without it. It is the default protocol of the OTLP exporters, thus a sender needs no `OTEL_EXPORTER_OTLP_PROTOCOL=http/json`. The same row decoders and the same limits apply, and the success reply is protobuf. The profiles path still takes only JSON. A metric with no name and an attribute with no key now have the empty string. The package has the new dependency `protobufjs`. PATCH: a new feature before 1.0.0.
