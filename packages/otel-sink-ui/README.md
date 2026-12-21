# @mark1russell7/otel-sink-ui

The views of traces, logs, metrics and profiles of an [otel-sink](../otel-sink), on
[@grafana/ui](https://www.npmjs.com/package/@grafana/ui). Any page can mount them. The views get all their data
through one query function that the page gives. Thus they make no request of their own, and they need no Grafana
server.

The views have the page frame, the logs view, the traces view, the metrics view and the profiles view:

- the frame: the time range, the service, the light or dark theme, and the tabs Logs, Traces, Metrics and Profiles.
- the time range: the presets from 15m to 7d, a move back or forward by half the range, a zoom out to two times the
  range, and a form of an absolute range from one time to another. A drag over the log volume or a series chart sets
  the range to the dragged times. A double click on a chart zooms out.
- the downloads: the buttons CSV and JSON save the rows of a view as a file, with no query. They are on the log
  records, the chart series, the trace search, one trace, the TraceQL results, the flame graph and the shape checks. The
  files of a list of pages have the rows that the view loaded. The CSV file is RFC 4180 with a byte order mark, and
  its times are in UTC. A text that starts with `=`, `+`, `-`, `@`, a tab or a line break gets a `'` first, so a
  spreadsheet does not run it as a formula. The JSON file has each value as the view has it.
- the logs view: a filter by least severity, the log volume by severity as stacked bars, and the records with the newest
  first. A click on a bar sets the time range of the page to the bucket of that bar, and a preset leaves that range.
  A bar of less than 1 s gives no range.
  Each record with a trace has a link to its trace. The body of a record opens its details: its trace id and
  span id (each opens the trace), its scope, its attributes and its resource. Each value that a LogQL label reads has
  the buttons "filter for" and "filter out". A button adds a label filter to the LogQL query, and runs it.
- the pages of the logs view and of the trace search: the count of all the matches ("500 of 2,000 records"), and the
  button "Load older records" (or "Load older traces") under the list. It reads the next page from the routes
  `logs/page` and `traces/page` of the sink, by the cursor of the page before. A query function with no page routes
  gets the old routes `logs` and `traces`: the newest 500 records or 100 traces, with no count.
- the display options of the logs view, above the list: "Newest first" or "Oldest first", "Wrap lines", "Show time"
  and "Dedup". With no line wrap, each body stays on one row, and a long body scrolls. Dedup shows the records with an
  equal body as one line with their count, also when they are not neighbors. The line shows the first of them in the
  order of the list. The log volume still counts each record. "Oldest first" changes the order of the loaded records:
  it does not load older records.
  With "Oldest first", the new records of the live tail show at the bottom.
- the live tail of the logs view: the button Live polls the logs route each 2 s from the newest record. New records
  show at the top. Pause holds the list still, and Resume polls again at once. The list keeps the newest 1000 records.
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
  attributes, its resource, its events, its links and its log records.
- the person menu of the traces view: it shows when the traces carry persons (`endusers` of the sink). A pick keeps the
  traces of one person, for example the errors of one reader. A reader whose answers carry no persons sees no menu.
- the saved view "TraceQL" of the traces view: one query box for the route `traceql` of the sink, with example queries.
  Each trace of the answer shows its root, the count of its matched spans and the first 3 of them. Each matched span
  shows the values of the fields of `select`. A press on a matched span opens its trace at that span, and the button
  "Traces" goes back to the same results. The view shows the problem of a refused query, and marks its position in the
  query. The route needs an otel-sink later than 0.4.16.
- the saved view "Shape" of the traces view: the record of the daily checks of the shape of the traces. It comes from
  the route `trace-shape/ratchet` of a sink with the daily check. Each service shows each measure with its newest value, its level,
  its limit and its state: gain, hold, loss or too few runs. A measure of a service that stopped its traces shows as quiet,
  with its count of runs with no reading. A quiet measure is a loss. The services with a loss come first. The view shows the age
  of the newest check, and marks it stale after 25 hours and 5 minutes.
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
  the query.
- the profiles view: the flame graph of the CPU profiles of the time range and the service, from the route `flame`. The
  root is at the top, and the width of each function is in proportion to its total. A click, Enter or Space on a
  function fills the width with it, and "Show all" goes back. The tooltip shows its file and its total and self values.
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

- the resource: `service.version`, `host.name`, `process.pid` and `deployment.environment.name` first, then the other
  keys by name. The details show 8 keys, and a button shows the others.
- the links: each link of a span opens the trace and the span that it names. The view asks the sink for each linked
  trace first. A link to a trace that the sink does not have is plain text, with no button.
- linked by: the trace view lists the spans of other traces that link to it, and each one opens its trace.

A record from a sink before 0.4.10 has no resource, no scope, no events and no links. The views do not show these
parts for such a record.

The view of profiles (a flame graph) comes in a next version. Its tab says so.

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

The bundle needs no `unsafe-eval` in the content security policy of the page. The demo page `dist/bundle/demo.html`
shows the views on sample data: `?mode=light`, `?tab=traces` and `?now=<ms>` change it. `?trace=<trace id>` opens one
trace, and `?span=<span id>` opens the details of one of its spans. `?logql=<query>` sends one LogQL query from the logs
view. `?promql=<query>` opens the metrics view and sends one PromQL query. `?saved=shape` opens the saved view "Shape"
of the traces, `?saved=service-graph` opens the saved view "Service graph", and `?saved=traceql` opens the saved view "TraceQL". `?traceql=<query>` opens the saved view "TraceQL" and
sends one TraceQL query. The options `trace`, `span`, `logql`, `promql`, `traceql` and `saved` of `mount` do the same.
With `promql` and no `tab`, the page opens the Metrics tab. With `saved` or `traceql` and no `tab`, the page opens the
Traces tab.

## Split view

On a page of 800 px or more, the button Split opens a second pane at the right, with a copy of the view. Each pane has
its own tab, service, queries and open trace. The two panes share the time range, Reload and the theme. The button Close
of a pane keeps the other pane.

A page of less than 800 px, for example on a phone, shows only the left pane and no button Split. It keeps the right pane
in the link, so a wider screen shows both panes.

The option `split` of `mount` opens the right pane: `{ tab: "metrics", promql: "up" }`. The other options are the left
pane.

## Shareable link

The URL of the demo is a shareable link of the view. `?service=<name>` and `?range=15m|1h|6h|24h|7d` set the service and
the time range. `?from=<ms>&to=<ms>` sets an absolute range in milliseconds since the epoch, in place of the preset. After each change of the view, the demo writes the tab, the service, the range, the saved view, the
query texts and the open trace into the URL. A person who opens that URL gets the same view. In a split view, the key
`split` holds the right pane as a search of its own.

A page sets the option `link: true` of `mount` to get the same link. The views then read their first view from the URL,
before the other options. They write each change into the URL with `history.replaceState`, and they keep the other keys
of the URL. Without `link`, the views do not read or change the URL. The option `onLink` gets each view as an object.

The root entry has the functions of the link, with no browser API:

- `readLink(search)` reads a view from the search part of a URL. It ignores the keys that are not valid.
- `linkSearch(view)` writes a view as the search part of a URL.
- `withLink(search, view)` puts a view into the search part of the URL of a page, and keeps its other keys.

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
changes of a time range (`zoomOut`, `shiftRange`, `dragRange`, `absoluteRange`). It also has the decoders of the answers, the query of a metric (`metricQuery`, `promqlParams`, `readPromql`), the TraceQL query
(`traceqlParams`, `readTraceql`) and the sample data.

The entry `./mount` is the bundle, so the page and the bundle each have their own React. The package depends only on
@mark1russell7/optional: a page that installs it does not install @grafana/ui and its dependencies. @grafana/ui and React
are in the bundle.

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
