---
"@mark1russell7/otel-sink": patch
---

The query gate measures the text search of logs (`GET /api/logs?text=`) at 10^4, 10^5 and 10^6 log records in a window of one week. The README tells when a sink needs an index for this search. The sink does not change.
