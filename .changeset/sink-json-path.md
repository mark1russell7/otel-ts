---
"@mark1russell7/otel-sink": patch
---

All reads build the JSON path of an attribute key with one function, thus they have one rule for the quotes. An attribute key with a backslash now selects its value. For example, `GET /api/events?distinct=<key>` groups by such a key. Before, the sink read no value for it.
