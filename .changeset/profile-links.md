---
"@mark1russell7/otel-sink": patch
"@mark1russell7/otel-sink-ui": patch
---

All 12 links between the signals are live. The six links of the profiles go by the service and the time: `linkTarget` takes a `ProfileView`, and it gives `/api/profiles` as a target. A link has the new optional field `exact` for a better key that it waits on. The map `CORRELATIONS` of the views now tells that the exemplars of a chart open their traces, which already works. These are new features with no change to a call, so before 1.0.0 they are patches.
