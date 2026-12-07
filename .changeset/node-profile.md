---
"@mark1russell7/otel-ts": patch
---

A new entry `/node/profile`: CPU profiles of a Node program, sent as OTLP profiles.

- `startNodeProfiles()` captures 10 s in each minute with the Profiler of `node:inspector`, with a sample each 10 ms. It sends each capture as OTLP profiles JSON to `/v1development/profiles` of `OTEL_EXPORTER_OTLP_ENDPOINT`. With no endpoint, or with `OTEL_PROFILES_EXPORTER=none`, it starts nothing.
- `captureCpuProfile()` gives one capture, and `cpuProfileToOtlp()` converts a CPU profile of V8 to OTLP profiles (opentelemetry-proto 1.12.0).
- The entry `/otlp` has the types of the OTLP profiles JSON, for the sink.

The entry installs no package. A patch: a new feature before 1.0.0, and no other entry changes.
