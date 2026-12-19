# @mark1russell7/otel-sink-ui

## 0.1.10

### Patch Changes

- 9afbfd3: The traces view has a person menu. It shows when the traces carry persons (`endusers` of otel-sink), and a pick sends `enduser` to the route `traces`, so a reader finds the errors of one person. Each trace line shows its persons. `TraceRow` has `endusers`, `TraceFilter` has `enduser`, and `personChoices`, `personText` and `spanPerson` are new. PATCH: a new feature before 1.0.0.

## 0.1.9

### Patch Changes

- 1a37d35: The views have a shareable link: the tab, the service, the time range, the saved view, the query texts and the open trace are in the URL. `mount` has the new options `link`, `onLink`, `service` and `range`. With `link: true`, the views open the view of the URL and write each change into the URL. The logs view keeps its last LogQL query when the tab changes. The demo keeps its URL current. The root entry has the new exports `readLink`, `linkSearch`, `withLink`, `LINK_KEYS` and `ViewLink`. PATCH: a new feature before 1.0.0.

## 0.1.8

### Patch Changes

- b992f56: The shape gate fails a service that stops its traces. Before, a service with no spans in the newest runs kept the state of its older readings, so the gate did not fail. Each verdict of `traceShapeRatchet` has the new fields `silentRuns`, `longestGap` and `quiet`. A measure is quiet when its ratchet has a level and its silence is longer than each gap of the record. Thus a silence that the record already shows, for example a weekend with no load, does not fail the gate. `traceShapeLosses`, the route `GET /api/trace-shape/ratchet` and the metric `otel_sink.shape.losses` count each quiet measure as a loss. The view "Shape" of the UI shows a quiet measure with a red badge and counts it as a loss. PATCH: a fix and new fields of an output type before 1.0.0.
- 78b38fc: The traces view has the saved view "TraceQL": a query box for the route `GET /api/traceql` of the sink, with example queries. Each trace of the answer shows its root, the count of its matched spans, the first of these spans and the fields of `select`. A press on a matched span opens its trace at that span. A refused query shows its problem and the mark of its position. `mount` has the new option `traceql`, and its option `saved` takes `"traceql"`. The root entry has the new exports `traceqlParams`, `readTraceql`, `traceqlCountText`, `spanSetText`, `selectedEntries`, `TRACEQL_SPANS` and `TRACEQL_EXAMPLES`. PATCH: a new feature before 1.0.0.

## 0.1.7

### Patch Changes

- d3d255c: The traces view has the saved view "Shape". It shows the record of the daily checks of the shape of the traces, from the route `trace-shape/ratchet` of the sink. Each service shows each measure with its newest value, its level, its limit and its state. The view shows the age of the newest check. The option `saved` of `mount` and `?saved=shape` of the demo open it.

## 0.1.6

### Patch Changes

- 199cf39: The README describes the profiles view. The screenshot gate of CI opens the profiles view and fails when the flame graph does not render.

## 0.1.5

### Patch Changes

- e75f85d: The Profiles tab shows a flame graph of the CPU profiles of the time range and the service. A click on a function fills the width with it. The route type `SinkRoute` adds `flame`. A feature before 1.0.0 is a PATCH.

## 0.1.4

### Patch Changes

- 463e790: Add the metrics view. The Metrics tab has a picker of the metric names of the sink, from its route `names`. It has one query box for the route `promql`, with example queries. A picked metric fills the box with the query of its largest value by service, and runs it. The series show as lines on one chart, with the labels of each series. A refused query shows its problem, and the view marks its position in the query. The time range and the service of the frame apply to the query. New in `./mount`: the option `promql`, the query that the metrics view runs first. With `promql` and no `tab`, the page opens the Metrics tab. New in the root entry: the route `promql` of `SinkRoute`, and the functions `metricNameParams`, `readMetricNames`, `metricDetail`, `metricSelector`, `metricQuery`, `histogramQueries` and `metricOfQuery`. It also has `promqlParams`, `readPromql`, `promqlSeriesName`, `readSeries`, `valueText`, `PROMQL_EXAMPLES`, `METRIC_NAME_LIMIT` and `SERIES_LIMIT`. The new types are `MetricName`, `PromqlFilter`, `QueryFilter`, `SeriesResult` and `QueryExample`. `LogqlFilter`, `LogqlSeriesResult` and `LogqlExample` stay interfaces. Each one extends one of the last three, with the same fields. The list of the series of a LogQL metric query shows a value such as `1.5` with no zeros at its end. The sample answers the routes `names` and `promql` for four metrics of the Node.js runtime and a small part of PromQL. Its refusals say that the demo has no sink. Patch before 1.0: a new feature.

## 0.1.3

### Patch Changes

- 3fca773: The views show the full record of otel-sink 0.4.10. The details of a span show its status message, its scope, its resource, its events and its links. The resource shows `service.version`, `host.name`, `process.pid` and `deployment.environment.name` first, and folds after 8 keys. A mark on the bar of a span shows each event, with its name and time on a pointer or on the focus.
  
  A link opens the trace and the span that it names. A link to a trace that the sink does not have is plain text. The trace view lists the spans of other traces that link to it. The body of a log record opens its details: its trace id and span id (each opens the trace), its scope, its attributes and its resource. A record from a sink before 0.4.10 has none of these parts, and the views do not show them.
  
  New types in the root entry: `Resource`, `Scope`, `SpanEvent`, `SpanLink`, `LinkedBy`, `LinkTarget` and `OpenTrace`. New functions: `readResource`, `readScope`, `resourceEntries`, `attributeEntries`, `attributeText`, `scopeText`, `eventPlace`, `linkedTraces`, `linkTarget` and `shortId`.
  
  `LogRow` gets `resource` and `scope`. `SpanRow` gets `statusMessage`, `resource`, `scope`, `events` and `links`. `TraceDetail` gets `linkedBy`. The decoders fill each new field, also for an answer of an older sink. The sample data has resources, scopes, events and links.
  
  Patch, not minor: before 1.0.0, a new feature raises the patch. The new fields are in the types of the decoded answers. Code that makes a `LogRow` or a `SpanRow` with no decoder must add them.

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
