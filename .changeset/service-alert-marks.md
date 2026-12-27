---
"@mark1russell7/otel-sink": patch
---

The events of the charts for one service now include the alerts about that service. The sink writes an alert record with its own service, so the filter `service` of `GET /api/chart-events` removed each alert before. Now the filter also reads the label `service` of the alert.
