---
"@mark1russell7/otel-ts": patch
---

The entry `/page` has the new function `startVitals(report)`. It gives the Web Vitals of a report of the start watch by their standard names: `ttfb`, `fcp`, `lcp`, `cls` and `inp`. Each one has its rating. `vital()` of the entry `/page-usage` makes the event `browser.web_vital` of each one.

When the page goes hidden, the start watch also takes the entries that wait in the browser. Thus the last input before a person leaves is in the report. PATCH: a new export and a repair, before 1.0.0.
