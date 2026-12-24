---
"@mark1russell7/otel-sink": patch
"@mark1russell7/otel-ts": patch
---

`rate`, `irate` and `increase` of PromQL count the first value of a counter. The store keeps the start time that the sender gives with a cumulative counter or histogram, and the range has a value of 0 at that time. Before, a series with one point in the range gave no value: three failed runs with three statuses were 0 in an error budget, not 3. A restart whose first value is higher than the last value before it now counts in full. The types `OtlpNumberPoint` and `OtlpHistogramPoint` have the optional field `startTimeUnixNano`, and the histogram of `OtlpMetric` has `aggregationTemporality`. PATCH: a bug fix and optional fields, with no break before 1.0.0.
