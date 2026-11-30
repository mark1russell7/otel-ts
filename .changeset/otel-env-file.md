---
"@mark1russell7/otel-ts": patch
---

The new entry `/node/env` has two functions for a service that reads its export settings from a file. `loadOtelEnv(file)` sets only the `OTEL_` variables of the file that the environment does not have. A missing file sets nothing. `spanProcessorsFromEnv()` loads the exporters of `/node/export` only when `OTEL_EXPORTER_OTLP_ENDPOINT` has a value. The functions are not in `/node/context`, because the memory gate of that entry stays the same.
