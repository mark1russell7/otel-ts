---
"@mark1russell7/otel-sink": patch
---

PromQL runs operations between two vectors: arithmetic and comparisons with `on`, `ignoring`, `group_left` and `group_right`, the operators `and`, `or` and `unless`, and the function `vector`. Thus an alert rule can read the rest of an error budget, for example `1 - sum(increase(errors[3d])) / (sum(increase(requests[3d])) * 0.05)`. Before, the sink refused each operation between two vectors, so such a rule had the state `error`. An `offset` in an operation is for the selector before it.
