---
"@mark1russell7/otel-sink": patch
---

The new routes `GET /api/logs/page` and `GET /api/traces/page` give one page of the logs or of the trace search, the count of all the matches (`total`) and the cursor of the next page (`next`). A page starts at the time and the row of the last record of the page before (keyset, not offset). Thus each record of the window comes on one page only, also when new records arrive. The root entry has the new exports `logPage`, `tracePage`, `logPageWindowProblems`, `tracePageWindowProblems`, `logFilter`, `traceFilter` and the types `LogPage`, `TracePage`, `PageWindow`, `LogPageWindow` and `TracePageWindow`. PATCH: a new feature before 1.0.0.
