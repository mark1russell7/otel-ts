# @mark1russell7/otel-sink-ui

## 0.3.2

### Patch Changes

- 2baf115: The panels of a dashboard show the events of their range: deploys, restarts, CI runs, alerts and notes.
  
  The new option `events` of `mount` and `mountManager` (entry `/dashboards`) turns them on. Each time series, bar chart, state timeline, status history and heatmap then has the marks, the regions, the card and the filter of the kinds, as the charts of the views have. With `events.write`, a person adds, changes and deletes a note on a panel. The panels of one range share one read of the route `chart-events`, with a span of its own. The write of a note has a span too, and the page gets its `traceparent`. `events.onFailure` gets the record of each failed read and write. A snapshot keeps the events, and a page shows them with `events: {}`. The function of `procedureNoteWrite` sends the trace of the write. The marks of a chart also stay while the next events load, and they follow a plot that moves with new data. PATCH: an optional option before 1.0.0, and its default keeps the old behavior.

## 0.3.1

### Patch Changes

- Release the files that the current dependencies build. The shipped files differed from npm at the same version, and no code of the package changed (a dependency or tool update).

## 0.3.0

### Minor Changes

- ebcfcb0: The new entry `./alert-records` has the readers of the alert rules and of the coverage check, with no React: `readAlerts`, `readAlertChanges`, `alertCounts` and `readCoverageRecord`.
  
  - `readAlerts` counts the rules and the instances that it cannot read, in the field `unread`. `readCoverageRecord` counts the rows of the check. The tab, the panel and the view show this count.
  - A rule has the state `unknown` when the reader cannot read one of its instances and the others send no notice. It has the same state before its first evaluation. Before, the views showed "normal" for such a rule.
  - An answer with no list of rules or of floors is a problem, and not an empty list.
  - `procedureCall` accepts an area with dots, for example `shop.orders`.
  - A failed call with the status 403 gives the words of the host, for example who has the right. Before, it told to load the page again.
  - The code of a refusal is no longer its message when the body has the code first.
  - `tooOldOf` also reads the version from the error record of a failed call.
  
  The new entry `./transformations` has the frames, the calculations and the transformations of a panel, with no React. The new option `seriesName` gives the names of the series to a host whose stored options have other names.
  
  MINOR before 1.0.0: the state of a rule in a `PanelAnswer` has the new value `unknown`, and a rule has the new field `unread`.

### Patch Changes

- Updated dependencies [ebcfcb0]
  - @mark1russell7/otel-ts@0.21.12

## 0.2.12

### Patch Changes

- 711be4e: The optional peers of `@mark1russell7/otel-ts` accept one more minor version: the OTLP exporters and `@opentelemetry/instrumentation` 0.303, the web instrumentations 0.72, the long-task instrumentation 0.71 and the Node.js runtime instrumentation 0.40. The older versions stay in the ranges. The service graph of `@mark1russell7/otel-sink-ui` uses `ireko` 0.3. PATCH: the public API does not change.
- Updated dependencies [711be4e]
  - @mark1russell7/otel-ts@0.21.11

## 0.2.11

### Patch Changes

- Release the files that the current dependencies build. The shipped files differed from npm at the same version, and no code of the package changed (a dependency or tool update).

## 0.2.10

### Patch Changes

- 44ef9df: A drag on the chart of a dashboard panel sets the time range of each panel. The button "Reset zoom" shows the range of the page again, and the option `onZoom` gives each zoom to the page. The auto refresh and the button Refresh move a preset range to the new time, so new records show. A hidden tab starts no live poll and takes no step of a playlist. PATCH: a new optional option and faults repaired, before 1.0.0.
- Updated dependencies [44ef9df]
  - @mark1russell7/otel-ts@0.21.10

## 0.2.9

### Patch Changes

- 7dde4ed: The README of each package has one metric table with the kind, the unit and the attributes of each metric. A test compares the table of the sink with its readings. It found a wrong name: a hold of a prune ends with `fault`, not `rounds`. The count `otel_sink_ui.view.renders` has the unit `{render}`.
- Updated dependencies [7dde4ed]
  - @mark1russell7/otel-ts@0.21.9

## 0.2.8

### Patch Changes

- 104d97d: The live tail of the logs view sends no poll while its tab is hidden. When the tab shows again, it polls at once from the newest record. `startTail` has the new option `hidden` and the new function `shown`.
- Updated dependencies [104d97d]
  - @mark1russell7/otel-ts@0.21.8

## 0.2.7

### Patch Changes

- 0776170: The link of a trace and the link of a derived field give their value to `replaceAll` as a function. A `$` in a value can thus never change the link.
- Updated dependencies [0776170]
- Updated dependencies [0776170]
  - @mark1russell7/otel-ts@0.21.7

## 0.2.6

### Patch Changes

- bf0a077: The query function of a host with procedures (`procedureQuery`) knows the route `profiles` of the sink, and it gives the list of the profiles of a window. `SinkRoute` has the route too.
- Updated dependencies [bf0a077]
  - @mark1russell7/otel-ts@0.21.6

## 0.2.5

### Patch Changes

- 0e484fd: The root entry has the display options of a list of log records (`logEntries`, `DEFAULT_LOG_OPTIONS`), the model of the
  flame graphs (`PROFILE_KINDS`, `readFlame`, `flameLayout`, `readFlameSpans`) and the facts of a sink that is too old
  for a query (`tooOldOf`, `UPGRADE_STEPS`). A page that draws its own panels no longer keeps a copy of these rules.

## 0.2.4

### Patch Changes

- f7b8c59: The new entry `./log-id` gives the id of a log record from its time and its content. It also gives the time of an id, and it finds the record of an id.
- f7b8c59: The new entry `./procedure-query` gives the `query` and the `writeNote` of `mount` for a host that gives the sink as procedures. Each call has a span, a trace, a time limit and one error type.
- f7b8c59: `TRANSFORMATIONS_SCHEMA` is the JSON Schema of the transformations of a panel. `readTransformations` also reads the short ids of a saved panel: `join`, `last`, `first` and the comparisons such as `gt`. The id `toString` no longer reads as a function of the prototype.
- Updated dependencies [f7b8c59]
- Updated dependencies [f7b8c59]
  - @mark1russell7/otel-ts@0.21.3

## 0.2.3

### Patch Changes

- c615655: A span has the button "Flame graph". It opens the profiles view with the CPU samples of that span. The button "All samples" goes back to the samples of the time range. The new option `flameSpan` of `mount` and the key `flameSpan` of a link do the same, and `spanFlameLink` gives the link of a span.
- c615655: The templates of the links are filled by `fillTemplate` of `@mark1russell7/text`, and the rates of the service graph are written by `formatOnScale` of `@mark1russell7/quantity`. A rate under one call per second shows as a rate per minute: `3/min` in place of `0.05/s`. A rate of 1000 or more has a comma.
- c615655: The gate of `SINK_COVERAGE` takes `limits`. A limit reads the traces with child spans, the traces across services or the spans with a missing parent. It also reads the records that a sender lost and the lag of its exports. The check of the coverage reads each limit, and gives a WARN log record for each one that does not hold. The metric `otel_sink.limit.breaks` counts them, and the answer of `GET /api/coverage/floors` has `limits` and `limitBreaks`. The saved view "Coverage" shows each limit with its value and its state.
- Updated dependencies [c615655]
  - @mark1russell7/otel-ts@0.21.2

## 0.2.2

### Patch Changes

- 23c5310: The new entry `./query-check` has the checks of a PromQL, LogQL or TraceQL query with no import, so a page loads them with none of the views. The new function `traceFilter` reads a TraceQL query as the filter of a list of traces: the service, the span name, a least duration and the status error. It gives a problem with its position for each other condition. The root entry exports them too. This is a new feature with no change to the old exports, so before 1.0.0 it is a patch.

## 0.2.1

### Patch Changes

- 8e2e2dd: The common context keys have two new keys: `otel_ts.workspace.id` (the id of the workspace of the work) and `client.address` (the address of the caller). Both have the rule `high` and `internal`: they go on spans and log records, no metric gets them, and they leave the program only on an internal call. MINOR: `extendContextKeys` now refuses a key of a program with one of these two names, which is a breaking change before 1.0.0.
  
  The details of a record in the views show the two keys with the other context keys.
- 8e2e2dd: A dashboard has a live mode. The button Live of its title bar and the option `live` start it. The view polls the route `stats` of the sink each 2 s. A panel reads its data again only when the signal that it reads has new records, and its range then ends at that time. The panel keeps its draw while the next answer loads. The option `onLive` gets the mode, the option `clock` gives the clock, and a snapshot of the manager takes the range of the live panels. The root entry has `startLivePanels`, `panelSignals`, `liveRange`, `readLiveSizes`, `changedSignals` and `sampleStats`. PATCH: new options, before 1.0.0.
- Updated dependencies [8e2e2dd]
  - @mark1russell7/otel-ts@0.21.0

## 0.2.0

### Minor Changes

- d7df67e: The `text` panel of a dashboard checks its links with `safeUrl`, the one link check of the package. The second check, the export `safeHref`, is gone: use `safeUrl(address) !== undefined`. MINOR: a removed export is a breaking change, before 1.0.0.
  
  The links of the panel change in three ways. An absolute address is written as `URL.href`, for example `https://x.org/` for `https://x.org`. A `mailto` address and a relative address, for example `?tab=logs`, are links. An `http` or `https` address that does not parse is text.

## 0.1.15

### Patch Changes

- 84fecd6: The root entry loads in Node.js again. Version 0.1.13 failed there with `ERR_MODULE_NOT_FOUND`, because `exemplarText` imported `@grafana/data`, which is not a dependency. `exemplarText` has the new optional parameter `unitText`, and the default writes the value and its unit with no Grafana format. A test holds that each entry with no bundle imports only the dependencies of the manifest.

## 0.1.14

### Patch Changes

- bd606d1: The dashboards give their own telemetry, as the other views do. Each load of a panel is the span `draw dashboard panel` with its query under it. The load of the options of a variable and each call of the store have a span and a point of `db.client.operation.duration`. A failed read, a failed call of the store and a draw that throws give one error record in the trace that the page shows. The option `traceparent` gives the parent of each call: with an SDK, the call sends the context of its own span.
- bd606d1: A LogQL log query has pages. `GET /api/logql` takes `pages=true` and `cursor`, and its answer then has the count of all the matches (`total`) and the cursor of the next page (`next`). The LogQL mode of the logs view shows that count and loads the older records, as its filter mode does. With an older sink, it shows the newest records as before. These are new features with no change to the old answer, so before 1.0.0 they are patches.
- 58547d9: The profiles view shows the exact spans of a function when the samples of the sink have span ids, with the time of the function in each span. A sink with no span ids gives the list by time window as before. The new fields of `FlameSpans` are optional, so before 1.0.0 it is a patch.
- 58547d9: The link of the page keeps the kind of profile: `?profile=alloc` and `?profile=inuse` open the profiles view with it. `mount`, the internal data links and the component `sink.profiles` take the option `profile`. The `flamegraph` panel of a dashboard has the option `profile`, and it writes bytes in binary units. The export to Grafana and the import keep the kind as the profile type of the query. These are new options with a default that keeps the CPU, so before 1.0.0 they are a patch.
- bd606d1: The Profiles view has a switch of the kind of profile: CPU, Allocations or Heap in use. It shows the heap profiles of `startNodeProfiles`, with the bytes in binary units. `PROFILE_KINDS` of the model has the kinds as data.
- bd606d1: All 12 links between the signals are live. The six links of the profiles go by the service and the time: `linkTarget` takes a `ProfileView`, and it gives `/api/profiles` as a target. A link has the new optional field `exact` for a better key that it waits on. The map `CORRELATIONS` of the views now tells that the exemplars of a chart open their traces, which already works. These are new features with no change to a call, so before 1.0.0 they are patches.
- a47e0aa: A click on a function of the flame graph lists the spans that ran during the profiles of that function.
  
  - `GET /api/flame/spans?name=<function>&file=<path>` gives the spans of the same service that overlap a profile with the function, the longest overlap first. The function `flameSpans(db, window)` gives the same answer.
  - The precision is a window: a sample has no span id. `windowMs` gives the length of the longest profile, and the view shows it above the list.
  - A click on a span opens its trace with that span.
- 58547d9: The traces tab has the saved view "Coverage". It shows the newest check of the context keys and of the budgets of the series, with the broken floors first. It reads the route `coverage/floors` of the sink.
- 58547d9: The text of a duration and of an error share comes from `@mark1russell7/quantity`. A duration that rounds to the next unit shows in that unit: 999.96 ms gives `1 s`, not `1000 ms`. A duration from 100 ms shows whole milliseconds. PATCH: a fix before 1.0.0.
- 58547d9: A failed query gives one `error.type` to its span, its log record and its point of `db.client.operation.duration`: `SINK_TOO_OLD` for a sink that is too old, else the kind of the error (the entry `/error-kind` of `@mark1russell7/otel-ts`), else the name of its class. The read of a dashboard list panel is a span under the draw of its panel.
- a47e0aa: The views use @grafana/ui 13.4.0. Its new editors on CodeMirror stay out of the bundle, because no view uses one.
- 58547d9: The service graph takes the places of its boxes from the strategy `layers` of ireko, a new dependency. The boxes in a column now have an order with few crossings of the calls. The text of a call takes a free place on its line, so it is on no box when the call passes one. The new function `edgeLabels` gives these places.
- a47e0aa: The install has one version of i18next, 27. The views do not change.
- 58547d9: A dashboard has two more panel types of Grafana: the alert list (`alertlist`) and the dashboard list (`dashlist`).
  
  - The alert list reads the route `alerts` of the sink. Its options keep the firing, the active or all alerts, by the worst state, by name or by time.
  - The dashboard list shows the dashboards of the page. `mount` of the entry `./dashboards` takes them in the new option `dashboards`, and the manager gives its store. A click opens a dashboard.
  - The import and the export of Grafana JSON keep the options of the two types.
- a47e0aa: The query boxes of the logs view, the metrics view and the saved view "TraceQL" keep the last 50 queries of the reader in the browser. "Recent queries" lists them with the newest first, and a press on a query runs it again.
- a47e0aa: The views show the full record of each span, log record and metric point.
  
  - The metrics view lists the newest 20 points of each metric that the query reads. A point opens its value, its buckets, its scope, its attributes and its resource. The points come from the route `points` of the sink, so the query function of a page must answer that route. If it does not, the list shows the problem and the other parts of the view stay.
  - A log record in the details of a span opens its full record.
  - The context keys (`enduser.id`, `session.id`, `request.id`, `record.id`, `workspace`, `client.address`) show in a part of their own, before the other attributes.
  - `service.instance.id` is in the first keys of a resource, so the fold does not hide it.
  
  PATCH: new features and new exports with no break, before 1.0.0.
- 58547d9: The alerts tab shows the person who added a silence at run time.
- 58547d9: A span that another trace continues expands in place. The switch "Stitched" expands each such span, and "Split" shows only the open trace. A trace that the reader does not see shows as a closed call. The button "Caller" goes from a trace to the span that started it. The view reads the new route `trace/stitched` of the sink.
- 58547d9: Each tab shows a plain state when the sink is too old for it. The query function gives an error with the code `SINK_TOO_OLD`. The tab then shows its name, the version of the sink that it needs and the two commands of the upgrade. Each other problem keeps its alert. The spans of the refused query and draw have the `error.type` `SINK_TOO_OLD`.
- Updated dependencies [58547d9]
- Updated dependencies [3d9b1a5]
- Updated dependencies [bd606d1]
- Updated dependencies [bd606d1]
- Updated dependencies [58547d9]
- Updated dependencies [58547d9]
- Updated dependencies [a47e0aa]
- Updated dependencies [bd606d1]
- Updated dependencies [58547d9]
- Updated dependencies [a47e0aa]
- Updated dependencies [a47e0aa]
- Updated dependencies [58547d9]
  - @mark1russell7/otel-ts@0.20.0

## 0.1.13

### Patch Changes

- b852702: The sink has the new route `GET /api/service-graph`. It gives the services as nodes and the calls between two services as edges. A call is a span whose parent span has another service. Each edge has its calls, its rate, its errors, the p50 and p95 of its durations, and `sampled`. One statement reads the spans of the window one time. SQLite counts the calls and the errors of each edge, and the quantiles come from the newest 1000 calls of each edge. A new step of the schema adds the span id to the index `spans_trace`, so the read of the parent of a call is one step of the index. The first start of an old store makes this index again. The route refuses a window longer than 24 hours, and the answer has the flag `truncated` when the window has more edges than `limit`. The root entry of the sink has the new exports `serviceGraph`, `serviceGraphWindowProblems`, `serviceGraphQuery`, `MAX_SERVICE_GRAPH_MS`, `SERVICE_GRAPH_SAMPLE` and the types `ServiceGraph`, `ServiceGraphNode` and `ServiceGraphEdge`, and `QUERY_ROUTES` has the new route. The query gate of the sink times the service graph. The traces tab of the views has the new saved view "Service graph": it draws the services and the calls, and a table gives the rate, the errors and the p95 of each edge. For a range longer than 24 hours, it shows the last 24 hours and tells it. The root entry of the views has the new exports `readServiceGraph`, `graphLayout`, `serviceGraphParams`, `graphRangeClipped`, `sampleServiceGraph`, `edgePath`, `edgeMiddle`, `rateText`, `errorShareText`, `GRAPH_BOX`, `GRAPH_EDGE_LIMIT`, `GRAPH_MAX_RANGE_MS` and the types `ServiceGraphView`, `GraphNode`, `GraphEdge`, `GraphLayout` and `PlacedNode`. `SavedView` has the new value `service-graph`, and `SinkRoute` has the new route `service-graph`. PATCH: a new feature before 1.0.0.
- b852702: Retire a service from the record of the shape checks. A service that you stop on purpose is quiet, so the trace-shape gate failed until its readings left the record. `POST /api/trace-shape/retired` with `service` and `reason` adds a retire record with the time of the sink, and `GET /api/trace-shape/retired` lists the records. The ratchet skips each series of the service with no reading after that time, and a span that starts later brings the service back. The store gets the table `shape_retired`, the answer of the ratchet route gets the field `retired`, the sink gets the metric `otel_sink.shape.retired`, and the view Shape lists the retired services. PATCH: a new feature before 1.0.0.
- b852702: The page has the tab Alerts. It shows the alert rules of the sink (`GET /api/alerts`), the firing rules first, with the state of each instance, the silences, the contact points and the state history (the events `otel_sink.alert.state`). The type `TabId` gets `alerts`, and the type `SinkRoute` gets `alerts`. This is a new feature with no change to the old API, so before 1.0.0 it is a patch. The end of a silence shows in the time zone of the page, and the times of the tab come from `formatOnScale` of `@mark1russell7/quantity`. A rule with no data counts as firing, as in the engine of the sink.
- b852702: The tab Alerts is a catalog component too. The entry `./catalog` has the record `sink.alerts` (`SINK_ALERTS_RECORD`). The entry `./catalog/mount` and the bundle have `mountSinkAlerts`. The prop `range` of each record takes each preset of the page, from `5m` to `30d`, and the prop `saved` of the traces takes `service-graph`. The data as text lists the alert rules and the edges of the service graph. A catalog view shows one pane, also when its link has a split view. A link to another view gives its trace or its range as the event `pick`, and the view stays. PATCH before 1.0.0: new exports, and no change to an old one.
- b852702: The log volume and each series chart show the events of their range (annotations) from the new route `chart-events` of otel-sink: deploys, restarts, CI runs, releases, alerts and notes, as marks and regions. A click on a mark opens its card with the text, the tags, the link and the trace. A bar above each chart filters the kinds of that chart. With the new option `writeNote` of `mount`, a person adds a note with Ctrl+click on a chart or with "Add note", and changes or deletes it from its card. `fetchNoteWrite` gives that option for a sink on this computer. The note form shows and reads its times in the time zone of the page. The option `eventNames` selects the event names. The root entry has the new exports of `chart-events.ts` and `sampleChartEvents`. `SinkRoute` has the new route `chart-events`. PATCH: a new feature before 1.0.0.
- b852702: Dashboards get the variables of Grafana from the list `templating.list`: the kinds `query`, `custom`, `constant`, `interval`, `textbox` and `adhoc`, multi-value and All, chained variables that load in the order of their names, the formats of `${name:format}`, the built-in values of the time range and ad hoc filters in each selector. A panel or a row with `repeat` shows one copy for each value. The mount takes the search part of the link and gives it back with a `var-<name>` key for each value. The root entry adds the model of the variables and the repeat. PATCH: a new feature before 1.0.0.
- b852702: The entry `./dashboards` adds `mountManager`, the manager of many dashboards on a store adapter. It has a search, folders, tags and stars. It imports and exports the Grafana dashboard JSON model, with a report. It has the versions with a diff and a restore, library panels, snapshots with a link, a kiosk mode and playlists. Each call of the store has its own `traceparent`, and a failed call shows as a record with its trace. The dashboard view has the new option `kiosk`, and a panel has the new optional field `libraryPanel`. The root entry adds the model, for example `searchCards`, `fromGrafana`, `toGrafana`, `dashboardAlgebra`, `resolveLibrary`, `playlistOrder` and `makeSnapshot`. PATCH: a new feature before 1.0.0.
- b852702: The new entry `./dashboards` mounts a dashboard: panels on a grid of 24 columns, with rows that fold, an edit mode with a picker of the panel type, and an auto refresh. It draws 17 panel types of Grafana: time series, bar chart, stat, gauge, bar gauge, table, pie chart, state timeline, status history, heatmap, histogram, XY chart, node graph, logs, traces, flame graph and text. Each call of a panel gets its own `traceparent`, and a failed read shows as a record with its trace. The root entry adds the dashboard model, the catalog of the panel types with the JSON Schema of their options, the data of each panel type and `sampleDashboard`. PATCH: a new feature before 1.0.0.
- b852702: The views get links. The option `links` of `mount` gives data links on the values of the details, panel links of each view and page links in the header. Each link is a template with the value, the row, the time range and the variables of the option `variables`. An internal link opens another view with a query and the same time range, in the pane that has the link. The function `linkText` also fills a template of one value. The function `safeUrl` gives the `URL.href` of an `http` or `https` URL and refuses a URL that does not parse, as the sink does. PATCH: a new feature before 1.0.0.
- b852702: The views save their rows as CSV and as JSON, with no query: the log records, the chart series, the trace search, one trace, the TraceQL results, the flame graph and the shape checks. A CSV text that a spreadsheet can read as a formula gets a `'` first. PATCH: a new feature before 1.0.0.
- b852702: The metrics chart marks the exemplars of its query. Each mark is a diamond in the color of its series, at the time and the value of the exemplar. A click on a mark opens its trace and its span. The switch "Exemplars" shows or hides the marks, and the text next to it gives their count. A chart shows 500 marks at most. A sink with no route `exemplars` keeps its chart and tells it.
  
  `MetricsView` has the new optional property `onTrace`, and the page passes it. The route `exemplars` of the sample data gives exemplars that open sample traces.
  
  The root entry has the new exports of `exemplars.ts`: `readExemplars`, `exemplarParams`, `exemplarMarks`, `thinMarks`, `exemplarText`, `exemplarCountText` and `markPlace`. It also has the constants `EXEMPLAR_SERIES_LIMIT`, `MAX_MARKS` and `MARK_SIZE`, and their types. PATCH: a new feature before 1.0.0.
- b852702: The logs view reads each record of a time range. A page of the route `logs/page` now has 1,000 records (`LOG_PAGE_SIZE`), not 500. The records are in a virtual list: the page has only the lines near the scroll place, so a range of 50,000 records stays fast. Near the end of the list, the view loads the next page by its cursor, with no click. After a failed load, only the button "Load older records" tries again. With "Oldest first", only the button loads older records, because they go to the top. Each line has `aria-posinset` and `aria-setsize`, because the page has only some of the lines. The root entry has the new export `LOG_PAGE_SIZE`. PATCH: a new feature before 1.0.0.
- b852702: The legend of the series chart shows the smallest, the largest and the last value of each series. In the metrics view, the query of a picked metric shows the unit of the metric on the axis and on each value, with the unit formats of Grafana. The picker shows the unit of each metric. The unit comes from the route `names` of an otel-sink later than 0.4.17. `MetricName` has the new optional field `unit`. The root entry has the new exports `unitOfQuery`, `seriesStats` and `SeriesStats`. PATCH: a new feature before 1.0.0.
- b852702: The dashboards of the entry `./dashboards` get the panel editor of Grafana. In the edit mode, the button "Edit" of a panel opens the editor with a live preview: the query with its checks (PromQL, LogQL and TraceQL), the transformations (reduce, filter by value, organize, group by, join, calculate a field, sort by and limit), the panel type and its options, the field options (unit, decimals, min and max, display name, no value, color scheme), the thresholds, the value mappings, the overrides, the legend, the tooltip and the panel JSON. A panel keeps them in the fields of the JSON model of a Grafana panel: `fieldConfig`, `transformations`, `options.legend` and `options.tooltip`. The units write their text with `@mark1russell7/quantity`, a new dependency. A `traces` panel can run a TraceQL query. The root entry adds the model of the editor with no React. PATCH: a new feature before 1.0.0.
- b852702: One click between the signals. A trace and a span open their logs (`{service="..."} | trace_id="..."` at the time of the span). A span and a log record open the metrics and the profiles of their service at their time. A series opens the traces and the logs of its service near its largest value. Derived fields (the option `derivedFields` of `mount`) turn a match in a log body into a link to a trace or to an outside address. The default field finds a trace id in a body, so a record with no OTLP trace id still opens its trace. The root entry has the map of the links (`CORRELATIONS`) and the function of each link.
- b852702: The views have a split view: two panes side by side, each with its own tab, service, queries and open trace, and one time range for both: a preset or an absolute range. Each pane keeps its own display options of the logs view. The button Split shows on a page of 800 px or more. A narrower page shows only the left pane. The shareable link has the new key `split` for the right pane, `mount` has the new option `split`, and the root entry has the new type `PaneLink`. PATCH: a new feature before 1.0.0.
- b852702: The views give their own telemetry through the global OpenTelemetry API: a CLIENT span and a `db.client.operation.duration` point for each query, a span for each panel draw, each link open, each tab change and each reload, and an error record with its trace for each failed read. The package now depends on `@mark1russell7/otel-ts` and `@opentelemetry/api`. PATCH: a new feature before 1.0.0, with no change to the exports.
- b852702: The time bar has quick ranges (5m, 30m, 3h, 12h, 2d and 30d, and the calendar ranges today so far, yesterday, the day before yesterday, this week so far and the previous week), a time zone picker (the browser, UTC or an IANA zone) and an auto refresh picker from 5 s to 1 d. A calendar range stays relative to now, so the auto refresh moves it. A tick that comes while a load runs is skipped, and a hidden tab reads again when it shows. The zone also sets the typed times, the record times and the chart axes. The link has the keys `refresh` and `zone`, and `mount` and `App` take the options `refresh` and `zone`. The root entry exports `REFRESH_INTERVALS`, `startRefresh`, `calendarRange` and the time zone functions. `parseInstant`, `instantText`, `absoluteRange` and `rangeText` take an optional zone. PATCH: new features and a new optional parameter with the old default (the zone of the browser), before 1.0.0.
- b852702: The trace search shows its traces in a virtual list, as the logs view does: the page has only the lines near the scroll place, so many pages of traces stay fast. Near the end of the list, the view loads the next page by its cursor, with no click. After a failed load, only the button "Load older traces" tries again. Each line has `aria-posinset` and `aria-setsize`. New tests give the page boundary a group of records or traces with the same time, and they check that no record or trace has a gap or a repeat. PATCH: a new feature before 1.0.0.
- Updated dependencies [b852702]
- Updated dependencies [b852702]
- Updated dependencies [b852702]
- Updated dependencies [b852702]
- Updated dependencies [b852702]
- Updated dependencies [48ebf11]
- Updated dependencies [b852702]
- Updated dependencies [b852702]
  - @mark1russell7/otel-ts@0.19.0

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
