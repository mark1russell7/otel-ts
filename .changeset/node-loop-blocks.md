---
"@mark1russell7/otel-ts": patch
---

`startRuntimeMetrics()` and `withRuntimeMetrics()` of `/node/env` also record the blocks of the event loop. When the optional peer `@mark1russell7/lag` is installed and its entry `/node` has `recordEventLoop()`, the function starts it on the meter `lag`. Then `lag.event_loop.blocks` and `lag.event_loop.block.duration` go to the meter provider of the service, with no code in the service. An older lag records no block, and the start does not fail. With neither optional peer, `startRuntimeMetrics()` gives `undefined`, as before.

SemVer: PATCH. Before 1.0.0, a new feature raises PATCH. No signature changes.
