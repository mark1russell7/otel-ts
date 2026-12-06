---
"@mark1russell7/otel-sink-ui": patch
---

The views have a traces view. It searches the traces of the time range by span name, by the least duration and by status. One trace shows as a waterfall of its spans, under their parents and on one time axis. A span opens its details: its times, its ids, its attributes and its log records.

The model is in `traces.ts`: `traceParams`, `readTraces`, `readTrace`, `waterfall` and `durationText`. The sample data has traces (`sampleTraces`, `sampleSpans`). The new options `trace` and `span` of `mount` and `App` open one trace and the details of one span. Thus a link can show one trace.

The screenshot gate also shows the trace search and one failed trace. Patch before 1.0: a new feature.
