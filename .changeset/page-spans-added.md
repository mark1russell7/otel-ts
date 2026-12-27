---
"@mark1russell7/otel-ts": patch
---

`toOtlpSpans` of `/page-health` has the new option `added`: a function that gives the attributes that the host puts on each span, for example the person that sent it. The allow-list does not apply to them, and they win over an attribute of the page with the same key.
