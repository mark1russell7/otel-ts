---
"@mark1russell7/otel-sink": patch
---

A write of a note or of a silence now ends when its client closes the connection during the request hook. Before, the sink waited for a body that never came. That request had no span and no duration, and it stayed in memory.
