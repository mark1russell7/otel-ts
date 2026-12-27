---
"@mark1russell7/otel-ts": patch
---

The new option `defaultContext` of `init()` gives the values of the context keys for each span and each log record that no `withContext()` covers. Thus the automatic spans of a page (its load, a click, a fetch) carry the person of the page in `enduser.id`. PATCH: a new optional option with no change to the old behavior, before 1.0.0.
