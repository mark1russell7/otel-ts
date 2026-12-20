---
"@mark1russell7/otel-sink-ui": patch
---

A click on a bar of the log volume sets the time range of the page to the bucket of that bar. The bucket is an absolute range: the page shows its two times, a preset leaves it, and the link holds it in `from` and `to`. A bar of less than 1 s gives no range. The button Live is off in each absolute range. The root entry has the new export `barRange`. PATCH: a new feature before 1.0.0.
