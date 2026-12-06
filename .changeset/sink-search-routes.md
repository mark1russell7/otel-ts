---
"@mark1russell7/otel-sink": patch
---

Two new query routes and a text search of logs. `GET /api/traces` finds the traces with a span that matches each filter: the span name, the least duration, the status, the service and the window. `GET /api/names?of=metrics|spans|events` gives the names of a signal for the pickers of a page. `GET /api/logs` takes `text`: only the records whose body contains the text.
