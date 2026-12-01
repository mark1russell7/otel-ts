---
"@mark1russell7/otel-ts": patch
---

`startNodeContext()` stops the meter provider of its factory when the logger provider factory throws. Before this fix, that meter provider went on to export on its timer.
