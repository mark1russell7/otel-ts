---
"@mark1russell7/otel-ts": patch
---

The entry `/node/profile` captures heap profiles. The new option `heap` of `startNodeProfiles()` samples the allocations of each window with the HeapProfiler of `node:inspector` and sends them as OTLP profiles of the type `alloc_space` in `bytes` (or `inuse_space` with `heap: { kind: "inuse" }`). The option `cpu: false` turns off the CPU profiles. `captureHeapProfile()` gives one capture, and `heapProfileToOtlp()` converts a sampling heap profile of V8. The default does not change: with no option `heap`, the collector captures CPU profiles only. PATCH before 1.0.0: a new feature that keeps the old behavior.
