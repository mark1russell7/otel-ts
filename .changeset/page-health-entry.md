---
"@mark1russell7/otel-ts": minor
---

The new entry `./page-health` reports the health of a page with no SDK and no Faro. `capturePageErrors()` captures the uncaught errors and the unhandled rejections as error records. `watchPageHealth()` also sends the crashes, discards and hangs of the earlier loads, from the live mark of `page-lifecycle-tracker/live-mark`. It sends a retraction when a reported load continues. `toOtlpLogs()` gives the body of `POST /v1/logs`. The new entry `./otlp` has the types of the OTLP JSON body of logs. The optional peer `page-lifecycle-tracker` is now `^0.1.3`. An install with strict peers and a version from 0.1.0 to 0.1.2 can fail, so this release is a MINOR.
