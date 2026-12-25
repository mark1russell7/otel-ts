---
"@mark1russell7/otel-ts": patch
"@mark1russell7/otel-sink-ui": patch
---

The link of a trace and the link of a derived field give their value to `replaceAll` as a function. A `$` in a value can thus never change the link.
