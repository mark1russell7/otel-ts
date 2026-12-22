---
"@mark1russell7/otel-sink": patch
---

The time of `GET /api/service-graph` no longer grows with the size of the store. The statement finds the parent of each call in the spans of the window first. It reads the table of the spans only for a parent that starts outside the window.
