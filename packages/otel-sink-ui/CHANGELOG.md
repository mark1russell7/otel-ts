# @mark1russell7/otel-sink-ui

## 0.1.12

### Patch Changes

- b03553c: The four views (logs, traces, metrics and profiles) are catalog components. The new entry `./catalog` has one component record for each view, as plain data for the entry `/catalog` of `@mark1russell7/splay`: `sink.logs`, `sink.traces`, `sink.metrics` and `sink.profiles`. Each record has a JSON Schema of its props (the service, the time range, the saved query, the trace and the span), the event `pick`, fit words and tests with fit and misfit fixtures. The entry has no import of React or of the Grafana packages. The new entry `./catalog/mount` has the mount of each view: `mountSinkLogs`, `mountSinkTraces`, `mountSinkMetrics` and `mountSinkProfiles`. A mount has no tab bar, takes the query function of the host, and gives one span and two metric points for each render. A wrong prop, a row that the view cannot read and a failed query give a log record, and the view goes on. The event `pick` gives the trace, the span or the time range that a person chose, so one block can drive another. Each view also has its data as text for a person who does not see it. The bundle exports the four mount functions. `TabId` now comes from the new list `TAB_IDS`. PATCH before 1.0.0: new exports, and no change to an old one.
- c85f4a7: `eventTraceLinks(event)` gives the links of an event of an event log to its traces: the trace of its producer, from the `traceparent` of the event, and a TraceQL search of the spans of its consumers by `cloudevents.event_id`. `eventTraceql(id)` gives that query, and `EVENT_ID_ATTRIBUTE` names the attribute.
- c32eada: The query inspector reads its time from the wall clock and the monotonic clock of `@mark1russell7/algebra/clock`. Its local clock type is gone. PATCH: an internal change, with no change to the exports.

## 0.1.11

### Patch Changes

- 1ec4b02: The LogQL mode of the logs view has a label browser. It shows the label `service` and the attribute keys of the log records with their counts, from the route `GET /api/names?of=labels` of the sink. Pick a key, then values: the browser writes the stream selector, and "Use the selector" puts it into the query. The sample answers the route `names` with `of=labels`, and its LogQL takes a stream selector of more labels. The root entry has the new exports `labelParams`, `readLabelRows`, `labelNameOf`, `labelSelector`, `withSelector`, `LABEL_LIMIT`, `SERVICE_LABEL` and the types `LabelRow` and `LabelPick`. `@mark1russell7/text` is now a dependency. PATCH: a new feature before 1.0.0.
- 03e467d: The filter mode of the logs view has a live tail. The button Live polls the route `logs` of the sink each 2 s from the newest record, and new records show at the top. Pause holds the list still, and Resume polls again at once. The list keeps the newest 1000 records. A failed poll keeps the records and shows a warning. The root entry has the new exports `startTail`, `mergeTail`, `tailParams`, `tailKey`, `TAIL_POLL_MS`, `TAIL_CAP` and the types `Tail`, `TailState`, `TailFilter`, `TailMerge`, `TailOptions` and `TailTimers`. PATCH: a new feature before 1.0.0.
- ef72a66: The details of a log record have the buttons "filter for" and "filter out" at each value that a label of LogQL reads: the service, each attribute with a label name, and `service.name` of the resource. A button adds the label filter `label="value"` or `label!="value"` to the LogQL query and runs it. The filter mode then changes to the LogQL mode. The LogQL of the sample takes label filters. PATCH: a new feature before 1.0.0.
- ef72a66: The logs view has display options above its list: newest or oldest first, wrap lines, show time, and dedup. Dedup shows the records with an equal body as one line with their count. The options stay when the tab changes. PATCH: a new feature before 1.0.0.
- 23d80b1: The logs view and the trace search show the count of all the matches, for example "500 of 2,000 records", and a button "Load older records" (or "Load older traces") under the list. The button reads the next page from the new routes `logs/page` and `traces/page` of otel-sink, by the cursor of the page before. A query function that does not answer the page routes gets the old routes `logs` and `traces`, as before. The sample answers the page routes. The root entry has the new exports `Page`, `PageRead`, `readPage`, `readLogPage`, `readTracePage`, `queryPage`, `queryLogPage`, `queryTracePage`, `withCursor` and `countText`. `SinkRoute` has the new routes `logs/page` and `traces/page`. PATCH: a new feature before 1.0.0.
- 3048c0f: The views have a query inspector. The button "Inspector" opens a panel with the last 20 queries: the route, the params, the time of the answer, the time that it took, the count of rows and the raw JSON. A failed query shows its problem and the body of the refusal. The root entry has no new export. PATCH: a new feature before 1.0.0.
- ef72a66: The time range of the views has more controls next to the presets. "Earlier range" and "Later range" move the range by half its width, and a move forward stops at now. "Zoom out" gives two times the range with the same center. "From / to" opens a form of an absolute range: type the local time `YYYY-MM-DD HH:mm:ss` or an ISO time with a zone. A drag over the log volume or a series chart sets the range to the dragged times, and a double click on a chart zooms out. The link and the options of `mount` have the new fields `from` and `to` for an absolute range. The root entry has the new exports `zoomOut`, `shiftRange`, `dragRange`, `notAfter`, `absoluteRange`, `parseInstant`, `instantText`, `rangeText`, `MIN_RANGE_MS` and the type `RangeProblem`. PATCH: a new feature before 1.0.0.
- ef72a66: A click on a bar of the log volume sets the time range of the page to the bucket of that bar. The bucket is an absolute range: the page shows its two times, a preset leaves it, and the link holds it in `from` and `to`. A bar of less than 1 s gives no range. The button Live is off in each absolute range. The root entry has the new export `barRange`. PATCH: a new feature before 1.0.0.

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
