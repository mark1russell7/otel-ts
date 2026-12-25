---
"@mark1russell7/otel-sink": patch
---

The store keeps the trace ids and the span ids as 16 and 8 bytes, not as 32 and 16 hex digits. Thus the rows and the indexes of the ids are smaller, and the prune of a span row costs less. No answer of the sink changes: each id is a text of lower-case hex digits. The first start writes the old rows again in one transaction. The sink takes no export in that time, and an older version cannot open the file after it. A tool that reads the file with SQL gets the digits with `lower(hex(trace_id))`.
