---
"@mark1russell7/otel-sink-ui": patch
---

A click on a bar of the log volume sets the time range of the page to the bucket of that bar. The page shows the two times of the range, and a preset leaves it. The button Live is off in that range. The range of a link can now be absolute: `range=<from>-<to>`, in milliseconds since the epoch. The root entry has the new exports `barRange`, `rangeId` and `rangeIdOf`, and `rangeOf` also reads an absolute range. PATCH: a new feature before 1.0.0.
