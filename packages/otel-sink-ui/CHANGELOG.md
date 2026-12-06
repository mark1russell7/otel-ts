# @mark1russell7/otel-sink-ui

## 0.1.2

### Patch Changes

- e46a829: Add a LogQL mode to the logs view. The mode has one query box for the route `logql` of the sink, a run button and example queries. A log query shows in the log list. A metric query shows as lines on one chart, with the labels of each series. A refused query shows its problem in a live region, and the view marks its position in the query. The filter mode stays the default.
  
  New in the root entry: the route `logql` of `SinkRoute`, the decoders `readLogql`, `readLogqlLogs` and `readLogqlSeries`, and `logqlParams`, `positionOf`, `seriesName`, `seriesTable` and `LOGQL_EXAMPLES`. New in `./mount`: the option `logql`, the query that the logs view runs first. The sample answers the route `logql` for a small part of LogQL. Its refusals say that the demo has no sink.

## 0.1.1

### Patch Changes

- ad47227: The views have a traces view. It searches the traces of the time range by span name, by the least duration and by status. One trace shows as a waterfall of its spans, under their parents and on one time axis. A span opens its details: its times, its ids, its attributes and its log records.
  
  The model is in `traces.ts`: `traceParams`, `readTraces`, `readTrace`, `waterfall` and `durationText`. The sample data has traces (`sampleTraces`, `sampleSpans`). The new options `trace` and `span` of `mount` and `App` open one trace and the details of one span. Thus a link can show one trace.
  
  The screenshot gate also shows the trace search and one failed trace. Patch before 1.0: a new feature.

## 0.1.0

### Minor Changes

- 682b0c5: A new package: the views of traces, logs, metrics and profiles of an OpenTelemetry sink on @grafana/ui, mounted by any page. This first version has the page frame and the logs view.
