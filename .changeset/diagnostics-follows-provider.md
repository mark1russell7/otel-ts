---
"@mark1russell7/otel-ts": patch
---

A logger of `diagnostics()` of the entry `/log` follows the global logger provider. Each record goes to the provider of that moment. Before, the logger kept the first provider that it used. Thus the records after a second provider went to the stopped one. PATCH: a bug fix with no change of the API.
