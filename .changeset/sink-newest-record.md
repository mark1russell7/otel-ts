---
"@mark1russell7/otel-sink": patch
---

`GET /api/services` gives `newestMs` for each service: the time of its newest record of each signal. A service that sends only logs or metrics after its last span is thus not stale. The store keeps this time in one small table, which the first start of this version makes.
