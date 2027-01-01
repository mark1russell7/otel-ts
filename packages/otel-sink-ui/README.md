# @mark1russell7/otel-sink-ui

The views of traces, logs, metrics and profiles of an [otel-sink](../otel-sink), on
[@grafana/ui](https://www.npmjs.com/package/@grafana/ui). Any page can mount them. The views get all their data
through one query function that the page gives. Thus they make no request of their own, and they need no Grafana
server.

The views have the page frame, the logs view, the traces view, the metrics view and the profiles view:

- the frame: the time range, the service, the light or dark theme, and the tabs Logs, Traces, Metrics, Profiles and Alerts.
- the alerts tab: the alert rules of the sink, the firing rules first, with the state of each instance, the silences, the contact points and the state history of the time range.
- the time range: the presets 15m, 1h, 6h, 24h and 7d as buttons, and a list of quick ranges with the presets 5m, 30m,
  3h, 12h, 2d and 30d and the calendar ranges (today so far, yesterday, the day before yesterday, this week so far and
  the previous week). A calendar range follows the days of the time zone of the page, and it stays relative to now: the refresh moves it. A move back or forward by half the
  range, a zoom out to two times the range, and a form of an absolute range from one time to another. A drag over the
  log volume or a series chart sets the range to the dragged times. A double click on a chart zooms out.
- the time zone: the zone of the browser, UTC or any zone of the IANA database. The times of the absolute range form,
  the text of the range, the time of each record and the time axis of each chart use the zone. A time that the reader
  types with `Z` or an offset keeps its own offset.
- the auto refresh: a picker with off and the intervals 5s, 10s, 30s, 1m, 5m, 15m, 30m, 1h, 2h and 1d. At each interval,
  each view reads its data again, as the button Reload does. A preset range then moves to the new time, so a panel
  shows the new records. An absolute range keeps its times. A hidden tab skips the refresh, and reads again at once when it shows again. A tick that comes while a load runs is skipped, so slow loads do not pile up. The logs view also has the
  live tail. The timer runs on a clock of `@mark1russell7/algebra/clock`, and a test gives it a fake clock.
- the downloads: the buttons CSV and JSON save the rows of a view as a file, with no query. They are on the log
  records, the chart series, the trace search, one trace, the TraceQL results, the flame graph and the shape checks. The
  files of a list of pages have the rows that the view loaded. The CSV file is RFC 4180 with a byte order mark, and
  its times are in UTC. A text that starts with `=`, `+`, `-`, `@`, a tab or a line break gets a `'` first, so a
  spreadsheet does not run it as a formula. The JSON file has each value as the view has it.
- the logs view: a filter by least severity, the log volume by severity as stacked bars, and the records with the newest
  first. A click on a bar sets the time range of the page to the bucket of that bar, and a preset leaves that range.
  A bar of less than 1 s gives no range.
  Each record with a trace has a link to its trace. The body of a record opens its details: its trace id and
  span id (each opens the trace), its scope, its context keys, its attributes and its resource. Each value that a LogQL label reads has
  the buttons "filter for" and "filter out". A button adds a label filter to the LogQL query, and runs it.
- the pages of the logs view and of the trace search: the count of all the matches ("1,000 of 50,000 records"), and the
  button "Load older records" (or "Load older traces") under the list. It reads the next page from the routes
  `logs/page` and `traces/page` of the sink, by the cursor of the page before. A page of the logs view has 1,000
  records (`LOG_PAGE_SIZE`). A query function with no page routes gets the old routes `logs` and `traces`: the newest
  1,000 records or 100 traces, with no count. The LogQL mode has the same count and button for a log query, with 500
  records on a page. A sink with no pages of LogQL gives the newest 500 records.
- the virtual list of the logs view and of the trace search: the page has only the lines near the scroll place, so a
  range of 50,000 records stays fast. The list is a scroll box. Near its end, it loads the next page with no click.
  After a failed load, only the button tries again. With "Oldest first", only the button loads older records.
- the display options of the logs view, above the list: "Newest first" or "Oldest first", "Wrap lines", "Show time"
  and "Dedup". With no line wrap, each body stays on one row, and a long body scrolls. Dedup shows the records with an
  equal body as one line with their count, also when they are not neighbors. The line shows the first of them in the
  order of the list. The log volume still counts each record. "Oldest first" changes the order of the loaded records:
  it does not load older records.
  With "Oldest first", the new records of the live tail show at the bottom.
- the live tail of the logs view: the button Live polls the logs route each 2 s from the newest record. New records
  show at the top. Pause holds the list still, and Resume polls again at once. The list keeps the newest 1000 records.
  A hidden tab sends no poll. When it shows again, it polls at once from the newest record of the list.
  In an absolute range, the button Live is off.
- the LogQL mode of the logs view: one query box for the route `logql` of the sink, and example queries. A log query shows in the log list. A metric query shows as lines on one
  chart, with the labels of each series. The view shows the problem of a refused query, and marks its position in the
  query.
- the label browser of the LogQL mode. It shows the label `service` and the attribute keys of the log records, each
  with its count, from the route `names` with `of=labels`. Pick a key, then one or more values. The browser writes the
  stream selector, and "Use the selector" puts it into the query.
- the traces view: a search by span name (one name, or a prefix with a last `*`), by least duration and by status, with
  a bar of the duration of each trace. One trace shows as a waterfall of its spans under their parents, on one time
  axis. Each event of a span has a mark on its bar. A pointer or the focus on a mark shows the name and
  the time of the event. A span opens its details: its times, its ids, its status message and its scope. The details also show its
  context keys, its attributes, its resource, its events, its links and its log records. A log record of a span opens
  its own details.
- the stitched trace. Some work continues in another trace: a call with a junction of `@mark1russell7/otel-ts/spans`, a
  batch or a job of a queue. The span of the caller then has a button that shows that trace in place, on the same time axis.
  The switch "Stitched" shows each such trace, and "Split" shows only the open trace. A trace that the reader does not
  see shows as a closed call. The button "Caller" goes from a trace to the span that started it. The view reads the
  route `trace/stitched` at the first expand. The route needs an otel-sink later than 0.5.0.
- the person menu of the traces view: it shows when the traces carry persons (`endusers` of the sink). A pick keeps the
  traces of one person, for example the errors of one reader. A reader whose answers carry no persons sees no menu.
- the saved view "TraceQL" of the traces view: one query box for the route `traceql` of the sink, with example queries.
  Each trace of the answer shows its root, the count of its matched spans and the first 3 of them. Each matched span
  shows the values of the fields of `select`. A press on a matched span opens its trace at that span, and the button
  "Traces" goes back to the same results. The view shows the problem of a refused query, and marks its position in the
  query. The route needs an otel-sink later than 0.4.16.
- the recent queries of each query box: the last 50 LogQL, PromQL and TraceQL queries together, with the newest first. A
  press on a query runs it again and moves it to the first place. They stay in the local storage of the browser, under the key
  `otel-sink-ui.query-history`. When the browser refuses its storage, they stay until the page closes. The first query
  of a link (`logql`, `promql`, `traceql`) is not in the list.
- the saved view "Shape" of the traces view: the record of the daily checks of the shape of the traces. It comes from
  the route `trace-shape/ratchet` of a sink with the daily check. Each service shows each measure with its newest value, its level,
  its limit and its state: gain, hold, loss or too few runs. A measure of a service that stopped its traces shows as quiet,
  with its count of runs with no reading. A quiet measure is a loss. The services with a loss come first. The view shows the age
  of the newest check, and marks it stale after 25 hours and 5 minutes.
- the saved view "Coverage" of the traces view: the newest check of the context of the telemetry. It comes from the route
  `coverage/floors` of the sink. Each floor shows the share of the records of a service that carry a key, with its limit
  and its state. An example is `trace_id` on the logs. A metric with more series than its budget shows with both counts.
  A limit shows the traces, the lost records or the export lag of a service, with its value and its state.
  The problems come first. The view shows the age of the check, and marks it stale after 2 hours and 5 minutes.
- the saved view "Service graph" of the traces view: the service graph of the time range from the route `service-graph` of the
  sink. Each service is a box with its count of spans and errors. Each call from one service to another is an arrow.
  The width of an arrow follows its count of calls, and an arrow with errors is red. A table gives the rate, the error
  share, the p50 and the p95 of each edge. The service picker keeps the edges of one service.
- the metrics view: a picker of the metric names of the sink, and one query box for its route `promql`, with example
  queries. The names come from the route `names`. A picked metric fills the box with the query of its largest value
  by service, and runs it. The series show as lines on one chart. The legend shows the labels of each series, and its
  smallest, largest and last values. The query of a picked metric shows the unit of the metric on the axis and on each
  value, for example `1.50 MiB` for the unit `By`. The unit needs an otel-sink later than 0.4.17. The time range and the
  service of the frame apply to the query. The view shows the problem of a refused query, and marks its position in
  the query. Under the series are the newest 20 points of each metric that the query reads, for at most 3 metrics. They
  come from the route `points`. A point opens its details: its value, its buckets when it is a histogram, its scope, its
  attributes and its resource.
- the profiles view: the flame graph of the profiles of the time range and the service, from the route `flame`. A switch
  selects the kind: CPU, Allocations (`alloc_space`) or Heap in use (`inuse_space`), with bytes as `1.50 MiB`. The link
  of the page keeps the kind. The
  root is at the top, and the width of each function is in proportion to its total. A click, Enter or Space on a
  function fills the width with it, and "Show all" goes back. The tooltip shows its file and its total and self values.
  Below the graph, the view lists the spans of that function, from the route `flame/spans`. When the samples have span
  ids, the list has the exact spans, with the time of the function in each one. Else it has the spans that ran during
  the profiles, and it shows its precision, for example a window of 10 s. A click on a span opens its trace. A sink without the route gives a warning in place of the list.
  The button "Flame graph" of a span opens this view with the samples of that span only, and "All samples" goes back to
  the samples of the time range. The link of the page keeps the span.
- the events of the charts (annotations): the log volume and each series chart show the events of their range from the
  route `chart-events` of the sink (otel-sink later than 0.4.20): deploys, restarts, CI runs, releases, alerts and the
  notes of persons. Each event is a mark at its time, or a region from its time to its end. A click on a mark opens its
  card: the kind, the time, the text, the service, the tags, the link and the button "Open trace". A bar above each
  chart shows the kinds with their counts, and a click on a kind hides or shows its events on that chart only. A sink
  without the route gives a chart with no events.
- the notes on the charts: with the option `writeNote` of `mount`, Ctrl+click (or Cmd+click) on a chart, or the button
  "Add note", opens a form at that time: the start, an optional end for a region, the text and the tags. The card of a
  note has "Edit" and "Delete". The writes use the annotations API of Grafana of the sink (`POST`, `PUT` and `DELETE`
  of `/api/annotations`).
- the query inspector: the button "Inspector" of the frame opens a panel with the last 20 queries of the views. For one
  query it shows the route, the params that the views gave to the query function, the time of the answer, the time that
  it took, the count of rows and the raw JSON. A failed query shows its problem and the body of the refusal. The panel
  follows the newest query of a view until you pick one. It shows the first 100,000 characters of a long answer, and
  "Copy JSON" copies all of it.

A metric name has dots in OpenTelemetry, and a PromQL name has none. The picker writes `_` for each dot, because the
sink reads each `_` of a name as `_` or a dot. Thus `nodejs.eventloop.delay.max` gives the query
`max by (service) (nodejs_eventloop_delay_max)`. A name with other characters gets the quoted form, for example
`{"queue-depth"}`. A histogram has no series under its plain name. For a picked metric with no series, the view offers
the queries of its `_count` and `_bucket` series.

The details show the full record of otel-sink 0.4.10 and later:

- the context keys: `enduser.id`, `session.id`, `request.id`, `record.id`, `otel_ts.workspace.id` and `client.address`, in a part
  of their own before the other attributes. A key that the record does not have does not show.
- the resource: `service.version`, `service.instance.id`, `host.name`, `process.pid` and `deployment.environment.name`
  first, then the other keys by name. The details show 8 keys, and a button shows the others.
- the links: each link of a span opens the trace and the span that it names. The view asks the sink for each linked
  trace first. A link to a trace that the sink does not have is plain text, with no button.
- linked by: the trace view lists the spans of other traces that link to it, and each one opens its trace.

A record from a sink before 0.4.10 has no resource, no scope, no events and no links. The views do not show these
parts for such a record.

A sink can be older than a route. The query function then gives an error with the code `SINK_TOO_OLD`, as the
procedures of the sink do. The tab shows a plain state in place of the problem: its name, the version of the sink
that it needs, and the two commands of the upgrade. The version comes from the field `needs` of the error, from its
attribute `sink.version.needed`, or from its message.

## Links between the signals

One click goes from a record of one signal to the records of another signal. The page then shows the tab, the
service and the absolute time range of the link.

| From | To | Control | Key |
| --- | --- | --- | --- |
| a log record | its trace | "Trace" on the line, and the trace id and span id in the details | trace id |
| a log record | its trace | "Trace" on a line with no trace id, and "Links" in the details | a derived field |
| a trace | its logs | "Logs" next to the summary of the trace | trace id, each service |
| a span | its logs | "Logs" in the details of the span | trace id, service and time |
| a span | metrics, profiles | "Metrics" and "Profiles" in the details of the span | service and time |
| a span | the flame graph of its samples | "Flame graph" in the details of the span | the span id on each sample |
| a log record | metrics, profiles | "Metrics" and "Profiles" in the details of the record | service and time |
| a metric point | its trace | a mark on the chart | the exemplar: its trace id and span id |
| a series | traces, logs | "Traces" and "Logs" on the line of the series | service, near the largest value |
| profiles | the other signals | the tabs | service and time range |
| a function of a flame graph | traces | a span in the list below the graph | service and the time of the profiles |

A link by time adds 60 s before and after the record (`CORRELATION_WINDOW_MS`). A series adds its step when the step
is longer. The service of a series is its label `service`, `service_name`, `service.name` or `job`, else the service
of the page. The logs of a span use the LogQL query `{service="<service>"} | trace_id="<trace id>"`. This query needs an
otel-sink that reads the label `trace_id` as the trace id of a record.

The marks need the route `/api/exemplars` of the sink and a sender that records exemplars. The two exact links between
traces and profiles need a span id on each CPU sample: the option `spans: true` of `startNodeProfiles`. Without these ids,
the flame graph of a span is empty and tells the reason. The list of the spans of a function gives the spans by time.

The root entry has the map of the links (`CORRELATIONS`) and the functions that give each link as a `ViewLink`.

### Derived fields

A derived field turns a match of a regular expression in a log body into a link, as in the Loki data source of
Grafana. The first group of the expression gives the value. The option `derivedFields` of `mount` sets the fields:

```ts
mount(element, {
  query,
  derivedFields: [
    { name: "Trace", pattern: "traceID=(\\w{32})", trace: true },
    { name: "Order", pattern: "order=(\\d+)", url: "https://shop.example/orders/${__value.raw}" },
  ],
});
```

A field with `trace: true` opens the trace of a value of 32 hexadecimal digits. A field with `url` opens the address in
a new tab. The value goes into the address with the escapes of a URL part. Only an `http:` or `https:` address gives a
link. The default field finds a trace id after `trace_id=`, `traceId:`, `trace.id` or `trace-id` in a body. An empty
list turns the derived fields off.

## Use in a page with no bundler

The entry `./bundle` is one ES module with React, @grafana/ui and the views (`dist/bundle/otel-sink-ui.js`).

```html
<div id="views"></div>
<script type="module">
  import { mount } from "./otel-sink-ui.js";

  // The query function: here a fetch of the query routes of a sink on this computer.
  const query = async (route, params) => {
    const search = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
    const answer = await fetch(`http://127.0.0.1:4318/api/${route}?${search}`);
    if (!answer.ok) throw await answer.json();
    return answer.json();
  };

  const unmount = mount(document.getElementById("views"), { query, mode: "dark" });
</script>
```

The query function gets a route of the sink (`logs`, `services`, `trace` and the others) and the query string of the
route as an object. It resolves to the JSON body of the answer. A 400 answer of the sink has the field `problems`: give
it as the error, and the view shows the problems. A 400 answer of the routes `logql`, `promql` and `traceql` also has
the field `position`, and the view marks that character of the query.

A page with guests adds its access rule in the query function. The route `traceql` of the sink takes `hidden`, a list of
service names with commas. The answer then has no span of these services. The views send no `hidden` of their own:

```js
const guest = (route, params) => query(route, route === "traceql" ? { ...params, hidden: "billing,ledger" } : params);
```

The other routes do not take `hidden`. For a guest, the page must refuse these routes, or cut the hidden services from
their answers.

The option `writeNote` of `mount` sends a change of a note. For a sink on this computer, give
`fetchNoteWrite("http://127.0.0.1:4318")`. The request hook `noteWriter` of the sink must take the request: with no
hook, the sink refuses each write of a note. A page with a server of its own gives a function that sends the request
(`{ method, path, body }`) through that server, with its access rule. The option `eventNames` gives the patterns of the
event names that the charts show, for example `["deploy.*", "ci.*"]`. The default is each event name.

The bundle needs no `unsafe-eval` in the content security policy of the page. The demo page `dist/bundle/demo.html`
shows the views on sample data: `?mode=light`, `?tab=traces` and `?now=<ms>` change it. `?trace=<trace id>` opens one
trace, and `?span=<span id>` opens the details of one of its spans. `?logql=<query>` sends one LogQL query from the logs
view. `?promql=<query>` opens the metrics view and sends one PromQL query. `?saved=shape` opens the saved view "Shape"
of the traces, `?saved=service-graph` opens the saved view "Service graph", and `?saved=traceql` opens the saved view "TraceQL". `?traceql=<query>` opens the saved view "TraceQL" and
sends one TraceQL query. `?profile=alloc` opens the profiles view with the allocations, and `?profile=inuse` with the heap
in use. `?flameSpan=<span id>` opens the profiles view with the samples of one span.
The options `trace`, `span`, `logql`, `promql`, `traceql`, `saved`, `profile` and `flameSpan` of `mount` do the same.
With `promql` and no `tab`, the page opens the Metrics tab. With `saved` or `traceql` and no `tab`, the page opens the
Traces tab.

## Dashboards

The entry `./dashboards` mounts a dashboard. A dashboard is data: panels on a grid of 24 columns, and rows that fold.
Each panel has a panel type, a query and options. The form follows the JSON model of a Grafana dashboard.

```js
import { mount } from "@mark1russell7/otel-sink-ui/dashboards";

const dashboard = {
  title: "Checkout",
  variables: { service: "checkout" },
  refreshMs: 30000,
  panels: [
    { id: "lag", type: "stat", title: "Event loop lag", gridPos: { x: 0, y: 0, w: 6, h: 5 },
      query: { lang: "promql", text: 'max(nodejs_eventloop_delay_p99{service="$service"})' },
      options: { unit: "s", thresholds: [{ value: 0, level: "ok" }, { value: 0.1, level: "bad" }] } },
    { type: "row", id: "logs", title: "Logs", y: 5, collapsed: false },
    { id: "errors", type: "logs", title: "Errors", gridPos: { x: 0, y: 6, w: 24, h: 8 },
      query: { lang: "logql", text: '{service="$service"} |= "error"' }, options: { limit: 100 } },
  ],
};

const unmount = mount(element, { query, dashboard, range: "6h", mode: "dark" });
```

The panel types have the ids of the panel types of Grafana:

- `timeseries` and `barchart` draw with the TimeSeries of @grafana/ui. `stat` draws with BigValue, `bargauge` with
  BarGauge and `table` with Table.
- @grafana/ui has no component for `gauge`, `piechart`, `state-timeline`, `status-history`, `heatmap`, `histogram`,
  `xychart` and `nodeGraph`. These types draw SVG with the colors of the Grafana theme.
- `logs` shows the records of a LogQL log query, `traces` the traces of a search, and `flamegraph` the profiles of
  the time range. Its option `profile` selects the kind: `cpu` (the default), `alloc` or `inuse`. In a Grafana file the
  kind is the profile type of the query. `text` shows a small part of Markdown as text, never as HTML. A link takes the
  address that `safeUrl` gives, as each other link of the views does.
- `alertlist` shows the alerts of the sink (the route `alerts`) with the word of each state. The option `show` keeps
  the firing ones, the active ones (firing and pending) or all of them.
- `dashlist` shows the dashboards of the page. A sink has no dashboards, so the page gives them in the option
  `dashboards` of `mount`: `{ list(call), folders(call), open(uid) }`. The manager gives its store. With no list, the
  panel tells that the page gives none.

The root entry has the catalog of the panel types (`PANEL_TYPES`). Each record has a name, the data that it reads, the
JSON Schema of its options and its default options. A color of a status level always shows with its word: OK, Warning
or Bad.

The parts of a dashboard:

- A query names a variable as `$name`, `${name}`, `${name:format}` or `[[name]]`. The variable `service` is also the
  service of the traces and of the flame graph. The next part tells about the variables.
- The button on the title of a row folds the row. A folded row keeps its panels in its field `panels`.
- The edit mode (the button Edit, or the option `editing`) adds a picker of the type and a button "Edit" to each panel.
  A new type keeps the query, the place, the field config, the transformations and each option that the new type has.
- `onChange` gets the dashboard after a fold, a change of type or an applied edit, so the page can save it.
- The time range is an input: the id of a preset or `{ fromMs, toMs }`. The time picker of the frame is not part of
  this entry. A preset moves to the new time at each refresh, so new records show. An absolute range keeps its times.
- A drag on the chart of a panel sets the time range of each panel. A double click zooms out. The button "Reset zoom"
  shows the range of the page again. The option `onZoom` gets the range of each zoom, and `undefined` at its end.
- The option `events` of `mount` and `mountManager` shows the events of the range on each `timeseries`, `barchart`,
  `state-timeline`, `status-history` and `heatmap` panel, as on the charts of the views. `events: {}` shows each event.
  The fields `service` and `names` select events, `onTrace` opens a trace, and `write` lets a person add, change and
  delete a note. The second argument of `write` is `{ traceparent }`. Send it with the request, so the sink joins the
  trace. `onFailure` gets the record of each failed read of the events and of each failed write, with its trace.
  A click on a kind hides its events on that panel only. The panels of one range share one read of the
  route `chart-events`. The query function gets the id `$events` as its panel for that read. With no option, the panels
  show no events.

### The panel editor

In the edit mode, the button "Edit" of a panel opens the panel editor. The editor changes a draft of the panel, and a
live preview draws the draft. "Apply" puts the draft into the dashboard. "Discard" closes the editor with no change.
The parts of the editor:

- Query: the language (PromQL, LogQL or TraceQL), the text and the example queries. The editor checks the text at
  each key: brackets and quotes that do not close, label matchers, ranges, unknown functions and a LogQL query with no
  stream selector. The sink still does the full parse. A `traces` panel with a TraceQL query reads the route `traceql`.
- Transformations: `reduce`, `filterByValue`, `organize`, `groupBy`, `joinByField`, `calculateField`, `sortBy` and
  `limit`, with the ids of Grafana. The reader of a panel also reads the option shapes of Grafana (for example
  `reducers`, `excludeByName`, `sort` and `limitField`), and it reports each part that it cannot use.
  `TRANSFORMATIONS_SCHEMA` is the JSON Schema of the list, for the check of a panel in a host. Each transformation has a form. A switch turns a step off, and the arrows change the
  order. The series of a panel are the series after the transformations. A `table` shows the frame of the
  transformations.
- Panel: the title, the description, the type and the options of the type, from the JSON Schema of the catalog.
- Field: the unit, the decimals, the min and the max, the display name, the text of no value and the color scheme.
- Thresholds, Value mappings and Overrides: in the form of Grafana. A step of the thresholds has a color, and each
  color of a level shows with its word: green is OK, yellow and orange are Warning, red is Bad.
- Legend and tooltip: the legend as a list or a table, at the bottom or on the right, with its calculations, and the
  tooltip of one series or of all series, in an order.
- Panel JSON: the draft as JSON. A changed text goes through the reader of a dashboard.

A panel keeps these choices in the fields of the JSON model of a Grafana panel: `fieldConfig.defaults`,
`fieldConfig.overrides`, `transformations`, `options.legend` and `options.tooltip`:

```js
{ id: "heap", type: "table", title: "Heap", gridPos: { x: 0, y: 0, w: 12, h: 8 },
  query: { lang: "promql", text: "max by (service) (v8js_memory_heap_used)" },
  transformations: [{ id: "reduce", options: { calcs: ["lastNotNull", "max"], labels: true } },
                    { id: "sortBy", options: { field: "Last", desc: true } }],
  fieldConfig: { defaults: { unit: "bytes", decimals: 1 },
                 overrides: [{ matcher: { id: "byName", options: "Max" }, properties: [{ id: "displayName", value: "Largest" }] }] },
  options: {} }
```

The units of the unit list have the unit ids of Grafana. Their text comes from `@mark1russell7/quantity`: times
(`ns`, `µs`, `ms`, `s`, `m`, `h`), data sizes (`bytes`, `decbytes`, `kbytes`, `decbits`), percents (`percent`,
`percentunit`), rates (`reqps`, `ops`, `reqpm`), `short` and `none`. Another unit id of Grafana writes the text of
Grafana. The options `unit`, `min`, `max`, `thresholds` and `mappings` of the first dashboards still work: they are the
defaults of the field config. The editor moves them into `fieldConfig.defaults`. The root entry has the model of the
editor with no React: `transformFrames`, `readTransformations`, `fieldConfigOf`, `displayValue`, `formatPanelUnit`,
`checkQuery` and the changes of a draft.

The query function of a dashboard gets a third argument: `{ traceparent, panel }`. Each call of a panel has its own
W3C `traceparent`. Send it as the header `traceparent`, so the sink and the page join one trace. The option
`traceparent` gives the parent of each call, for example the span of the page. Without it, the parent is the active span
of the page. With no active span, each call starts a new trace. With an SDK, the `traceparent` of a call is the context
of its own span (the part "Telemetry"). A failed read shows as a record with the problem, the route and the trace id of the call. The option
`onFailure` gets each record, so the page can log it with its trace.

The auto refresh (`refreshMs`) does not refresh while a panel loads. It pauses while the page is hidden, and it
refreshes at once when the page shows again.

### Live panels

The button Live of the title bar starts the live mode. The option `live: true` starts a dashboard in it. In the live mode, a
panel reads its data again when its records arrive:

- **The poll.** The view calls the query function with the route `stats` each 2 s. The sink answers it from one row for
  each signal, so the poll is cheap while no record arrives.
- **Only the panels with new records.** A panel with a PromQL query reads again after new metric points. A panel with a
  LogQL query reads again after new log records or events. A panel of traces waits for spans, and a flame graph waits
  for profiles. An alert list reads again after each new record. With the option `events`, a panel with a time axis also
  reads again after new events.
- **The range.** A panel keeps the width of the time range, and its range ends at the time of the last arrival. After
  "Stop live" the panels hold still. A new `range` option takes the place of the live range.
- **The draw.** A panel keeps its draw while the next answer loads.
- **The limits.** No read starts while a panel loads or while the page is hidden. A failed read shows in the title
  bar, and the next read comes after 2 s.
- **The zoom.** A drag on a chart stops the live mode. The button Live ends the zoom and starts the live mode again.

The option `onLive` gets the mode after each click, for example to write it into the link. The page function must answer
the route `stats`. The root entry has the model with no React: `startLivePanels`, `panelSignals` and `liveRange`.

### Variables

The variables of a dashboard are in the list `templating.list`, as in the JSON model of Grafana. A bar over the panels
shows a picker for each variable.

```js
const dashboard = {
  title: "Services",
  templating: { list: [
    { name: "env", type: "custom", query: "prod,dev" },
    { name: "service", type: "query", query: 'label_values(up{env="$env"}, service)', multi: true, includeAll: true },
    { name: "step", type: "interval", query: "1m,5m,1h", auto: true },
    { name: "filters", type: "adhoc" },
  ] },
  panels: [
    { id: "calls", type: "stat", title: "Calls of $service", gridPos: { x: 0, y: 0, w: 6, h: 4 }, repeat: "service",
      query: { lang: "promql", text: 'sum(rate(http_requests_total{service=~"$service"}[$step]))' } },
  ],
};

const unmount = mount(element, { query, dashboard, search: location.search, onSearch: (search) => history.replaceState(null, "", `?${search}`) });
```

- The kinds are `query`, `custom`, `constant`, `interval`, `textbox` and `adhoc`. A constant has no picker.
- A query variable runs a PromQL or LogQL query through the query function, and its options are the values of one
  label. The query `label_values(<selector>, <label>)` works as in Grafana. The field `regex` keeps only the matching
  values, `sort` puts them in order, and `refresh: 2` loads them again at each change of the time range.
- A query of a variable can name other variables. Each variable loads after the variables that it names. A pick loads
  each dependent variable again. The reader skips the variables of a loop of names, and it tells the problem.
- `multi: true` takes many values, and `includeAll: true` adds All. All gives `allValue`, or each option.
- The formats of `${name:format}` are the formats of Grafana: `regex` (the default of a list, `(a|b)`), `pipe`, `csv`,
  `raw`, `text`, `glob`, `json`, `doublequote`, `singlequote` and `queryparam`.
- A value has only letters, digits and the characters `_ . : / @ -`. A query never gets another value, so a value
  cannot change the form of a query. A dot in a value matches each character in a regular expression.
- The built-in values of the time range are `$__range`, `$__range_s`, `$__range_ms`, `$__interval`, `$__interval_ms`,
  `$__rate_interval`, `$__from` and `$__to`. An interval variable with `auto` takes the time range over `auto_count`.
- The ad hoc filters go into each selector with braces of each PromQL and LogQL query of the panels. Write `up{}` for a
  metric name with no braces. The filters do not go into the queries of the variables.
- A panel with `repeat` shows one copy for each value of its variable: side by side (`repeatDirection: "h"`, at most
  `maxPerRow`, default 4) or one under the other (`"v"`). A row with `repeat` shows one copy of the row and of its
  panels for each value.
- The option `search` gives the search part of the link of the page. The dashboard reads the `var-<name>` keys from it,
  as Grafana does: one key for each value, `$__all` for All, and `key|op|value` for each ad hoc filter. `onSearch` gets
  the new search part after each change, with each other key of the link.
- The options of a query variable load before the panels. Each load is a call of the query function with its own
  `traceparent`, and the field `panel` of the call is `$<name>`. A failed load shows in the bar, and `onFailure` gets a
  record of the kind `variable-failure` with the trace id of the call.
- The time range is an input. A change of the range loads the variables with `refresh: 2` again.

The root entry has the model of the variables with no React: `readVariables`, `fillVariables`, `applyFilters`,
`resolveVariables`, `readVariableLink`, `writeVariableLink` and `expandRepeats`.

The demo page `dist/bundle/dashboard.html` shows the sample dashboard (`sampleDashboard`) with one panel of each type:
`?mode=light`, `?range=6h` and `?edit=1` change it. The bench case of the draw of 12 panels runs with
`vitest bench --run src/dashboard-draw.bench.ts`.

### Many dashboards

`mountManager` mounts the manager of many dashboards. The page gives a store adapter: the manager has no store of its
own. Only `list`, `load` and `save` are necessary. The manager shows each other part only when the store has its
function.

```js
import { mountManager } from "@mark1russell7/otel-sink-ui/dashboards";

const store = {
  list: (call) => api("dashboards.list", {}, call),
  load: (uid, call) => api("dashboards.load", { uid }, call),
  save: (save, call) => api("dashboards.save", save, call),
  star: (uid, starred, call) => api("dashboards.star", { uid, starred }, call),
  versions: (uid, call) => api("dashboards.versions", { uid }, call),
  version: (uid, version, call) => api("dashboards.version", { uid, version }, call),
  saveSnapshot: (snapshot, call) => api("dashboards.snapshot", snapshot, call),
};

const unmount = mountManager(element, { store, query, range: "6h" });
```

The parts of the manager:

- The list has groups: Starred, each folder and General. The search finds a dashboard by the words of its title, its
  tags and its folder. The tags, the folder and the star filter the list. A folder search finds the sub-folders too.
- The import reads the JSON model of a Grafana dashboard, from a file or a pasted text. It keeps the grid, the panel
  types, the rows and the first PromQL or LogQL query of each panel. It keeps the unit, the thresholds, the value
  names, the variables, the auto refresh and the library panels of `__elements`. Its report tells each part that it
  does not keep.
- The export gives the same JSON model, with `__inputs` for the data sources of each kind, so the import of Grafana
  asks for them. An export, then an import, gives the same dashboard.
- The versions list each save. A compare shows the changes from an old version to the open dashboard, and a restore
  saves the old version as a new version. The store keeps the versions. `dashboardAlgebra` of the root entry has the
  form of the `ChangeAlgebra` of the entry `/versions` of `@mark1russell7/coeval`. Thus the store can replay them.
- A panel with `libraryPanel: { uid, name }` gets its type, title, query and options from the library panel. It keeps
  its own id and place.
- A snapshot keeps the panels with the data that they show, and the events of the time panels. The store keeps it and gives its link. A page draws a
  snapshot with `mount(element, { query: snapshotQuery(snapshot), dashboard: snapshot.dashboard, range: snapshot.range, events: {} })`.
  With no option `events`, the page draws the snapshot without its events.
- The kiosk mode shows only the title and the panels, for a screen on a wall. The key Escape stops it. A playlist shows
  its dashboards one after the other in the kiosk mode. An item of a playlist is a dashboard or a tag, as in Grafana.

Each call of the store gets a third argument: `{ traceparent, operation }`. Send the `traceparent` with the request, so
the store and the page join one trace. A failed call shows as a record with the operation, the problem and the trace id.
The option `onFailure` gets each record.

## Split view

On a page of 800 px or more, the button Split opens a second pane at the right, with a copy of the view. Each pane has
its own tab, service, queries and open trace. The two panes share the time range, Reload and the theme. The button Close
of a pane keeps the other pane.

A page of less than 800 px, for example on a phone, shows only the left pane and no button Split. It keeps the right pane
in the link, so a wider screen shows both panes.

The option `split` of `mount` opens the right pane: `{ tab: "metrics", promql: "up" }`. The other options are the left
pane.

## Checks of a query

The entry `./query-check` has the checks of a query as plain functions. It has no import, so a page or a server loads only
these checks and none of the views.

- `checkQuery(lang, text)` gives the problems of a PromQL, LogQL or TraceQL query, each with its position.
- `traceFilter(text)` reads a TraceQL query as the filter of a list of traces. It takes one span set with the service, the
  span name, a least duration and `status = error`, joined by `&&`. Each other condition gives a problem, so a host does
  not run a query that it reads in part.

```ts
import { checkQuery, traceFilter } from "@mark1russell7/otel-sink-ui/query-check";

checkQuery("promql", "sum(rate(x[5m])"); // [{ at: 3, message: "The bracket ( at 4 does not close." }]
traceFilter('{ resource.service.name = "api" && duration > 500ms }'); // { filter: { service: "api", minMs: 500 } }
```

## A host that gives the sink as procedures

The entry `./procedure-query` has the `query` of `mount` for a host with one procedure for each route of the sink. A
procedure is a POST of one JSON input to `<base>sink/<name>`, with one JSON answer. The entry has none of the views.

```ts
import { mount } from "@mark1russell7/otel-sink-ui";
import { procedureNoteWrite, procedureQuery } from "@mark1russell7/otel-sink-ui/procedure-query";

const host = { base: "/api/", headers: () => ({ authorization: `Bearer ${token()}` }), timeoutMs: 30_000 };
mount(element, { query: procedureQuery(host), writeNote: procedureNoteWrite(host) });
```

- The route `chart-events` goes to `sink/chartEvents`. A route with a slash has its own name in `PAGE_PROCEDURES`, for
  example `logs/page` and `logsPage`. `procedureInput` makes numbers, flags and lists of the texts of a query string.
- A failed call rejects with a `ProcedureProblem`. It has the problem, the code, the trace and the position of the fault
  in a refused query. The views show the problem and mark the position.
- The time limit runs to the end of the body, so a body that stops ends the call with the code `TIMEOUT`.
- Each call has a CLIENT span and sends a `traceparent`. With no SDK in the page, each call has a new trace.
- `procedureCall` gives the call of each other procedure of the host. The area can have dots, for example
  `call("shop.orders", "list", {})`.
- A host writes the message of a refused query with `refusalText(problems, position)`, and it adds its error record with
  `withErrorRecord(message, record)`. The page reads the two again.

## The id of a log record

The sink gives no id to a log record. The entry `./log-id` makes one from the time and a hash of the content, so a link
can name one record. It has no view, so a server finds the record with the same function.

```ts
import { findLogRecord, logIdTime, logRecordId } from "@mark1russell7/otel-sink-ui/log-id";

const id = logRecordId(record); // "1700000000123-" and 16 hexadecimal digits, or undefined for another value
logIdTime(id); // the time in milliseconds, for a read of the records of that time
findLogRecord(records, id); // the record, or undefined
```

## The alert rules and the coverage check

The entry `./alert-records` has the readers of the tab "Alerts" and of the view "Coverage", for a page that draws its own
view. It has no React.

```ts
import { alertCounts, readAlerts, readCoverageRecord } from "@mark1russell7/otel-sink-ui/alert-records";

const record = readAlerts(await query("alerts", {})); // undefined for an answer of another shape
if (record !== undefined) alertCounts(record); // { firing, pending, silenced, unknown }
readCoverageRecord(await query("coverage/floors", {}))?.unread; // the count of the rows with a missing field
```

A reader leaves out a row with a missing field, and `unread` counts these rows. A rule has the state `unknown`
when the reader cannot read one of its instances and the worst state of the others sends no notice. It has the same state
before its first evaluation. Thus a page does not show "normal" for a rule that can fire.

## The transformations of a panel

The entry `./transformations` has the frames of a panel, the calculations of a field and the transformations with their
JSON Schema, for a page that draws its own panels. It has no React.

```ts
import { readTransformations, seriesToFrames, transformFrames } from "@mark1russell7/otel-sink-ui/transformations";

const { transformations, problems } = readTransformations(panel.transformations); // also the shapes of Grafana
const names = { seriesName: (labels) => Object.entries(labels).map(([key, value]) => `${key}=${value}`).join(", ") };
transformFrames(seriesToFrames(series, names), transformations, names);
```

The options of a transformation name a series by its name in the table. The default name has only the label values, for
example `checkout, old_space`. Set `seriesName` when the stored options of a host have other names.

## Catalog components

Each view is a component of the catalog of [splay](https://www.npmjs.com/package/@mark1russell7/splay), so a page document can
show the telemetry of one service with no new code. There are two entries:

- `./catalog` has the records, as plain data: `SINK_LOGS_RECORD`, `SINK_TRACES_RECORD`, `SINK_METRICS_RECORD`,
  `SINK_PROFILES_RECORD` and `SINK_ALERTS_RECORD`, and `SINK_RECORDS` with all of them. It also has the names of the
  telemetry, `startOf` (the props of a view as its first state) and `dataText` (the data of a view as text). It has no
  import of React or of the Grafana packages: a page that lists the components loads only this entry.
- `./catalog/mount` has `mountSinkLogs`, `mountSinkTraces`, `mountSinkMetrics`, `mountSinkProfiles` and
  `mountSinkAlerts`. The field `module` of each record names one of them. The bundle exports the same functions. A host serves the file
  `dist/bundle/otel-sink-ui.js` at `/shared/otel-sink-ui/otel-sink-ui.js`, or it changes `module.href`.

A record takes no rows. The data of a view comes through the query function of the host, which the host adds to the input
of the mount contract:

```ts
const mounted = mountSinkTraces(element, {
  props: { service: "checkout", range: "6h" },
  emit: (event, payload) => console.log(event, payload),
  theme: "dark",
  query, // the query function of the host, as for `mount`
  telemetry: { tracer, meter }, // optional
  logger, // optional
});
mounted.update(undefined, { service: "checkout", trace: "0af7651916cd43dd8448eb211c80319c" });
mounted.destroy();
```

| Record | Props (all optional) |
| --- | --- |
| `sink.logs` | `label`, `service`, `range`, `from` and `to`, `logql` |
| `sink.traces` | `label`, `service`, `range`, `from` and `to`, `traceql`, `saved`, `trace`, `span` |
| `sink.metrics` | `label`, `service`, `range`, `from` and `to`, `promql` |
| `sink.profiles` | `label`, `service`, `range`, `from` and `to`, `profile` |
| `sink.alerts` | `label`, `range`, `from` and `to` |

- The props: `range` is a preset (`5m` to `30d`). `from` and `to` are an absolute range in milliseconds, and each needs the
  other. `label` is the title and the name of the region for a person who does not see the view. A view that gets new props
  from `update` starts again at them, and a prop that the new props do not have gets its default.
- The event `pick`: the payload is `{ traceId, spanId, from, to }`, and each field not picked is `null`. A person who
  opens a trace or a span gives the ids. A person who picks a preset, drags over a chart, or moves or zooms the range
  gives `from` and `to`. The event comes after a choice of a person, and never at the start. A host sets the props `trace`,
  `span`, `from` and `to` of another block from a pick, so one block drives another. A view has no tab bar and no
  split view. A link to another view thus gives only its pick, and the view that gave it stays.
- The telemetry: each render (the mount, new props and a new color scheme) has one span `otel_sink_ui.view.render`, one
  count `otel_sink_ui.view.renders` and one time `otel_sink_ui.view.render.duration` in seconds. The attributes are the
  view, the cause and the state (`ready` or `fault`). The host gives this tracer and this meter, and an OpenTelemetry
  tracer and meter fit. The spans of the queries and of the actions of a person come from the page of the views, as in the
  part Telemetry.
- The logs: a prop that the view cannot use, rows of an answer that the view cannot read, a failed query, an event handler
  of the host that throws, and a render that throws each give one warning to the logger. The view goes on, and it shows the
  other rows or the problem in words.
- The color scheme: the view starts with `theme`. Then it follows the property `color-scheme` of its element, and the
  scheme of the system. It has no theme button.
- The data as text: below each view, the part "The data as text" lists the newest answer in words. The logs give their
  records, and the traces give the traces, the spans of one trace or the edges of the service graph. The metrics give the
  series, the profiles give the main functions, and the alerts give the rules. The part is a `details` element, so a
  keyboard opens it. Its lines wrap, so they fit a narrow screen.

The contract test `src/catalog/catalog.contract.test.ts` goes over all records. It fails when a view of the page (a value of
`TAB_IDS`) has no record, when a record fails `validate` of splay, when a fit fixture fails, when a misfit fixture does not
name its field, when the export of a module is missing, and when a mount leaves a node or a listener after `destroy`.

## Shareable link

The URL of the demo is a shareable link of the view. `?service=<name>` and `?range=5m|15m|30m|1h|3h|6h|12h|24h|2d|7d|30d` set the service and
the time range. `?refresh=5s|10s|30s|1m|5m|15m|30m|1h|2h|1d` sets the auto refresh, and `?zone=utc` or `?zone=Europe/Berlin` sets the time zone. `?from=<ms>&to=<ms>` sets an absolute range in milliseconds since the epoch, in place of the preset. After each change of the view, the demo writes the tab, the service, the range, the saved view, the
query texts and the open trace into the URL. A person who opens that URL gets the same view. In a split view, the key
`split` holds the right pane as a search of its own.

A page sets the option `link: true` of `mount` to get the same link. The views then read their first view from the URL,
before the other options. They write each change into the URL with `history.replaceState`, and they keep the other keys
of the URL. Without `link`, the views do not read or change the URL. The option `onLink` gets each view as an object.

The root entry has the functions of the link, with no browser API:

- `readLink(search)` reads a view from the search part of a URL. It ignores the keys that are not valid.
- `linkSearch(view)` writes a view as the search part of a URL.
- `withLink(search, view)` puts a view into the search part of the URL of a page, and keeps its other keys.

The links of an event of an event log go to its traces. `eventTraceLinks({ id, timeMs, traceparent })` gives two views:

- `producer`: the trace of the `traceparent` of the event, with the span of the producer open. It is absent when the event has no valid `traceparent`.
- `consumers`: a TraceQL search `{ span.cloudevents.event_id = "<id>" }`, from 5 minutes before the event to 1 day after it. A consumer that runs its work with `runInEventSpan()` of `@mark1russell7/otel-ts/spans` has this attribute.

The page of an event gives each view to `linkSearch`. The other way, the span of a consumer shows `cloudevents.event_id` in its attributes, and its link opens the trace of the producer. The trace of the producer lists the consumer under "Linked by".

The demo has no sink. Its sample answers only a small part of each query language, and refuses the other queries:

- LogQL: a stream selector on the service and the attributes, line filters and `count_over_time`, with `sum by (service)`.
  A test gives the sample log records to a real sink: the labels and the records of a selector must be the same.
- PromQL: one metric with label matchers, `rate` of it over a range, and `sum`, `avg`, `min`, `max` or `count` of the
  result, with `by (labels)`. The sample metrics are four metrics of the Node.js runtime, from three services.
- TraceQL: span sets with conditions and `&&`, the operator `>` between span sets, and `select`. A test gives the sample
  spans to a real sink, and the two answers must be the same.

## Links

A value in the details of a log record or of a span can open a related page. The option `links` of `mount` has three
kinds of links:

- `data`: links on the values of some fields, for example `service`, `trace_id`, `span_id` or an attribute key. The
  name `*` gives each field.
- `panels`: links in the header of one view, for example a runbook of the logs view.
- `page`: links in the header of the page, as the dashboard links of Grafana.

```ts
mount(element, {
  query,
  link: true,
  variables: { env: "prod" },
  links: {
    data: [
      { title: "PR ${__value.raw}", fields: ["pr"], url: "https://github.com/o/r/pull/${__value.raw}", newTab: true },
      { title: "Logs of the trace", fields: ["trace_id"], explore: { tab: "logs", logql: '{trace_id="${__value.raw}"}' } },
    ],
    panels: [{ title: "Runbook", panel: "logs", url: "https://runbook.example/${env}" }],
    page: [{ title: "Board", url: "https://grafana.example/d/abc", keepTime: true, keepVariables: true }],
  },
});
```

Each title, URL and query is a template. A template uses these variables:

| Variable | Value |
| --- | --- |
| `${__value.raw}`, `${__value.text}` | the value of a data link |
| `${__field.name}` | the name of the field of a data link |
| `${__data.fields.<name>}` | a field of the row of the value, for example `${__data.fields.trace_id}` |
| `${__from}`, `${__to}` | the time range in milliseconds. The formats `date`, `date:iso` and `date:seconds` change the text. |
| `${__url_time_range}` | `from=<ms>&to=<ms>`, for the query of a URL |
| `${service}`, `${tab}` | the service filter and the open tab of the pane of the link |
| `${<name>}` | a variable of the option `variables` |

In a URL, the page encodes each value for a URL. The format `raw` (`${__value.raw:raw}`) writes the value as it is. In a
query, the page writes each value as it is. A template keeps the text of an unknown variable, so a mistake shows in
the link. The page shows no link for a URL with a scheme other than `http`, `https` and `mailto`. An absolute `http` or `https` URL must parse, and `safeUrl` gives its `URL.href`, as `safeUrl` of the sink does.

A link with `explore` is an internal link. It opens a view of the page with a tab, a service and a query, and with the
same time range. In a split view, an internal link opens in the pane that has the link, and the other pane stays. A page
link of the header opens in the left pane. With `link: true`, its URL opens the same view in a new tab. An external link with `keepTime` gets the
keys `from` and `to`, and with `keepVariables` it gets a key `var-<name>` for each variable.

The page adds two data links on each service: the traces and the logs of that service. The option `defaults: false`
removes them. The root entry has the functions of the links with no browser API: `resolveLink`, `linkText`,
`exploreView`, `safeUrl`, `dataLinksOf`, `panelLinksOf`, `logFields` and `spanFields`.

`linkText` is the one filler of the templates of the views. A link of one value gives only the value, with no time
range and no variables:

```ts
const href = safeUrl(linkText("https://shop.example/orders/${__value.raw}", { value: "7" }, "url"));
```

## Use with a bundler

```ts
import { mount } from "@mark1russell7/otel-sink-ui/mount";
import { sampleQuery } from "@mark1russell7/otel-sink-ui";

mount(element, { query: sampleQuery(Date.now()) });
```

The root entry has no React. It has the query function type, the time ranges and the severity levels of OTLP. It has the
changes of a time range (`zoomOut`, `shiftRange`, `dragRange`, `absoluteRange`, `calendarRange`), the time zone functions (`zonedText`, `parseZoned`, `dayStart`) and the auto refresh timer (`REFRESH_INTERVALS`, `startRefresh`). It also has the decoders of the answers, the query of a metric (`metricQuery`, `promqlParams`, `readPromql`), the TraceQL query
(`traceqlParams`, `readTraceql`) and the sample data.

A page that draws its own panels gets three models of the views from the root entry too:

- The display options of a list of log records: `logEntries` gives the lines in their order, with one line for equal texts.
- The flame graphs: `PROFILE_KINDS`, `readFlame`, `flameLayout`, `readFlameSpans` and the texts of their values.
- A sink that is too old for a query: `tooOldOf` reads the version that the route needs, and `UPGRADE_STEPS` has the commands.

The entry `./mount` is the bundle, so the page and the bundle each have their own React. A page that installs the
package does not install @grafana/ui and its dependencies. @grafana/ui and React are in the bundle.

## Telemetry

The views give their own spans, metrics and log records through the global providers of the OpenTelemetry API. They
register no SDK, context manager or propagator. The page starts the SDK, for example with `init()` of
`@mark1russell7/otel-ts`. With no SDK, the views give no telemetry, and they work the same.

| Signal | Name | When |
| --- | --- | --- |
| Span, CLIENT | `sink <route>` | Each query, with `db.system.name` `otel-sink`, `db.operation.name` and `db.query.text` |
| Span, CLIENT | `dashboard-store <operation>` | Each call of the store of the dashboards, with `db.system.name` `dashboard-store` |
| Span | `draw <panel>` | Each load of a panel, until React shows its data or its problem |
| Span | `draw dashboard panel` | Each load of a panel of a dashboard, with `otel_sink_ui.dashboard.panel` (its id) and `otel_sink_ui.dashboard.panel_type` |
| Span | `open trace` | Each open of a trace from a log record, a span link or a list |
| Span | `change tab`, `reload` | Each change of the tab and each reload |
| Span | `refresh dashboard`, `edit panel`, `pick variable` | Each of these actions of a person on a dashboard |
| Log record, ERROR | the message of the error | Each failed query or call of the store, each answer that a panel cannot read, and each draw of a panel of a dashboard that throws |

The metrics of the views:

| Metric | Kind | Unit | Attributes | Value |
| --- | --- | --- | --- | --- |
| `db.client.operation.duration` | histogram | `s` | `db.system.name`, `db.operation.name`, `error.type` | The duration of each query and of each call of the store |
| `otel_sink_ui.view.renders` | counter | `{render}` | `otel_sink_ui.view`, `otel_sink_ui.render.cause`, `otel_sink_ui.render.state`, `error.type` | The renders of a catalog view. The host gives the meter. |
| `otel_sink_ui.view.render.duration` | histogram | `s` | `otel_sink_ui.view`, `otel_sink_ui.render.cause`, `otel_sink_ui.render.state`, `error.type` | The time of one render of a catalog view. The host gives the meter. |

The query function of the page runs in the span of its query. Thus the span of a traced fetch of the page is a child
of that span. The queries of a panel are children of its draw. A failed read gives one error record of
`@mark1russell7/otel-ts/error`, with the trace id and the span id of the failed span. A failed query and the failed
draw of its panel give one record, not two. The query that loads the options of a variable has the name of the variable
in `otel_sink_ui.dashboard.variable`.

The scope of each signal is `@mark1russell7/otel-sink-ui`. The bundle has its own copy of `@opentelemetry/api`. That
copy finds the providers of the page if the API of the page has the same major version and a minor version that is
not newer.

## The bundle

- Approximately 1.7 MB of JavaScript, 0.6 MB with gzip. The build fails above 1 MB with gzip.
- Monaco is not in the bundle: no view uses a code editor.
- The icons of @grafana/ui are in `dist/bundle/img/icons`. The bundle sets the Grafana build path to its own folder, so
  each icon loads from there. To use other icons, set `window.__grafana_build_path__` before the import.
- moment-timezone has the data of 10 years, not all of it.
- The Grafana packages are pinned to one version, because the build depends on how they are made.

The CI opens the demo in headless Chrome on screens of 1280 and 390 px, in dark and light (`scripts/shots.ts`). The
page has the policy of a site page. The CI fails in these conditions:

- a view does not render. In the trace view, the open span must show its event marks, its resource and its links. The
  trace must also show the spans that link to it. The metrics view must show its picker, the chart and the series of
  a query, and the problem of a refused query with its mark. The TraceQL view must show its traces, their matched spans
  and the fields of `select`, and the problem of a refused query with its mark. The profiles view must show the flame graph and its
  functions.
- a panel of the sample dashboard does not draw, or fails. The dashboard opens in a taller screen, so the screenshot
  shows each panel type.
- the page is wider than its screen, or a form control is wider than its box.
- a split view does not show two panes at 1280 px, or shows two panes at 390 px.
- the page asks for a file that the bundle does not have.
- the page makes a request to another origin.
- the policy refuses a script.

The eval probe of zod is the one refusal that it accepts: zod catches it. Headless Chrome keeps a window at least 500 px
wide. Thus the gate opens the demo in an iframe of the width of the screen.

## License

MIT. The bundle has the code of its dependencies, each under its own license (MIT, Apache-2.0, ISC, BSD, 0BSD, CC0
or Unlicense). The file `dist/bundle/otel-sink-ui.js.LEGAL.txt` has their license comments.
