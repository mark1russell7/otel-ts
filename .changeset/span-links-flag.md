---
"@mark1russell7/otel-sink": patch
---

The delete of a span looks for links only when the span came with links. A new column `linked` of the table `spans` holds the mark, and the store sets it for the rows of an existing file at its first open.
