---
"@mark1russell7/otel-sink": patch
---

A notice of an alert that a contact point did not take goes again. Before, a failed alert waited for the repeat interval (4 hours by default), and a failed end was lost. The first wait is 30 seconds, and each next wait is two times longer. A restart keeps the notices that did not go out. When the store takes no write, the records of the states and of the notices wait. The next tick writes them, so the state history has no hole. Each delivery is a span `otel_sink.alert.deliver`.
