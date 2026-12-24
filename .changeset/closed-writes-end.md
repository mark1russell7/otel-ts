---
"@mark1russell7/otel-sink": patch
---

A write of a note or of a silence ends when its client closes the connection during the request hook. Before, the sink waited without an end for the body. That request had no span and no duration, and it stayed in memory.
