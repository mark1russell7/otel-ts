---
"@mark1russell7/otel-ts": patch
---

The CPU profiles of `@mark1russell7/otel-ts/node/profile` can keep the span of each sample. With `startNodeProfiles({ spans: true })`, the collector records the active span during each capture, and each sample gets a link with the trace id and the span id. `captureCpuProfile()` has the same option, and `cpuProfileToOtlp()` takes its record. This is a new option with the default `false`, so before 1.0.0 it is a patch.
