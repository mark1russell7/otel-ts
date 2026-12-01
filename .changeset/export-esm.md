---
"@mark1russell7/otel-ts": patch
---

`spanProcessorsFromEnv()` of the entry `/node/env` loads the OTLP trace exporter with `import()`. Before, the load through `require()` added a CommonJS copy of the exporter and of its OpenTelemetry dependencies to an ES module program. In one service, that was 216 modules and 1.2 MB of RSS. The entry `/node/export` exports `preloadOtlpExporters()` for the other async callers.

This is a patch: before 1.0.0, a new export raises PATCH. The synchronous functions keep their behavior.
