---
"@mark1russell7/otel-ts": patch
---

The entries `/node` and `/node/export` load each OTLP exporter only when the variables name its signal and its protocol. A service that sends only spans as OTLP JSON installs only `@opentelemetry/exporter-trace-otlp-http` of the six exporters. A missing exporter package is an error that names the package and the setting that needs it.

The six exporters were optional peer dependencies before this change, and they stay so. Before, the import of `/node/export` failed when any one of them was missing. Thus each setup that worked before works the same.
