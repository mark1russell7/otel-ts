---
"@mark1russell7/otel-ts": patch
---

The entry `/page` has the new function `startVitals(report)`. It gives the Web Vitals of a report of the start watch by the names of the semantic conventions (`ttfb`, `fcp`, `lcp`, `cls`, `inp`), each with its rating. `vital()` of the entry `/page-usage` makes the event `browser.web_vital` of each one. The start watch now also takes the entries that the browser did not give yet when the page goes hidden, so the last input before a person leaves is in the report. PATCH: a new export and a repair, before 1.0.0.
