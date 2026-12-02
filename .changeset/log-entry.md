---
"@mark1russell7/otel-ts": patch
---

The new entry `/log` gives a library a logger for its diagnostics: `diagnostics(name)` with `debug`, `info`, `warn` and `error`. Each record goes to the global logger provider, in the active context. The entry imports only `@opentelemetry/api` and `@mark1russell7/text`, so a library installs no SDK. `/error` also exports `redactText`. This is a new feature with no change to the old API, so before 1.0.0 it is a patch.
