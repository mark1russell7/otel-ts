---
"@mark1russell7/otel-ts": patch
---

The entry `/page` has the new function `startVitals(report)`. It gives the Web Vitals of a report of the start watch. Each one has its standard name and its rating: `ttfb`, `fcp`, `lcp`, `cls` and `inp`. `vital()` of the entry `/page-usage` makes the event `browser.web_vital` of each one.

Before each report, the start watch also takes the entries that wait in the browser. Thus the last input before a person leaves is in the report. A browser that does not measure layout shifts now gives no attribute `cls`. Before, it gave the value 0.

The new entry `/lag-profile` has the profile of the lag monitors and the gate of their cost: `lagProfileOf`, `withLagProfile` and `lagCostGate`. It loads no package at run time, so a page with no SDK does not load the API for it. Its types come from `@mark1russell7/lag`.

PATCH: a new entry, a new export and a repair, before 1.0.0.
