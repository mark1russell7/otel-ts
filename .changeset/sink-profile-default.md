---
"@mark1russell7/otel-sink": patch
---

The default rule of the profiles is 192 MiB, not 64 MiB. The old size held 2 days of one busy service, and the rule has an age of 7 days. The size is still less when the other rules leave less space under the hard limit.
