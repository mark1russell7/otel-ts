# @mark1russell7/otel-sink

A small OTLP/HTTP receiver for one computer. It keeps spans, logs, metric points and profiles in one SQLite file, with retention rules. It answers questions about them over HTTP: the slowest spans, the errors, one trace with its logs, the counts of each service, and the events.

The sink is for a development computer or a small host with no collector. It is not a replacement for a collector and a store, for example Tempo, Loki or Prometheus.

## Start it

```sh
npm install --global @mark1russell7/otel-sink
SINK_DB=~/otel-sink.db PORT=4318 otel-sink
```

The environment gives these values. The value in parentheses is the value without the variable.

- `PORT` (4318): the port of the receiver and of the queries.
- `PROBE_PORT` (9090): the port of `/startup`, `/readiness`, `/liveness` and `/report`.
- `SERVICE_PROFILE` (`local`): the profile of the shutdown, `local` or `pod`.
- `SINK_DB` (`otel-sink.db` in the home folder): the SQLite file. The sink makes its folder when the folder is not there.
- `SINK_RETENTION` (the default rules): the path of a JSON file with the retention rules. Refer to [Retention](#retention).
- `SINK_LIMIT_BYTES` (`1073741824`): the upper limit of the sum of the sizes of the retention rules, in bytes. Refer to [Retention](#retention).
- `SINK_RESOURCE_LABELS` (no label): a list of resource attributes with a comma between two, for example `host.name`. Each one is a label of each PromQL series. Refer to [PromQL](#promql).
- `SINK_SLO` (no SLO): the path of a JSON file with a list of SLOs. Refer to [SLOs and error budgets](#slos-and-error-budgets).
- `SINK_COVERAGE` (no floor): the path of a JSON file with the gate of the coverage. It has the floors of the context keys, the budgets of the series and the limits of the telemetry. Refer to [The floors of the coverage](#the-floors-of-the-coverage).
- `SINK_NOTES` (no writer): the path of a JSON file with the writers of the notes. Refer to [The writers of the notes](#the-writers-of-the-notes).
- `SINK_ALERTS` (no alert rule): the path of a JSON file with the alert rules, the contact points, the policy tree and the silences. Refer to [Alert rules](#alert-rules).
- `SINK_ALERT_DELIVERY` (no delivery): the module that delivers each notice. Refer to [The delivery of the notices](#the-delivery-of-the-notices).
- `SINK_SILENCES` (no writer): the path of a JSON file with the writers of the silences. Refer to [Silences at run time](#silences-at-run-time).
- `OTEL_EXPORTER_OTLP_ENDPOINT`: the endpoint of the telemetry of the sink itself. The sink refuses to start when it is its own receiver, because each export then makes a new export.

When the sink cannot start, the command writes one line with the cause to the standard error, and its exit code is 1. An example is `FAIL otel-sink: the startup failed: listen EADDRINUSE: address already in use :::4318`. Each such error is also one log record in the trace of a failed span `otel_sink.service.error`. A line names a file without its folder.

Point a sender at the sink:

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
```

The sink takes `http/protobuf`, the default protocol of the OTLP exporters, and `http/json`.

### Start it at logon

The command `otel-sink service` makes the sink a user service: a task of Task Scheduler on Windows, or a unit of systemd on Linux. The service starts at logon. The system starts it again 1 minute after it stops.

```sh
otel-sink service install --env-file ~/.otel-sink/sink.env
otel-sink service status
otel-sink service restart --env-file ~/.otel-sink/sink.env
otel-sink service stop       # it stays stopped until the next start
otel-sink service start
otel-sink service uninstall
```

- The task has no environment of its own. Thus the settings go in an env file, one `NAME=value` on each line, for example `PORT=4318`. Node reads the file before the sink starts.
- Give the full path of the env file. The command refuses a file that does not exist.
- The task file and the unit go in the folder `.otel-sink` of the home folder.
- The service starts the launcher `otel-sink.launch.mjs` in the same folder, not the entry of the package. An entry can be in the folder of one Node version, and that folder can go. The launcher starts the installed entry. When it is gone, the launcher starts the entry of the global folder of the Node program of the service.
- `status` shows the entry. When the Node program or each entry is missing, it names the missing files and gives the exit code 1. Then do `install` again. A service of an older version has no launcher until the next `install`.
- The service runs `otel-sink supervise`, and the supervisor starts the sink as its child, with an IPC channel. The supervisor starts the sink again after an exit, with a delay of 1 s that doubles to 1 minute.
- The supervisor writes `sink is ready` to the log only after `GET /api/health` gives the process ID of its child. Thus the sink listens on its `PORT`. The supervisor needs a fixed port to find the sink: with `PORT=0`, it ends with that cause.
- The first start has 5 minutes to be ready, for example for a change of the schema. Each start that passes its time gets two times more, up to 1 hour.
- After 5 failed starts in sequence, the supervisor ends with the cause and the exit code 1. A start fails when the sink ends before it is ready, for example because the store refuses the rules. On Linux, systemd then shows the result `exit-code`, and it starts the supervisor again after 1 minute.
- The supervisor counts the starts in the metric `otel_sink.supervisor.starts`. The attribute `otel_sink.start.outcome` is `ready` or `failed`. An OTLP endpoint in the environment of the supervisor gets it.
- The supervisor stops when its parent process stops. On Windows, the end of a task stops only the console host of the task, and the Node process stays alive. Thus a sink with no supervisor kept its port after a stop.
- The sink stops when its IPC channel closes or gives the message `shutdown`. Thus a stop of the supervisor also stops the sink.
- The log of the sink goes to `logs/sink.log` in the folder of the service (10 MB, 3 old files).
- The supervisor writes the discovery file `otel-sink.json` in the same folder, with its process ID and the port of the sink. `stop` and `uninstall` read it and stop the process tree. `status` shows the process ID and the port.
- An install starts the service at once. After an update of the package, do `restart` with the env file. It stops the process tree, starts the service, and reads `GET /api/health` each second for 90 s at most.
- `restart` ends when a sink with a new process ID and the installed version answers. Its last line gives the old process ID, the new process ID and the version. Else it gives the exit code 1.

### Measure its start

The file `capacity-app.json` at the root of the repository is the start contract of the sink, in the format `capacity-app/1` of `@mark1russell7/capacity`. A lab reads it to install the sink, to seed a store and to start the sink on that store.

- **The seed.** `node bench/seed-store.ts <folder> <bytes>` writes `sink.db` with seeded spans and metric points until the file has the bytes. The range is 2 MB to 400 MB. The rows are less than 12 hours old, thus the retention drops none of them.
- **The ready signal.** The sink is ready when `GET /api/health` gives 200.
- **The home folder.** The contract sets `HOME` to the folder of the store, because the sink writes its discovery file there.
- **The load.** The classes are the exports of `/v1/traces`, `/v1/logs` and `/v1/metrics`, with the bytes of the body as the load variable.
- **The bodies.** Each class has the parts of its OTLP JSON body. The lab joins as many items as the bytes hold, and it writes the times and the ids.
- **The counters.** For each class, the metrics of the contract count the stored exports and their bytes. Two readings give the rate and the mean size of a body.

## The receiver

- `POST /v1/traces`, `POST /v1/logs` and `POST /v1/metrics` take a body of OTLP JSON or OTLP protobuf, with gzip or without it.
- **The two formats.** The content type gives the format: `application/json` or `application/x-protobuf`. The two formats give the same rows. The success reply has the format of the request.
- **Another content type** gets 415. A refusal of each format has a JSON body with the field `error`.
- **The limits.** A body larger than 8 MiB gets 413, also after gzip. A body that the sink cannot decode gets 400. The sink reads and drops the rest of a refused body, thus the sender reads the answer and gets no reset.
- **The metrics.** The sink keeps the points of sums, gauges and histograms. It keeps the count, the sum and the buckets of each histogram point. It also keeps each exemplar with a trace id: its time, value, trace id, span id and filtered attributes. An exemplar with no trace id names no span, thus the sink does not keep it. The sink keeps 16 exemplars of each point at most: an even spread of their values, with the smallest and the largest value.
- **The profiles.** `POST /v1development/profiles` takes a body of OTLP profiles JSON (opentelemetry-proto 1.12.0). It does not take protobuf. The signal is in development, and its format can change. The sink keeps each profile with the samples of each stack. It keeps each stack once, with the SHA-256 of its frames. A body with an index past the end of its table gets 400.
- **No home folder in a frame.** The sink changes the path of each frame before it keeps it. A path in the working folder of the process (`process.working_directory`) is relative to it. A path in a package starts after the last folder `node_modules`. Another path in a home folder starts with `~`.

## The queries

Each query takes `since` (a time in milliseconds since the epoch, the last hour by default), `until` (the end of the window, not in it: no end by default), `limit` (from 1 to 1000, 50 by default) and `service`. Each time in a result is in milliseconds since the epoch. A bad parameter gets 400 with a list of the problems.

| Route | Result |
| --- | --- |
| `GET /api/slowest` | The slowest spans of the window, the slowest first |
| `GET /api/errors` | The spans with the status error and the logs from the severity ERROR (17), the newest first. With `enduser=<person>`, only the records of that person. Refer to [The person of a record](#the-person-of-a-record). |
| `GET /api/trace?id=<trace id>` | The spans and the logs of one trace, in the order of their times, and `linkedBy`: the spans of other traces with a link into this trace |
| `GET /api/trace/stitched?id=<trace id>` | One trace with each trace that continues its work: `{ traces, junctions, callers, truncated }`. Refer to [The stitched trace](#the-stitched-trace). |
| `GET /api/services` | For each service: the count of spans, the count of failed spans, the error rate, the slowest span and the end of the newest span (`lastMs`). `newestMs` is the time of the newest record of the service of each signal: a span, a log record, an event, a metric point or a profile. It does not depend on the window. |
| `GET /api/events?name=<name>` | The log records with that event name, the newest first. Refer to [Events](#events). |
| `GET /api/points?name=<name>` | The metric points with that metric name, the newest first. The name can be a prefix with a last `*`, for example `netdiag.*`. A point of a sum or a gauge has its `value`. A point of a histogram has its sum as `value`, and its `histogram` with the count and the buckets. A point with exemplars also has `exemplars`. |
| `GET /api/stats` | The rows and the bytes of each signal, the size of the file, and the retention rules |
| `GET /api/metrics` | The metrics of the sink as readings. Refer to [The metrics of the sink](#the-metrics-of-the-sink). |
| `GET /api/slo` | The error budget of each SLO at the time of the request. Refer to [SLOs and error budgets](#slos-and-error-budgets). |
| `GET /api/alerts` | The alert rules with the state of each instance, the silences, the contact points and the policy tree. Refer to [Alert rules](#alert-rules). |
| `GET /api/logs` | The log records of the window, the newest first. With `severity=<number>`, only the records from that severity number. With `text=<text>`, only the records whose body contains the text (case is ignored for A to Z). |
| `GET /api/logs/page` | One page of the log records of `GET /api/logs`, with the same filters: `{ logs, total, next }`. `total` is the count of all the matching records. To get the next page, send `cursor=<next>`. `next` is null on the last page. |
| `GET /api/traces` | The traces with a span in the window that matches each filter, the newest first: `name` (a span name, or a prefix with a last `*`), `minMs` (the least duration of the span), `status` (0, 1 or 2), `enduser` (a person) and `service`. Each trace has its root span, its time, its counts, its services and its persons (`endusers`). |
| `GET /api/traces/page` | One page of the traces of `GET /api/traces`, with the same filters: `{ traces, total, next }`. `total` is the count of all the matching traces. To get the next page, send `cursor=<next>`. `next` is null on the last page. |
| `GET /api/names?of=<signal>` | The names of the `metrics`, the `spans` or the `events` of the window, in the order of the names, each with its count, its newest time and its services. A metric also has its `unit` of UCUM, when its export gives one. |
| `GET /api/names?of=labels` | The attribute keys of the log records and the events of the window, each with its count, its newest time and its services |
| `GET /api/names?of=labels&label=<key>` | The values of one attribute key, as the text that a LogQL matcher compares, each with its count. The key `service` gives the services |
| `GET /api/health` | The identity of the sink: its version, its process ID and its start time. `otel-sink service restart` reads it. |
| `GET /api/chart-events` | The events of the charts: the event records and the notes of the window, the newest first, as marks and regions, with the count of each kind. Refer to [Events of the charts](#events-of-the-charts). |
| `GET /api/links` | The 12 links between the signals, with the state of each one. Refer to [Links between the signals](#links-between-the-signals). |
| `GET /api/logql?query=<LogQL>` | The log records or the series of a LogQL query. Refer to [LogQL](#logql). |
| `GET /api/promql?query=<PromQL>` | The series of a PromQL query over the metric points. Refer to [PromQL](#promql). |
| `GET /api/exemplars?query=<PromQL>` | The exemplars of the series that a PromQL query reads. Refer to [Exemplars](#exemplars). |
| `GET /api/traceql?query=<TraceQL>` | The traces with a span set of a TraceQL query, the newest first. Refer to [TraceQL](#traceql). |
| `GET /api/profiles` | The profiles of the window, the newest first. Each profile has its type and unit of values, its count of stacks and samples, and the sum of its values. |
| `GET /api/flame` | The flame graph of the samples of the profiles of the window: a tree of functions from the root, with the `self` and the `total` of each node. `type` and `unit` select the values: the defaults are `cpu` and `nanoseconds`. `trace=<trace id>` and `span=<span id>` keep only the samples of that trace or span, when the samples have span ids. |
| `GET /api/flame/spans?name=<function>` | The spans of a function of the flame graph, by the span ids of its samples or by time window: `{ name, file, profiles, read, precision, linked, windowMs, spans }`. Refer to [The spans of a hot function](#the-spans-of-a-hot-function). |
| `GET /api/coverage` | For each service and each signal: the count and the share of the records that carry each context key. Refer to [Coverage of the context keys](#coverage-of-the-context-keys). |
| `GET /api/coverage/floors` | The floors of the coverage and their newest check: `{ floors, windowMs, last }`. Refer to [The floors of the coverage](#the-floors-of-the-coverage). |
| `GET /api/cardinality` | The count of the series and of the points of each metric of each service: `{ service, metric, series, points }`, the most series first. Refer to [The budgets of the series](#the-budgets-of-the-series). |
| `GET /api/trace-shape` | For each service: the spans of each trace, the spans whose parent is not in the store, the traces across services, the spans with the semantic conventions, the strings with the shape of a token and the links of the spans. Refer to [The shape of the traces](#the-shape-of-the-traces). |
| `GET /api/trace-shape/ratchet` | The ratchet of each measure of the shape over the record of the daily checks, and the losses. Refer to [The daily check of the shape](#the-daily-check-of-the-shape). |
| `GET /api/service-graph` | The calls between the services: `{ sinceMs, untilMs, nodes, edges, truncated }`. Each edge goes from the service of a parent span to the service of a child span. It has `calls`, `ratePerS`, `errors`, `errorShare`, `p50Ms`, `p95Ms` and `sampled`. The window is 24 hours at most. Refer to [The service graph](#the-service-graph). |
| `GET /api/trace-shape/retired` | Each retire record, the newest first. Refer to [Retire a service](#retire-a-service). |

The search of the traces and the query of the names read the rows of the window from the time index. Thus their time depends on the rows of the window, not on the rows of the store:

- **The plans.** A test reads `EXPLAIN QUERY PLAN` of each statement, and it fails when a statement reads each row of a table or of an index.
- **The query gate.** The workflow `measure-queries.yml` times the two queries with no service filter in fresh processes. It runs on each pull request that changes them. The large store has 500k spans and 1M points over 3 days, and the small store has the newest 8 hours of the same rows. The gate holds the median time of each query on the large store at 300 ms, and the two stores must give the same answer. A growth claim holds the large store against the small store at a margin from the records of 47 runs. Refer to `bench/queries-gate.ts`.
- **The rungs of the text search.** `GET /api/logs?text=` has no index: it reads each body of the window. The same workflow measures it with 10^4, 10^5 and 10^6 log records in a window of one week. It records the p95 of three searches: a common text, a rare text and a text that no body has. The rungs only report. A rung over 200 ms at p95 is the trigger of an index for a sink with that count of logs in one week. `GET /api/stats` gives the count. `node bench/queries.ts week <folder> <rows>` reads the records of a run and tells if a sink needs the index. Refer to `bench/queries-text.ts`.

### The person of a record

The person of a record is the attribute `enduser.id` of the record, or else of its resource. A page of a site can put its reader in the resource of its spans. A server can put the person in each span with the context keys of `@mark1russell7/otel-ts`.

- The filter `enduser` of `GET /api/errors` and `GET /api/traces` keeps only the records of one person. It is a text of 1 to 256 characters.
- Each trace of `GET /api/traces` gives `endusers`: the persons of its spans, in the order of their ids.
- The routes have no access rule. A consumer that serves the answers to other readers removes the persons for a reader who does not see them.

## The metrics of the sink

`GET /api/metrics` gives the metrics of the store as `{ readings, errors }`. Each reading has a `series`, an `at` time and a `value`. The series is the name of the metric with its attributes, for example `otel_sink.store.rows{otel_sink.signal="logs"}`. The reader collects at each request. It has no timer and no export, thus the sink sends no telemetry to itself.

| Metric | Kind | Unit | Attributes | Value |
| --- | --- | --- | --- | --- |
| `otel_sink.intake.exports` | counter | `{request}` | `otel_sink.signal`, `otel_sink.intake.outcome` | The exports of the receiver after the start, by outcome: `stored`, `refused` (a 4xx answer) or `failed` (an error of the sink) |
| `otel_sink.intake.body.size` | counter | `By` | `otel_sink.signal` | The bytes of the bodies of the stored exports after the start, as the sink received them |
| `otel_sink.store.rows` | gauge | `{row}` | `otel_sink.signal`, `otel_sink.retention.rule` | The rows of each signal, and of the events of each rule |
| `otel_sink.store.bytes` | gauge | `By` | `otel_sink.signal`, `otel_sink.retention.rule` | The bytes that the store counts for each signal, and for the events of each rule |
| `otel_sink.store.file.size` | gauge | `By` | none | The size of the file, without its write-ahead log |
| `otel_sink.store.deleted` | counter | `{row}` | `otel_sink.signal`, `otel_sink.retention.rule`, `otel_sink.prune.reason` | The rows that the store deleted after it opened, by the reason `age` or `size` |
| `otel_sink.prune.count` | counter | `{prune}` | none | The prunes after the store opened |
| `otel_sink.prune.time` | counter | `s` | none | The sum of the times of the prunes after the store opened |
| `otel_sink.prune.longest` | gauge | `s` | none | The longest prune after the store opened: the longest stop of the intake by a prune |
| `otel_sink.prune.log_start.longest` | gauge | `s` | none | The longest write that started the write-ahead log before a prune. A thread of its own does this write, so the intake goes on. |
| `otel_sink.prune.behind` | gauge | `1` | none | 1 when the last prune stopped at its limits with work left, else 0 |
| `otel_sink.prune.row.cost` | gauge | `s` | `otel_sink.signal`, `otel_sink.retention.rule` | The measured time of the delete of one row of each signal: the work of its triggers and its indexes |
| `otel_sink.checkpoint.worker` | gauge | `1` | none | 1 when only a worker thread does the checkpoints of the write-ahead log, else 0 |
| `otel_sink.checkpoint.notes` | counter | `{note}` | `otel_sink.checkpoint.note` | The notes of the worker of checkpoints after the store opened: `behind`, `caught-up`, `slow` or `fault` |
| `otel_sink.checkpoint.behind` | gauge | `{page}` | none | The pages of the write-ahead log that wait for a copy into the file. It has no value on a SQLite with no checkpoint mode `NOOP` (3.51.0). |
| `otel_sink.prune.holds` | counter | `{hold}` | `otel_sink.prune.hold.end` | The holds of the prunes for the worker of checkpoints, by their end: `none`, `caught-up`, `fault`, `limit` or `abort` |
| `otel_sink.prune.hold.time` | counter | `s` | none | The sum of the times of the holds of the prunes |
| `otel_sink.shape.losses` | gauge | `{measure}` | none | The measures of the shape that fail the gate in the record of the daily checks: the state `loss`, and each quiet measure of a service that stopped its traces |
| `otel_sink.shape.retired` | gauge | `{service}` | none | The retired services that the gate of the shape skips. Refer to [Retire a service](#retire-a-service). |
| `otel_sink.shape.age` | gauge | `s` | none | The time from the end of the window of the newest daily check. It has no value before the first check. |
| `otel_sink.coverage.breaks` | gauge | `{floor}` | none | The floors of the coverage that do not hold in the newest check |
| `otel_sink.coverage.share` | gauge | `1` | `otel_sink.coverage.service`, `otel_sink.coverage.signal`, `otel_sink.coverage.key` | The share of the records with the key of each floor. A service with no record has no value. |
| `otel_sink.coverage.age` | gauge | `s` | none | The time from the newest check of the coverage |
| `otel_sink.cardinality.overruns` | gauge | `{metric}` | none | The metrics with more series than their budget in the newest check of the coverage |
| `otel_sink.limit.breaks` | gauge | `{limit}` | none | The limits of the telemetry that do not hold in the newest check of the coverage. Refer to [The limits of the telemetry](#the-limits-of-the-telemetry). |
| `otel_sink.receive.lag` | gauge | `s` | `otel_sink.receive.service`, `otel_sink.signal` | The time from the end of the newest record of the newest export to its arrival. A negative lag tells that the clock of the sender is ahead. |
| `otel_sink.receive.longest` | gauge | `s` | `otel_sink.receive.service`, `otel_sink.signal` | The longest lag of an export after the start of the sink. The two metrics of the lag cover the first 200 services. |
| `otel_sink.alert.instances` | gauge | `{instance}` | `otel_sink.alert.state` | The instances of the alert rules in each state: `normal`, `pending`, `alerting`, `recovering`, `nodata` or `error`. Refer to [The telemetry of the rules](#the-telemetry-of-the-rules). |
| `otel_sink.alert.evaluations` | counter | `{evaluation}` | `otel_sink.alert.outcome` | The evaluations of the alert rules after the start, by outcome: `ok`, `error`, `timeout` or `skipped` |
| `otel_sink.alert.notifications` | counter | `{notification}` | `otel_sink.alert.operation` | The notices of the alert rules after the start, by operation: `alert`, `update`, `cancel`, `silenced` or `failed` |
| `http.server.request.duration` | histogram | `s` | `http.request.method`, `http.route`, `url.scheme`, `http.response.status_code`, `error.type` | The duration of each request. `GET /api/metrics` does not give it: it goes to the meter provider of the program. |
| `otel_sink.supervisor.starts` | counter | `{start}` | `otel_sink.start.outcome` | The starts of the sink: `ready` or `failed`. Only the meter provider of the supervisor gets it. |

The attribute `otel_sink.signal` is `spans`, `logs`, `points`, `profiles`, `events` or `metrics`. The metrics of the intake have no `events` and no `metrics`. The value `events` is the events of one event rule, and `metrics` is the points of one metric rule. These two have the attribute `otel_sink.retention.rule` with the pattern of their rule. The value `points` counts only the points with no metric rule. A failed read of the store adds 1 to `errors` and gives no readings of the store.

## The telemetry of a request

Each query and each write of the API is one SERVER span with the name of its route, for example `GET /api/logs`. The receiver of the exports (`/v1/`) makes no span, because a span for each export of a span has no end.

- **The trace.** The span continues the trace of the `traceparent` header of the caller. Thus the trace of a page also has the queries of the store that the page started.
- **The baggage.** The sink drops the baggage of a request, because a stranger can write it. The option `trustBaggage` of `declare` gets the request and tells if its baggage is trusted. The context keys of a trusted caller (for example `request.id` and `enduser.id`) then go on each span and each log record of the request.
- **The attributes.** The span has `http.request.method`, `http.route`, `url.path`, `url.scheme` and `http.response.status_code`. The query text of the URL is not on the span. A failure (a status of 500 or more) also has `error.type` and the status ERROR.
- **The duration.** The histogram `http.server.request.duration` has the duration of each request in seconds, by route, method and status. It goes to the meter provider of the program.
- **The gate.** The test `context-gate.test.ts` sends each context key through HTTP to the sink. It fails when a span or a log record loses the key, and when a metric point has it.
- **The gate of the routes.** The test `route-telemetry.test.ts` has one case for each route of the entry `/routes`. It fails when a route has no case, no SERVER span in the trace of its caller, no duration, or a read of the store with no CLIENT span.

## The telemetry of the workers

The prune, the check of the shape, the check of the coverage and the alert rules are workers of the runner. The runner gives each round of a worker its telemetry.

- **The trace.** Each round is one span in a new trace, for example `retention round`, with a link to the start of the sink. The deletes of a prune are child spans of their round. The check of the shape and the check of the coverage have a trace of their own, with a link to their round.
- **The metrics.** `loop.rounds`, `loop.failures`, `loop.lateness` and `loop.round.duration` have the name of the worker in `loop.name`. A round that fails also has `error.type`. The registry `semconv/model/service.yaml` has each name.
- **The checkpoints.** A prune pauses the worker of checkpoints, and a prune with work left then asks it for a round. Each request is one span in the trace of the prune: `checkpoint pause` or `checkpoint round`. The copy of the file is the child span `checkpoint round file`. Each request also gives a log record and a point of the histogram `sqlite.checkpoint.request.duration` in seconds. The registry `semconv/model/sqlite.yaml` has each name.
- **The rounds of a hold.** When a reader stops the copy, the prune asks for more rounds. The wait between two rounds starts at 5 ms and doubles up to 100 ms. Thus a hold of 1 second gives 15 rounds or fewer.
- **The faults of the checkpoints.** A request that fails has the status ERROR, and `error.type` is the kind of the fault. A round of the timer of the worker gives none of these signals. The metric `otel_sink.checkpoint.notes` counts the notes of each round. A `slow` note is a copy of 5 seconds or more, and a sequence of equal faults gives one `fault` note.
- **The gate.** The test `worker-rounds.test.ts` starts a sink. It fails when a delete of a prune is not in the trace of its round, and when a worker has no point of `loop.rounds`. The test `checkpoint-telemetry.test.ts` fails when a round or a pause gives no span.

## Events

An event is a log record with an event name (the field `eventName` of OTLP), for example `alerts.uptime.flip`.

- **The name.** The parameter `name` is one event name, or a prefix with a last `*`, for example `alerts.uptime.*`. A query without `name` gets 400.
- **The last value of each key.** With `distinct=<attribute key>`, the result has only the newest event of each event name and each value of that attribute. For example, `GET /api/events?name=alerts.uptime.flip&distinct=alerts.check` gives the last state of each check.
- **The largest numbers.** With `order=<attribute key>`, the events with the largest numbers of that attribute come first. For example, `GET /api/events?name=lag.*&order=duration_ms&limit=20` gives the 20 longest tasks. Each event has its number in `rank`, and an event with no number at the key is not in the result. An older sink gives no `rank`: there the order is the order of the time.
- **In the other queries.** The errors and the logs of a trace include the events. Each log record of a result has its `eventName`, or `null`.

## Events of the charts

A chart shows the events of its range (the annotations of Grafana): deploys, restarts, CI runs, releases and alerts, as marks and regions, and the notes of persons. An event of a chart is an event record of the logs (a log record with an event name), or a note.

`GET /api/chart-events` gives `{ annotations, kinds, truncated }`. It takes the parameters of the other queries, and these:

- `name`: the patterns of the event names, with a comma between two patterns. Each pattern is one name, or a prefix with a last `*`. The default is each event name.
- `service`: the events of that service, and the alerts about it. The sink writes an alert record with its own service, so the filter also reads the label `service` of the alert.
- `notes=false`: no notes. A note has no service, so the filter `service` does not remove it.
- `tags`, with a comma between two tags: only the events with each tag. With `matchAny=true`, only the events with one of the tags.

Each annotation has its `kind` (the event name, or `note`), `timeMs`, `timeEndMs` (the end of a region, or null for a mark), `text`, `tags`, `service`, `url`, `traceId`, `spanId` and `login` (the person who wrote a note). `kinds` gives the count of each kind of the window, also past the limit. It has at most 100 kinds of event records (the largest counts), and the notes. A page shows a filter of the kinds with it.

A producer of an event record can give these attributes:

| Attribute | Use |
| --- | --- |
| `annotation.time_end` | The end of a region, in milliseconds since the epoch. With no end, the event is a mark. |
| `annotation.tags` | The tags of the event: a list of texts, or one text with a comma between two tags |
| `annotation.url`, `url.full`, `cicd.pipeline.run.url.full` | The link of the event, in this order. Only an `http` or `https` URL is a link. |

### The annotations API of Grafana

The sink also gives the events in the shape of the [annotations API of Grafana](https://grafana.com/docs/grafana/latest/developers/http_api/annotations/). A client of that API, for example a JSON data source of Grafana, reads them with no change.

| Route | Result |
| --- | --- |
| `GET /api/annotations` | The events of `from` to `to` (milliseconds), at most `limit` (100 by default, 1000 at most), with `tags` and `matchAny`. `type=alert` gives only the records of the alert rules (`otel_sink.alert.state` and `otel_sink.alert.notification`), with the states of the instance in `newState` and `prevState`. An event record has the id 0, and `data` has its kind, service, link and trace. |
| `POST /api/annotations` | A new note from `time`, `timeEnd`, `text` and `tags`. The answer has its `id`. |
| `PUT /api/annotations/<id>` | A change of each field of a note. The author of the note does not change. |
| `PATCH /api/annotations/<id>` | A change of the fields of a note that the body gives |
| `DELETE /api/annotations/<id>` | The delete of a note |

- Each write goes through the request hook `noteWriter` of the sink options. The hook gets the request and the action (`add`, `change` or `delete`). It gives the principal of the request, or null. A null gets 403. With no hook, the sink refuses each write of a note.
- The login of a note is the id of the principal of the hook. The sink ignores a `login` in the body.
- A write takes only a JSON body with the type `application/json`. Thus a page of another origin cannot write a note without the preflight of CORS, and the sink answers no preflight.
- Only a note takes a change. A change of the id 0 gets 404.
- The retention rules do not apply to the notes. The sink keeps at most 100000 notes.
- Each read and each write is a span with the names of the semantic conventions of databases: `SELECT annotations`, `INSERT notes`, `UPDATE notes` or `DELETE notes`. The span of the request has the action in `otel_sink.annotation.action` and the id of the principal in `enduser.id`.

### The writers of the notes

The command `otel-sink` reads its writers from the file of `SINK_NOTES` (`NoteWritersConfig`). Without the file, the sink refuses each write of a note.

```json
{
  "writers": [
    { "id": "ana", "tokenSha256": "<64 hexadecimal digits>" },
    { "id": "deploy-bot", "tokenSha256": "<64 hexadecimal digits>", "actions": ["add"] }
  ]
}
```

- `id` is the id of the principal, and the login of each note that it adds. Two entries can have one id, so you can change a token with no gap.
- `tokenSha256` is the SHA-256 of the token. The file never has the token. The sink refuses to start with a file that has a `token`.
- `actions` is a list of `add`, `change` and `delete`. The default is each action.

This command makes a random token and its hash:

```sh
node -e 'const c = require("node:crypto"); const t = c.randomBytes(32).toString("base64url"); console.log(t, c.createHash("sha256").update(t).digest("hex"))'
```

A request gives the token in the header `authorization: Bearer <token>`. Another request gets 403. The span of a refused request has the cause in `otel_sink.annotation.refusal`: `no_token`, `unknown_token` or `action`. The reply does not have the cause.

A program that uses the package gets the same hook from `tokenNoteWriter(config)` for the option `noteWriter`.

## LogQL

`GET /api/logql?query=<LogQL>` runs a query in a subset of [LogQL](https://grafana.com/docs/loki/latest/query/), the language of Loki. The sink compiles each query to one SQLite query over the logs and the events. The parameters `since`, `until`, `limit` and `service` are the same as in the other queries. `step` gives the time between two points of a metric query, in milliseconds. The default step gives approximately 100 points in the window.

A log query gives the records of the window, the newest first, in the shape of `GET /api/logs`. With `pages=true`, the answer also has `total` (the count of all the matching records) and `next`. To get the next page, send `cursor=<next>` with the same query. `next` is null on the last page. The count reads each record of the window, so ask for it only in a view. A metric query gives at most `limit` series, with a point at each step.

```ts
type LogqlAnswer =
  | { kind: "logs"; records: LogView[]; total?: number; next?: string | null }
  | { kind: "series"; stepMs: number; truncated: boolean; series: { labels: Record<string, string>; points: { timeMs: number; value: number }[] }[] };
```

The sink supports these parts of LogQL:

- **Stream selectors** with `=`, `!=`, `=~` and `!~`. The label `service` (or `service_name`) reads the service. Each other label reads an attribute of the record. A label name cannot contain `.`, thus `http_route` also reads the attribute `http.route`.
- **Line filters** on the body: `|=`, `!=`, `|~` and `!~`.
- **Parsers** `| json` (the keys at the top level of a JSON body) and `| logfmt`, then **label filters** on the labels. A filter compares text (`=`, `!=`, `=~`, `!~`) or numbers (`==`, `!=`, `>`, `>=`, `<`, `<=`). Use `and`, `or`, `,` and parentheses to join filters.
- **Range functions** `count_over_time`, `rate` and `bytes_over_time`, with a range from 1 ms to 30 days.
- **Aggregations** `sum`, `avg` and `max`, with an optional `by (...)`.

The sink refuses other parts of LogQL with 400. For example, it refuses `line_format`, `unwrap`, `offset`, `without`, `topk` and operators between two queries. A query that is not valid LogQL also gets 400. The answer has the `problems` and the `position` of the problem in the query, from 0.

A regular expression uses the syntax of RE2, as in Loki. The sink runs it with the RE2 engine of `re2js`, in linear time, thus a hostile pattern cannot stop the process. A pattern has at most 256 characters.

For example, `GET /api/logql?query=sum by (level) (count_over_time({service="api"} | json | status >= 500 [5m]))` gives the count of failed requests of each level in each 5 minutes.

## PromQL

`GET /api/promql?query=<PromQL>` runs a query in a subset of [PromQL](https://prometheus.io/docs/prometheus/latest/querying/basics/), the language of Prometheus. The sink compiles each query to one SQLite query over the metric points. The parameters `since`, `until`, `limit`, `service` and `step` are the same as in a LogQL metric query. With `time=<milliseconds>`, the query is an instant query: each series has one point at that time, and `stepMs` is 0.

The answer has the shape of a LogQL metric query: `{ kind: "series", stepMs, truncated, series }`. The series are in the order of the text of their labels. A point that is not a finite number is not in the answer. For example, a division by 0 gives no point.

The sink reads the points as series of Prometheus:

- **The labels.** Each series has the labels `__name__` and `service`, and a label for each attribute. In a label name, each character that is not a letter, a digit or `_` becomes `_`. For example, the attribute `http.route` gives the label `http_route`.
- **The labels of the resource.** Without a setting, two computers that run the same service have one series. An instant selector then gives the newest point of the two, and `rate` sees false resets. With `SINK_RESOURCE_LABELS=host.name`, each series also has the label `host_name` from its resource, so each computer has its own series. An attribute of a point wins over a label of the resource with the same name. The list has at most 10 attributes. It also works for the points that are in the store before the setting, because the store keeps the resource of each point. A point with no resource in the store gets no such label.
- **The metric name.** In a name of a query, `_` also matches `.`. Thus `http_server_duration` reads the metric `http.server.duration`. The label `__name__` has the name of the store.
- **A histogram.** A histogram point gives three series: `<name>_count`, `<name>_sum` and `<name>_bucket`. A bucket series has the label `le` with its upper bound, and its value is the count of the values up to that bound. The last bucket has `le="+Inf"`.

The sink supports these parts of PromQL:

- **Selectors** with `=`, `!=`, `=~` and `!~` on the metric name, the service and the attributes. An instant selector gives the newest point of each series in the last 5 minutes before each step.
- **Range functions** `rate`, `irate` and `increase`, with a range from 1 ms to 30 days. The range is the time after `t - range`, up to `t`. A drop of a value is a reset of the counter. `rate` and `increase` extrapolate to the ends of the range, as Prometheus does. A counter was 0 at the start time that its sender gives, thus the first value of a new series counts.
- **Aggregations** `sum`, `avg`, `min`, `max` and `count`, with an optional `by (...)` or `without (...)`.
- **`histogram_quantile(q, buckets)`** over the bucket series, for example `histogram_quantile(0.9, sum by (le) (rate(latency_bucket[5m])))`. `q` is a number from 0 to 1.
- **Operators** between two vectors, a vector and a number, or two numbers: `+`, `-`, `*`, `/`, `%`, `^`, and the comparisons. A comparison keeps the points that it is true for. With `bool`, it gives 1 or 0. A comparison of two numbers needs `bool`.
- **The match of two vectors.** Two series make a pair when all their labels except the name are equal. `on (...)` and `ignoring (...)` select the labels, and `group_left (...)` or `group_right (...)` lets one side have many series. For example, `1 - sum(increase(errors[3d])) / (sum(increase(requests[3d])) * 0.05)` gives the rest of an error budget of 5 %. A series with no pair gives no point.
- **`and`, `or` and `unless`** between two vectors, with `on` or `ignoring`. **`vector(n)`** gives a number as a series with no labels, for example `sum(increase(errors[3d])) or vector(0)`.
- **`offset`** on a selector, for example `rate(requests[5m] offset 1h)`.

The sink refuses other parts of PromQL with 400. For example, it refuses `topk`, `quantile`, `@`, subqueries and other functions. A query that is not valid PromQL also gets 400. An operation gets 400 when a key has more than one series on a side that must have one. The answer has the `problems` and the `position` of the problem in the query, from 0. A regular expression uses the syntax of RE2, as in Prometheus, and the sink runs it with `re2js`.

Each query is one client span `promql points` with the names of the semantic conventions of databases. The span has the count of the series and the points, the step and `truncated`. With `SINK_RESOURCE_LABELS`, it also has the list in `otel_sink.promql.resource_labels`. For a refused query, the span has the status ERROR, the attribute `error.type` and the position of the problem in `otel_sink.promql.error_position`.

The store keeps the start time of each cumulative counter and histogram (`startTimeUnixNano` of OTLP). When that time is in the range, `rate`, `irate` and `increase` read a value of 0 there. Prometheus does the same with a created timestamp. For example, three runs of a program that each count one failure and stop give an increase of 3. A series that has a point at its start time gets no such 0. An observable counter of the SDK starts with its first reading. A point with no start time, and a point from before version 0.7.5, also gets none.

The store does not keep the temporality of a sum. Thus `rate`, `irate` and `increase` think that each sum is cumulative. When a service sends deltas, use the values of the points.

The route has no cut for guests. Each series of each service is in the answer. A consumer that shows the answer to a guest must remove the series of hidden services.


### Exemplars

`GET /api/exemplars?query=<PromQL>` gives the exemplars of the series that a PromQL query reads. An exemplar is a sample measurement of a metric point, with the trace and the span that were active at the measurement. A chart shows each one as a mark at its time and value, and a click on the mark opens its trace.

- **The answer.** It is `{ kind: "exemplars", truncated, series }`. Each series has its `labels` and its `exemplars`: `timeMs`, `value`, `traceId`, `spanId` and `attributes`.
- **The selectors.** The sink reads each selector of the query, also inside a function or an aggregation. It ignores the step, the ranges and the offsets, as the `query_exemplars` API of Prometheus does.
- **A histogram.** An exemplar of a histogram point is on the bucket series of its value. That bucket has the smallest bound that is not less than the value, else `le="+Inf"`. The `_count` and `_sum` series have the same exemplars.
- **The window.** An exemplar has its time from `since` to `until`. The sink reads the points up to 5 minutes after `until`, because a point comes after its exemplars.
- **The limits.** The answer has at most `limit` series and 10000 exemplars (`MAX_EXEMPLARS`). With more, `truncated` is true. A query that `/api/promql` refuses gets the same 400 with the same position.

## TraceQL

`GET /api/traceql?query=<TraceQL>` runs a query in a subset of [TraceQL](https://grafana.com/docs/tempo/latest/traceql/), the language of Tempo. The grammar of Grafana (`@grafana/lezer-traceql`) parses the query. The sink compiles it to a plan, and a pure function runs the plan on the spans of each trace.

The parameters `since`, `until`, `limit` and `service` select the traces, as in `GET /api/traces`. A trace is in the answer when its span set is not empty and has a span in the window. The span set of a trace is the result of the query on all the spans of the trace. Two more parameters change the answer:

- `spans`: the most spans of the span set of each trace in the answer, from 1 to 100. The default is 3.
- `hidden`: the services that the reader must not see. Give a list with a comma between two names, or give `hidden` more than one time.

The answer is `{ traces, scannedSpans, scannedTraces, complete }`. Each trace has the fields of a trace of `GET /api/traces`, and also these fields:

- `matched`: the count of the spans of its span set.
- `spanSet`: the first spans of the span set, in the order of their start. Each span has `selected`, the value of each field of `select`.
- `partial`: true when the trace has more than 5000 spans. The query read only the first 5000 spans.

The sink supports these parts of TraceQL:

- **Span sets** `{ }` with the conditions `=`, `!=`, `>`, `>=`, `<`, `<=`, `=~` and `!~`, and `&&`, `||`, `!` and parentheses.
- **Fields**: `name`, `status`, `kind`, `duration`, `statusMessage`, the attributes of the span (`span.`), of its resource (`resource.`) and of the two (`.`). `resource.service.name` is the service.
- **Values**: strings, numbers, `true` and `false`, durations such as `250ms`, `nil`, the statuses `unset`, `ok` and `error`, and the kinds such as `server`.
- **Operators between span sets**: `&&`, `||`, `>` (child), and the pipeline `|`.
- **`select(...)`** of fields, after a pipeline.

In a span set, `!` and `-` apply to the next operand, and a comparison comes before `&&` and `||`. Thus `.a && !.b || .c` is `(.a && (!.b)) || .c`. Put a comparison after `!` in parentheses: `!(name = "a")`. The sink refuses `!name = "a"`.

As in Tempo, `&&` and `||` have one precedence and group from the left, in a span set and between span sets. Thus `.a || .b && .c` is `(.a || .b) && .c`, and `{ .a } || { .b } && { .c }` is `({ .a } || { .b }) && { .c }`. Use parentheses for a different order. `>` comes before `&&` and `||`, and the pipeline `|` comes after them.

A condition with a missing field, or with a value of a different type, is false. This rule also applies to `!=`. `= nil` is true for a missing attribute. `=~` and `!~` match the whole text with the syntax of RE2.

The sink refuses other parts of TraceQL with 400: for example `>>`, `~`, aggregates such as `count()`, `trace:` and `event:` fields, and other functions. A query that is not valid TraceQL also gets 400. The answer has the `problems` and the `position` of the problem in the query, from 0.

The access rule is an input of the query. The spans of the services of `hidden` are not in the store for the query. A hidden span matches no condition, is the parent of no span, and is not in the counts of a trace. A trace with only hidden spans is not in the answer.

One query reads at most 100000 span rows and examines at most 2000 traces. When a limit stops the walk before the end of the window, `complete` is false.

## Grafana

The sink also answers the query APIs of Loki, Prometheus and Tempo. Thus a Grafana server with no change reads the sink as three data sources, and Explore shows its logs, its series and its traces. The URL of each data source is the URL of the sink, for example `http://127.0.0.1:4318`. The file `test/grafana/provisioning/datasources/sink.yaml` is an example of the three data sources. The sink does not start Grafana. Start Grafana only when you need it.

The routes run the LogQL, PromQL and TraceQL subsets of the sections above. A query out of a subset gets 400 with the position of the problem.

- **Loki**: `GET /loki/api/v1/query_range`, `/query`, `/labels` and `/label/{name}/values`. A log query gives `streams`, and a metric query gives a `matrix`. The labels of a stream are `service`, the attributes of the record, and its `trace_id` and `span_id`. Thus a derived field of the data source on the label `trace_id` links each log record to its trace, and the filter `| trace_id="<id>"` gives the records of one trace. The sink refuses a log query at one time, as Loki does.
- **Prometheus**: `GET` or `POST` (with a form body) `/api/v1/query`, `/query_range`, `/labels`, `/series` and `/query_exemplars`, and `GET /api/v1/label/{name}/values`. A range query gives a `matrix`, and an instant query gives a `vector`. The values of `__name__` are the metric names with `_` in place of each `.`.
- **Tempo**: `GET /api/traces/{id}` and `/api/v2/traces/{id}` give a trace as protobuf with `Accept: application/protobuf`, and else as OTLP JSON. `GET /api/search?q=<TraceQL>` gives the traces of a query. `/api/search/tags`, `/api/v2/search/tags` and the routes of the tag values give the attribute keys and values of the spans and of their resources.

A range query gives at most 1000 points for each series. When the `step` gives more points, the sink uses a larger step and adds a warning to the answer. The sink answers the health checks of Grafana: `vector(1)+vector(1)` for Loki, `1+1` for Prometheus and `GET /api/echo` for Tempo.

`GET` or `POST /api/v1/query_exemplars` gives the exemplars of a query, as [Exemplars](#exemplars) tells. Each exemplar has the labels `trace_id` and `span_id`. The example data source of Prometheus links `trace_id` to the traces data source, thus a mark on a chart of Grafana opens its trace. The sink has no metric metadata. Thus `/api/v1/metadata` gives empty data. `/labels` and `/label/{name}/values` of Prometheus do not apply `match[]`.

## SLOs and error budgets

A service level objective (SLO) is data (`Slo`): an `id`, a `service`, an `objective` (for example 0.999), a rolling window (`windowMs`) and an indicator. The indicator gives the bad part of a window and the measured part:

- **`flips`.** The flips of a check, as events. Each flip gives the state of the check from its time. The bad part is the time in the down state, in milliseconds. The state at the start of the window is the state of the last flip before it. When the store has no flip before the window, the measure starts at the first flip, and `complete` is false.

  The same flip from two copies counts once.

  A service can lose a flip, for example a flip from before its export started. The last state then holds until the next record. To limit that error, give the indicator `maxGapMs`: the longest time that one record gives the state. After it, the time is no data: it is not bad time, and it is not in the measured part. A service that sends its state at each read keeps its state fresh with records that change nothing. Give it a limit of approximately 2 reads.
- **`spans`.** The spans of the service. The bad part is the count of the spans with the status error.

`GET /api/slo` gives a `BudgetView` for each SLO. The budget of a window is the bad share that the objective permits: `1 - objective`. The field `spent` is the bad share of the window divided by the budget, so a value above 1 is a broken SLO. The field `burn` gives the same ratio for the last 5 min, 30 min, 1 h and 6 h. A burn rate of 1 spends the budget in exactly one window.

- **A fast burn** (`fastBurn`) is a burn rate of 14.4 or more on the 1 h window and on the 5 min window.
- **A slow burn** (`slowBurn`) is a burn rate of 6 or more on the 6 h window and on the 30 min window.

`sloCrossings(state, budgets, timeMs)` turns the answers of `GET /api/slo` into crossings, one tick at a time. An alert starts when the burn rates of both of its windows are at the threshold or above. It stops when one of them is below the threshold times `1 - hysteresis` (default 0.1), so a burn rate near the threshold gives no train of crossings. The same answer two times gives no second crossing. Each crossing carries its evidence: the query (the SLO and the alert), the direction, the value, the threshold, the burn rate of each window and the objective.

A reader with a loop keeps the `state` between ticks, and writes each crossing as one event. The sink does not run this function. Its own loop is an [alert rule](#alert-rules) with the language `slo`.

A service can also report its own share. Give the SLO the field `reported`: the `event` of the reports, the attributes that select them (`where`) and the attribute of the good `share`. The answer then has `reported`: the newest report in the window, and the share that the sink measures for the window that ends at the time of the report. The field `difference` is the absolute difference of the two shares.

A large difference shows an error in one of the two calculations, for example a lost flip. The start of that window is older than the window of the budget. Thus keep the flips longer than the window, by the time between two reports.

```json
"reported": {
  "event": "alerts.uptime.window",
  "where": [
    { "key": "alerts.check", "value": "joint" },
    { "key": "alerts.uptime.window", "value": "7d" }
  ],
  "share": "alerts.uptime.share"
}
```

The window of an SLO must fit in the age of its records in the store. For flips, add an event rule that keeps them for the window. The service does not start with an SLO that has problems, and `sloProblems` gives those problems. The file of `SINK_SLO` gives the list as JSON:

```json
[
  {
    "id": "alerts-joint",
    "service": "alerts-runtime",
    "objective": 0.999,
    "windowMs": 604800000,
    "indicator": {
      "kind": "flips",
      "event": "alerts.uptime.flip",
      "subject": { "key": "alerts.check", "value": "joint" },
      "state": { "key": "alerts.uptime.state", "up": "up" }
    }
  }
]
```

## Alert rules

An alert rule is data (`AlertRule`): a saved query of the sink with a threshold. The file of `SINK_ALERTS` gives the rules, the contact points, the policy tree and the silences as JSON (`AlertingConfig`). The worker `alerting` evaluates each rule each minute (`alertEverySeconds`).

- **The query.** A PromQL query, a LogQL metric query, or a measure of the SLOs. Each evaluation of PromQL or LogQL reads the window `rangeMs` (5 min by default) up to the time of the evaluation, with the step `stepMs` (1 min by default).
- **The reducer.** `reduce` gives one value for each series: `last` (the default), `min`, `max`, `mean`, `sum` or `count`.
- **The condition.** `condition` compares the value with a threshold: `>`, `>=`, `<`, `<=`, `==` or `!=`.
- **The pending time.** `pendingMs` is the time that the condition must hold before the instance fires. `keepFiringMs` keeps an instance firing after the condition stops.

Each series of the answer is one instance of the rule. Its labels are the labels of the series, the labels of the rule and `alertname`. The states of an instance are `normal`, `pending`, `alerting`, `recovering`, `nodata` and `error`. A query with no series gives the state of `noData`. A query that cannot run gives the state of `onError`. The window of a query (`rangeMs`) is 12 hours at most, and its step gives 1000 points at most.

The states `alerting`, `recovering`, `nodata` and `error` send notices. As in Grafana, a rule with no data sends a notice by default. To stop it, give the rule `noData: "normal"` or `noData: "keep"`.

Each change of a state is a log record with the event name `otel_sink.alert.state`. Thus `GET /api/events?name=otel_sink.alert.*` gives the state history, and a chart can show it as events. After a restart, the worker reads the newest state of each instance from these records. Thus a firing instance does not send its alert again, and a notice that failed before the restart goes again.

When the store takes no write, the worker keeps the records of the states and of the notices in memory, at most 10,000 records. The next tick writes them first, so the state history has no hole.

The policy tree (`NotificationPolicy`) sends the notices of an instance to contact points. A notice goes to the first child whose matchers select the labels of the instance. With `continue`, it also goes to the next children. With no such child, it goes to the contact point of the node. A firing instance sends an `alert`, then an `update` after each `repeatIntervalMs` (4 h by default), and a `cancel` at its end.

A notice has the values of CAP 1.2, in lower case: the message type, the severity of the rule, the urgency, the event and the headline. Each notice is a log record with the event name `otel_sink.alert.notification`, and the option `onNotification` gets it. A contact point has a kind (for example `ntfy`) and settings with no secret.

A silence stops the notices of the instances that all its matchers select, from `startsMs` to `endsMs`. It does not stop the state history. When a silence ends and the instance still fires, the instance sends its alert. The config gives silences, and a person [adds them at run time](#silences-at-run-time).

The service does not start with a config that has problems, and `alertingProblems` gives those problems.

The time limits keep the loop going (the option `alertLimits`):

- `ruleTimeoutMs` (10 s): a rule whose evaluation takes longer gets the outcome `timeout` and the state of `onError`. The query is synchronous, so the limit acts after the query.
- `tickBudgetMs` (30 s): when a tick passes it, the tick skips the next rules. The next tick starts with the first skipped rule, so each rule gets its turn.
- `deliveryTimeoutMs` (10 s): a delivery that takes longer fails, and its signal aborts. The next notices of that contact point in the same tick fail with no call. The other contact points go on in parallel.

The restore after a restart reads all the instances, page after page. A failure of a tick is a log record of severity ERROR with the trace of the span `otel_sink.alert.tick`, through `@mark1russell7/otel-ts/log`. The option `onAlertError` replaces that log.

```json
{
  "rules": [
    {
      "id": "queue-deep",
      "title": "The queue is deep",
      "query": { "language": "promql", "text": "max(queue_depth{service=\"api\"})" },
      "condition": { "op": ">", "threshold": 100 },
      "pendingMs": 300000,
      "labels": { "team": "core" },
      "severity": "severe"
    }
  ],
  "contactPoints": [{ "name": "phone", "kind": "ntfy", "settings": { "topic": "sink-alerts" } }],
  "policy": { "contactPoint": "phone", "repeatIntervalMs": 14400000 },
  "silences": []
}
```

### The delivery of the notices

The sink itself sends nothing on the network. A function of the host sends each notice:

- **A program** gives the function in the option `onNotification`. It gets the notice and a context: `contactPoint` (the name, the kind and the settings) and `signal`, which aborts at the time limit.
- **The command** reads the function from the module of `SINK_ALERT_DELIVERY`: the absolute path of a file, or the name of a package next to the sink. The function is the default export of the module. The sink does not start when the module has no such function. The entry `@procedures/notify/alert-delivery` is such a module: it sends a notice through ntfy, Pushover or email.
- **Another service** reads the events of the name `otel_sink.alert.notification` with `GET /api/events`.

The event of a notice has its result in `otel_sink.alert.delivery`: `sent`, `failed` with the cause in `otel_sink.alert.error`, or `none` when the sink has no function.

A notice that failed goes again at a later tick. The first wait is 30 s, and each next wait is two times longer, up to the `repeatIntervalMs` of the contact point. The notice of an end goes 8 times at most. Each try has its own event.

The delivery is at least once. A contact point that takes a notice and does not answer in the time limit gets the notice again. The fields `instance` and `cap.msgType` of the notice tell the contact point that it knows the notice.

```js
// alert-delivery.mjs
export default async (notice, { contactPoint, signal }) => {
  const answer = await fetch(contactPoint.settings.url, { method: "POST", signal, headers: { "content-type": "application/json" }, body: JSON.stringify(notice) });
  if (!answer.ok) throw new Error(`the contact point answered ${answer.status}`);
};
```

### Silences at run time

A person adds a silence with no change of the config and no restart. The next evaluation of the rules reads it.

| Route | What it does |
| --- | --- |
| `POST /api/alerts/silences` | A new silence from `matchers`, `startsMs` (the time of the write by default), `endsMs` and `comment`. The answer is the silence with its `id`, `createdBy` and `createdMs`. |
| `DELETE /api/alerts/silences/<id>` | The end of a silence at the time of the write. The sink keeps its record. |

```sh
curl -X POST http://127.0.0.1:4318/api/alerts/silences -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{ "matchers": [{ "label": "service", "op": "=", "value": "api" }], "endsMs": 1800000000000, "comment": "the move of the database" }'
```

- Each write goes through the request hook `silenceWriter` of the sink options, with the action `add` or `end`. The hook gives the principal of the request, or null. A null gets 403. With no hook, the sink refuses each write of a silence.
- The command reads its writers from the file of `SINK_SILENCES`. The file has the format of [the writers of the notes](#the-writers-of-the-notes), with the actions `add` and `end`. A program gets the same hook from `tokenSilenceWriter(config)`.
- A silence has 1 to 32 matchers and a time of 366 days at most. The end is after the time of the write. Another body gets 400 with its `problems`.
- A sink with no alert rule, or with 1000 silences that did not end, gives 409.
- A silence of the config has no author, and only a change of the config ends it.
- `GET /api/alerts` gives the silences of the config and of the store. A silence of the store stays in the answer for 7 days after its end. The sink removes it 30 days after its end.
- Each write is a span `INSERT silences` or `UPDATE silences`. The span of the request has the action in `otel_sink.silence.action`, the principal in `enduser.id` and the cause of a refusal in `otel_sink.silence.refusal`.

### Alerts on an error budget

A rule with the language `slo` reads the [error budgets](#slos-and-error-budgets) of the SLOs of the sink. Each SLO with a value is one instance, with the labels `slo` and `service`. The text of the query is one measure:

- `burn.fast`: the smaller burn rate of the 1 h window and the 5 min window. The threshold of a fast burn is 14.4.
- `burn.slow`: the smaller burn rate of the 6 h window and the 30 min window. The threshold of a slow burn is 6.
- `spent`: the share of the error budget that the window spent. A value above 1 is a broken SLO.
- `difference`: the difference between the share of the sink and the share that the service reports.

An SLO with no measure gives no series. The rule does not use `rangeMs` and `stepMs`. The service does not start with a rule for an unknown measure, or with a rule and no SLO. These rules give an alert for a fast burn and for a slow burn, and a gate on the reported share:

```json
[
  {
    "id": "slo-fast-burn",
    "title": "An error budget burns fast",
    "query": { "language": "slo", "text": "burn.fast" },
    "condition": { "op": ">=", "threshold": 14.4 },
    "pendingMs": 0,
    "keepFiringMs": 300000,
    "noData": "keep",
    "severity": "severe"
  },
  {
    "id": "slo-slow-burn",
    "title": "An error budget burns slowly",
    "query": { "language": "slo", "text": "burn.slow" },
    "condition": { "op": ">=", "threshold": 6 },
    "pendingMs": 0,
    "keepFiringMs": 1800000,
    "noData": "keep"
  },
  {
    "id": "slo-reported-share",
    "title": "The reported share is not the measured share",
    "query": { "language": "slo", "text": "difference" },
    "condition": { "op": ">", "threshold": 0.0005 },
    "pendingMs": 900000,
    "noData": "normal",
    "severity": "minor"
  }
]
```

### Alerts on a floor of the coverage

A rule with the language `coverage` reads the newest check of [the floors of the coverage](#the-floors-of-the-coverage). Thus a sender that drops its context gives a notice, and no program must poll the answer. The text of the query is one measure:

- `break`: 1 for each floor, limit or budget that breaks, and 0 for each one that holds.
- `age`: the seconds since the newest check. A large value shows a check that stopped or fails.

Each series of `break` has the label `part`, with the value `floor`, `limit` or `budget`. A floor also has the labels `service`, `signal`, `key` and `better`. A limit has the label `measure`, and `service` if the limit names one. A budget has the labels `service` and `metric`, each if the budget names one. The WARN log records and the `overruns` of the check name the metrics with too many series.

Before the first check, no measure gives a series:

- For `break`, use `noData: "keep"`, so a restart of the sink does not end an alert.
- For `age`, use `noData: "alerting"` with a `pendingMs` of some minutes. Thus a check that never succeeds gives an alert too.

The rule does not use `rangeMs` and `stepMs`. The service does not start with a rule for an unknown measure, or with a rule and no gate in `SINK_COVERAGE`. These rules give an alert for each break, and for a check that did not run for two hours:

```json
[
  {
    "id": "coverage-break",
    "title": "The telemetry of a service is below its floor",
    "query": { "language": "coverage", "text": "break" },
    "condition": { "op": ">=", "threshold": 1 },
    "pendingMs": 0,
    "noData": "keep"
  },
  {
    "id": "coverage-age",
    "title": "The check of the coverage does not run",
    "query": { "language": "coverage", "text": "age" },
    "condition": { "op": ">=", "threshold": 7200 },
    "pendingMs": 300000,
    "noData": "alerting",
    "severity": "minor"
  }
]
```

### The telemetry of the rules

[The metrics of the sink](#the-metrics-of-the-sink) have the instances of the rules by state, their evaluations by outcome and their notices by operation. The operation `failed` counts the failed deliveries. Each evaluation of a rule is one span `otel_sink.alert.evaluate`.

Each delivery of a notice is one span `otel_sink.alert.deliver`, with the rule, the contact point and the operation. A failed delivery gives the span the status ERROR and the exception. This span is the parent of the spans of the host function, so its requests continue the trace.

## The full record

Each span, log record and metric point keeps the full OTLP record, not only the service name.

- **The resource.** Each read gives `resource`: the attributes of the resource of the record, for example `host.name` and `service.version`. The store keeps each resource one time, in the table `resources`, by the SHA-256 hash of its canonical JSON. Each row has the id of its resource.
- **The scope.** Each read gives `scope`: the name and the version of the instrumentation scope, or null. The table `scopes` keeps each scope one time.
- **The span.** A span also gives `statusMessage`, `events` (each with its time, its name and its attributes) and `links` (each with its trace id, its span id and its attributes).
- **The links into a trace.** The table `span_links` has an index on the linked trace id and span id. Thus `GET /api/trace` gives `linkedBy`, the spans that link to the trace.
- **One read for each page.** A query reads the resources, the scopes and the links of all its rows with one more query for each, not one for each row.
- **The rows from before 0.4.10.** These rows have no resource and no scope: the reads give null, and no events and no links.

## Links between the signals

Logs, metrics, traces and profiles give 12 directed links. `LINKS` holds each link as data: its key, its precision and its state. `linkTarget(link, record)` gives the query of the API that gives the linked records of one record.

- **By trace id** (exact): a log goes to its trace, and a trace goes to its logs, with `GET /api/trace`.
- **By exemplar** (exact): a metric point goes to the trace of its exemplar with the largest value, for example the slowest request. Of equal values, the newest one counts. A point with no exemplar uses its `fallback`: resource and time. The OpenTelemetry SDK for JavaScript records no exemplars yet, thus its points use the fallback.
- **By resource and time** (a window): a span, a log, a metric point or a profile goes to the records of its service in a window. The window starts 60 s (`LINK_WINDOW_MS`) before the record and ends 60 s after it. The default export interval of the metrics is 60 s, so the window holds at least one point.

All 12 links are live: logs and traces by trace id, metrics to traces by exemplar, and nine links by resource and time. The links between traces and profiles have the field `exact`: it names the better key (the span id on each sample) and what that key waits on. For one function, `GET /api/flame/spans` gives the exact spans when the samples have span ids, else the spans by time. A test follows each live link through the API, from a record to its target record.

## The spans of a hot function

`GET /api/flame/spans?name=<function>&file=<path>` gives the spans of a function that was on the CPU. `type`, `unit`, `service` and the window are the same as for `GET /api/flame`. The sink finds the profiles that have a sample of the function. The field `precision` tells how the list links the function to its spans.

- **`exact`.** A sample can have a link to its span. The collector of `@mark1russell7/otel-ts/node/profile` gives it with the option `spans`. The list then has only the spans that ran the function. `total` is the time of the function in each span, and the largest is first. `linked` is the part of the time of the function that has a span id, from 0 to 1. A span that the sink does not have is not in the list.
- **`window`.** With no id on the samples, the list has each span of the same service that overlaps one of these profiles. A span in the list ran at the time of a profile, and the list does not tell that it ran the function. `windowMs` is the length of the longest profile that the list reads, for example 10,000 ms. The span with the longest overlap is first, then the newest one, and `total` is null.
- **The overlap.** `overlapMs` is the time that the span shares with the profiles.
- **The limits.** The list reads the newest 100 profiles of the function (`MAX_FLAME_PROFILES`): `profiles` counts all of them, and `read` counts the ones that the list reads. A span that starts more than 10 minutes before a profile is not in a list by time window (`FLAME_SPAN_LOOKBACK_MS`).

## Coverage of the context keys

`GET /api/coverage` gives the share of the records that carry each context key. The context keys are the keys of `@mark1russell7/otel-ts/context`, for example `enduser.id` and `request.id`. A gate on a live store can read this measure.

The answer has one row for each service and each signal (`spans`, `logs` and `metrics`) with records in the window. The rows are in the order of the services, then of the signals. An empty window gives an empty list.

```ts
type CoverageAnswer = {
  service: string;
  signal: "spans" | "logs" | "metrics";
  /** The count of the records of the service and the signal in the window */
  records: number;
  /** For each key: the count of the records that carry it, and that count divided by `records` */
  keys: { [key: string]: { count: number; share: number } };
}[];
```

For example, `GET /api/coverage?service=api&keys=enduser.id,trace_id` can give this answer:

```json
[
  { "service": "api", "signal": "spans", "records": 400, "keys": { "enduser.id": { "count": 300, "share": 0.75 }, "trace_id": { "count": 400, "share": 1 } } },
  { "service": "api", "signal": "logs", "records": 1000, "keys": { "enduser.id": { "count": 0, "share": 0 }, "trace_id": { "count": 600, "share": 0.6 } } },
  { "service": "api", "signal": "metrics", "records": 90, "keys": { "enduser.id": { "count": 0, "share": 0 } } }
]
```

- **The keys.** The parameter `keys` is a list of keys with commas. The default is the common context keys (`enduser.id`, `session.id`, `request.id` and `record.id`) and `trace_id`. A query takes at most 20 keys. A key cannot contain a double quote, a backslash or a control character.
- **A record carries a key** when its own attributes have the key with a value that is not null. The attributes of the resource do not count, because otel-ts puts the context keys on each span and each log record.
- **The trace id.** The key `trace_id` is the trace id of the record, not an attribute. Each span has one. A log record has one when its sender made it in a span. A metric point has no trace id of its own (only its exemplars have one), thus a row of the metrics has no entry for `trace_id`.
- **The metrics.** A context key of high cardinality must not be an attribute of a metric point. Thus the correct share of such a key on the metrics is 0.
- **The logs.** The rows of the logs include the events of the event rules.
- **The limit.** The parameter `limit` is the most services of each signal, in the order of their names.
- **The cost.** SQLite counts the records, with one query for each signal. Each query reads the rows of the window through an index on the time. The events have no such index, thus the query of the logs reads each event. The time of a query grows with the count of the records in the window.

### The floors of the coverage

A floor is the least share of the records of a service and a signal that carry a key. The sink checks the floors each hour, so a service that drops its context is a break that a gate can read. The file of `SINK_COVERAGE` gives the floors as JSON (`CoverageGateConfig`):

```json
{
  "windowMs": 3600000,
  "floors": [
    { "service": "api", "signal": "logs", "key": "trace_id", "share": 0.9 },
    { "service": "api", "signal": "spans", "key": "enduser.id", "share": 0.75 },
    { "service": "api", "signal": "metrics", "key": "enduser.id", "share": 0, "better": "lower" }
  ]
}
```

- **The direction.** The default of `better` is `higher`: a smaller share breaks the floor. With `lower`, a larger share breaks it. Use `lower` with the share 0 for a key that no metric point must carry.
- **A silent service.** A service with no record of the signal in the window breaks its floors. For a service with quiet hours, give a longer `windowMs`. The default is 1 hour (`COVERAGE_CHECK_WINDOW_MS`).
- **The worker.** The worker `coverage-check` runs at the start and then each hour (`coverageCheckEverySeconds`). With no floors, the sink has no such worker.
- **The answer.** `GET /api/coverage/floors` gives the newest check as `last`, with its `readings` and its `breaks`. The gate fails when `breaks`, `overruns` or `limitBreaks` is not empty. Before the first check, `last` is null. The route reads no record, so a poll is cheap.
- **The telemetry.** Each check is one span `coverage check` in a new trace, with the reads of the store as its child spans. Each break gives one WARN log record. A failed check gives an ERROR log record, and its span fails. The metrics are `otel_sink.coverage.breaks`, `otel_sink.coverage.share` and `otel_sink.coverage.age`.
- **The notice.** A rule with the language `coverage` gives [an alert for each break](#alerts-on-a-floor-of-the-coverage).
- **A bad file.** The sink does not start with a problem in the floors. `coverageGateProblems` gives the problems.
- **As a library.** `coverageCheck(db, nowMs, gate)` does one check, and `coverageFloorReadings(rows, floors)` compares the rows of a coverage query with the floors.

### The budgets of the series

A metric has one series for each set of its attributes. An attribute with a value for each request, for example an id, makes a series for each request, and the store grows with them. A budget is the most series of a metric in one service. The file of `SINK_COVERAGE` gives the budgets next to the floors:

```json
{
  "floors": [],
  "budgets": [
    { "series": 200 },
    { "metric": "http.server.request.duration", "series": 1000 },
    { "metric": "http.server.request.duration", "service": "api", "series": 2000 }
  ]
}
```

- **The most exact budget holds.** The order is: the metric in the service, the metric, the service, then each metric.
- **The window.** The check counts the series of the window of the floors (`windowMs`). A histogram counts as one series, not as one for each bucket.
- **An overrun.** `overruns` of the newest check gives the metric, its count and its budget, at most 100 (`MAX_OVERRUNS`). `budgets` of the check gives each budget with the count of all its overruns. Each overrun gives one WARN log record, and the metric is `otel_sink.cardinality.overruns`.
- **Find the numbers.** `GET /api/cardinality` gives the count of each metric now. Use it to choose a budget.

### The limits of the telemetry

A service can lose its telemetry with no error. Its traces have one span, or its spans name a parent that no store has. Its queue drops spans, or its exports arrive late. A limit finds such a loss. The file of `SINK_COVERAGE` gives the limits next to the floors:

```json
{
  "floors": [],
  "limits": [
    { "measure": "cross_service.traces", "limit": 10 },
    { "service": "api", "measure": "deep.share", "limit": 0.8 },
    { "service": "api", "measure": "orphans.share", "limit": 0.01 },
    { "service": "api", "measure": "lost.spans", "limit": 0 },
    { "service": "api", "measure": "lag.spans", "limit": 60 }
  ]
}
```

| Measure | What it reads in the window of the check |
| --- | --- |
| `cross_service.traces` | The least count of the traces with spans of 2 or more services. It has no `service`. |
| `deep.share`, `orphans.share` and each other measure of `TRACE_SHAPE_FLOOR_MEASURES` | The share or the count of [the shape of the traces](#the-shape-of-the-traces). `deep.share` is the share of the traces with a child span, and `orphans.share` is the share of the spans with a missing parent. |
| `lost.spans`, `lost.logs` | The most records that the service lost. The batch processors of `@mark1russell7/otel-ts` count each lost record with an `error.type`, and the sink reads the increase of these counters. |
| `lag.spans`, `lag.logs`, `lag.metrics` | The longest lag of an export since the check before, in seconds |

- **The direction.** Each measure has its own good direction. A limit is the least value of `cross_service.traces` and `deep.share`, and the most value of the others in this example. `SIGNAL_MEASURES` gives the direction of each measure.
- **The window.** The window of the measures of the traces ends 5 minutes before the check, because a parent span arrives after its children.
- **A silent service.** A service with no spans breaks its limits of the traces. A service with no export since the check before has no lag, so its limit of a lag holds. The sink keeps the lags in memory, thus a new start of the sink also has none.
- **A lost counter.** A sender that cannot export its metrics cannot tell its losses. Use a floor or a limit of the traces for that fault.
- **A break.** `limits` of the newest check gives each reading, and `limitBreaks` gives the readings that do not hold. Each break gives one WARN log record, and the metric is `otel_sink.limit.breaks`.

## The shape of the traces

`GET /api/trace-shape` tells if the traces of each service are real traces. A real trace has child spans inside each request, it crosses each process that does the work, and its spans use the semantic conventions. A gate on a live store can read these measures.

```ts
type Count = { count: number; share: number };

type TraceShapeAnswer = {
  /** The traces with a span of a service in the window, and the traces with spans of two or more services */
  traces: number;
  crossService: number;
  services: {
    service: string;
    spans: number;
    traces: number;
    /** The spans of each trace of the service in the window, of all services: the median and the 0.9 quantile */
    spansPerTrace: { p50: number; p90: number };
    /** The traces with two or more spans. The share is of the traces of the service. */
    deep: Count;
    /** The traces with spans of two or more services. The share is of the traces of the service. */
    crossService: Count;
    /** The spans that name a parent that is not in the store. The share is of the spans of the service. */
    orphans: Count;
    /** The spans with an attribute of HTTP, RPC, a database or messaging. The share is of the spans of the service. */
    conventions: Count;
    /** The strings of the attributes (keys and values) that hold the shape of a token */
    secrets: number;
    /** The spans with one or more links to a cause. The share is of the spans of the service. */
    linked: Count;
    /** The links of the spans that name a span that is not in the store. The share is of the links of the service. */
    danglingLinks: Count;
    /** The failed spans with no `error.type`. The share is of the failed spans of the service. */
    untypedErrors: Count;
  }[];
};
```

- **The traces of a service.** A trace of a service has a span of the service that starts in the window. Its size is the count of its spans in the window, of all services. Thus a trace at an edge of the window counts only its part in the window.
- **The orphans.** A span is an orphan when its parent has no row in the store. The parent can start before the window. A caller that does not export its spans makes orphans in the service that it calls. The spans of the last seconds can name a parent that its sender did not export yet. Thus a gate reads a window that ended a few minutes before (`until`).
- **The conventions.** A span follows the conventions when a key of the top level of its attributes starts with `http.`, `rpc.`, `db.` or `messaging.`. The namespaces come from the entry `/semconv` of `@mark1russell7/otel-ts`.
- **The secrets.** The shapes are `SECRET_SHAPES` of `@mark1russell7/text/redact`. The answer gives a count only, not a token. A string with two tokens counts one time. SQLite first keeps only the spans whose attributes contain an anchor of a shape (the field `anchors` of the shape), for example `ghp_`. A shape with no anchor turns this filter off, and the count stays correct.
- **The links.** A linked span has one or more links to a cause, for example a job with a link to the request that queued it (`runInLinkedSpan`). A dangling link names a span that has no row in the store. The linked span can start before the window. A cause that does not export its spans makes dangling links, as a caller makes orphans. The query starts at the table of the links, so its cost follows the count of the links.
- **The errors with no type.** A failed span has the status error. A query groups the failed spans by `error.type`, so a failed span with no type is not in a group. An empty type is no type. `failSpan()` of the entry `/error-kind` of `@mark1russell7/otel-ts` sets the type. A service with no failed span has the count 0 and the share 0.
- **The measures of a gate.** `TRACE_SHAPE_MEASURES` gives each measure with the direction of its gain (`higher` or `lower`) and the least change that matters. `traceShapeReadings(shape)` gives one row for each service and each measure. A record of these rows over time is the input of a ratchet: each measure can only get better.
- **The ratchet.** `traceShapeRatchet(runs)` reads a record of runs, each with its time and its readings. It gives the `ratchet` of `@mark1russell7/rigor-statistics` for each measure of each service, with the direction and the margin of the measure. The level of a measure moves only in the direction of its gain. A reading that is worse than the level beyond the noise and the margin is a loss.
- **The losses.** `traceShapeLosses(verdicts)` gives the losses: the gate fails when the list is not empty. A record with fewer than 5 runs of a measure has the state `too-few`, which is not a loss.
- **The quiet measures.** A service that stops its traces gives no reading, so its level cannot fall. Each verdict thus counts the silence of its measure. `silentRuns` is the count of the runs after the newest reading, and `longestGap` is the longest silence of the record before it. `quiet` is true when `silentRuns` is more than `longestGap`, and a quiet measure is a loss. A measure with the state `too-few` is not quiet. To stop a service on purpose, refer to [Retire a service](#retire-a-service).
- **The floors.** A floor is a fixed limit of one measure of one service, so it reads one shape with no record. `traceShapeBreaks(shape, floors)` gives each value that is worse than its floor. An empty list is a pass. A floor can name each measure of `TRACE_SHAPE_FLOOR_MEASURES`: the measures of the ratchet, and the counts `deep.count`, `cross_service.count`, `orphans.count`, `linked.count`, `dangling_links.count` and `untyped_errors.count`. It can also name `untyped_errors.share`. The ratchet does not read this share, because most windows have few failed spans. The floor `crossService` is the least count of the traces across services. A service with no spans breaks each of its floors with the value null. A floor with an unknown measure or a limit that is not finite throws a `RangeError`.
- **The gains.** `traceShapeGains(shape, floors)` gives each value that is better than its floor. A gate on a fixture fails on a gain too. Thus the change that adds a span or a link to the traces of the fixture also raises the floor, and the gain stays.
- **The gate in CI.** The test `shape-gate.test.ts` runs two services in their own processes with `startNodeTelemetry`. They export to a sink over OTLP/HTTP. `front` calls `back` with `tracedFetch`, and `back` reads SQLite through the trace of `@mark1russell7/sqlite`. The inner span of `front` fails with a type (`failSpan`). After each reply, `front` does a job in a new trace with a link to the request (`captureLink` and `runInLinkedSpan`), and the job calls `back` too. The shape of the sink must equal the floors: each trace is deep, each trace crosses the two services, no parent is missing, each job has a link to a span in the store, and each failed span has a type. Five controls show that the floors fail: a caller with no `traceparent`, a caller that names a parent that it does not export, a job with no link, a job with a link to a span that it does not export, and a failed span with no type.
- **The limit.** The parameter `limit` is the most services, in the order of their names. The totals count each trace one time, also when it has spans of a service past the limit.
- **The cost.** SQLite reads the spans of the window through the index on the time, and the spans of each trace through the index on the trace. The four queries read one snapshot. The time of a query grows with the count of the spans in the window.

## The daily check of the shape

The sink checks the shape of its traces each day and keeps a record of each check. The ratchet of each measure reads this record, so a worse shape is a loss that a gate can read.

- **The worker.** The worker `shape-check` wakes each hour (`shapeCheckEverySeconds`, 3600 by default). It keeps a new run only when the window of the newest run ended 24 hours or more before. Thus a restart of the sink does not add a run.
- **The window.** A run reads the 24 hours that ended 5 minutes before the run (`SHAPE_CHECK_WINDOW_MS` and `SHAPE_CHECK_LAG_MS`). The lag lets the senders export the parents of the last spans. The windows of two runs do not overlap.
- **The record.** The table `shape_runs` keeps one row for each measure of each service of each run. The retention rules do not apply to it: a run deletes the runs older than the newest 400 (`SHAPE_RECORD_KEEP`). A window with no spans keeps no row.
- **The losses.** `GET /api/trace-shape/ratchet` gives `{ runs, lastMs, verdicts, losses, retired }` over the newest 90 runs (`SHAPE_RECORD_RUNS`). The callback `onShapeCheck` gets each new run with its losses, and the metric `otel_sink.shape.losses` counts them. The age of the newest run is the metric `otel_sink.shape.age`.
- **The telemetry.** Each check is one span `shape check` (`SHAPE_CHECK_SPAN`) in a new trace, because a tick of a loop is not a part of a request. The reads of the store are its child spans. The span tells if the check kept a run, and it counts the readings, the runs and the losses (`SHAPE_CHECK_ATTRIBUTES`). A new run gives one WARN log record for each loss, with the service, the measure, the value, the state and the limit. A check with no new run gives no record, so the hourly wake does not repeat a loss. A failed check gives an ERROR log record with its error record, and its span fails.
- **As a library.** `shapeCheck(db, nowMs)` does one check, `shapeRecord(db)` reads the state of the record, and `shapeRuns(db)` gives the runs from the oldest.

### Retire a service

A service that you stop on purpose sends no more traces, so each of its measures is quiet and the gate fails. Retire the service to tell the sink that the stop is on purpose.

```sh
curl -X POST http://127.0.0.1:4318/api/trace-shape/retired \
  -H 'content-type: application/json' -d '{"service":"mailer","reason":"replaced by the queue"}'
```

- **The record.** The body has `service` (at most 255 characters) and `reason` (at most 1000 characters). The sink sets the time `atMs`, and it answers with the record. It keeps each record in the table `shape_retired`. The work is one span `otel_sink.shape.retire`.
- **The gate.** The ratchet skips each series of the service with no reading after the retire time. The metric `otel_sink.shape.losses` does not count them.
- **The return.** A span of the service that starts after the retire time brings the service back at the next check. The record of the old runs counts again. The silence of the retire is not a gap of the record.
- **The time.** Stop the service first, then retire it. A span after the retire brings it back, so then retire it again.
- **The list.** `GET /api/trace-shape/retired` gives each record. The field `retired` of the ratchet route gives the services that are retired now, and the view Shape shows them.
- **The access.** The route takes only the content type `application/json`, so a web page of another origin cannot call it. As each route of the sink, it has no login.
- **As a library.** `retireShapeService(db, { service, reason }, atMs)` adds a record, and `shapeRetirements(db)` lists them.

## The service graph

`GET /api/service-graph` gives the calls between the services of a window. The view "Service graph" of the traces tab in `@mark1russell7/otel-sink-ui` shows it.

- **The edges.** An edge goes from the service of a parent span (the client) to the service of its child span (the server), when the two services are different. A span whose parent is not in the store makes no edge.
- **The window.** A call counts when its child span starts in the window. `ratePerS` divides the calls by the duration of the window: from `since` to `until`, or to the time of the query. The route answers 400 to a window longer than 24 hours (`MAX_SERVICE_GRAPH_MS`).
- **The errors.** A call fails when the child span or the parent span has the status error, as in the service graph of Tempo.
- **The durations.** `p50Ms` and `p95Ms` are linear quantiles of the durations of the child spans. They come from the newest 1000 calls of the edge (`SERVICE_GRAPH_SAMPLE`), and `sampled` gives the count of these calls.
- **The filters.** With `service`, the graph has only the edges to and from that service. `limit` is the most edges, the most calls first. `truncated` is true when the window has more edges.
- **The cost.** SQLite counts the calls and the errors of each edge. Thus the memory of a query grows with the edges and the samples, not with the spans of the window.
- **As a library.** `serviceGraph(db, window, nowMs)` gives the same answer.

## The stitched trace

A junction splits one piece of work into two traces: a stub span in the trace of the caller, and a root span that continues in a new trace. `runInJunction` and `continueJunction` of `@mark1russell7/otel-ts/spans` write it. `GET /api/trace/stitched` puts the traces together again. The traces tab of `@mark1russell7/otel-sink-ui` reads it to expand a stub in place.

- **The traces.** `traces` has the trace of `id` first, then the traces under it by their `depth`. Each one has its `spans` and its `logs`. A trace is in the tree one time, so a loop of junctions ends.
- **The junctions.** Each junction goes `from` the stub `to` the root. `sides` tells who wrote a link: `forward` from the caller, `back` from the root, or `both`. One side is sufficient, because the store indexes each link in both directions.
- **Plain links.** A link of a root span to another trace, with no `junction.link`, has the `shape` `link`. Its linked span is the caller. Thus a batch and a job of a queue are in the tree too.
- **The callers.** `callers` has the junctions into the trace of `id`, so a page can go up.
- **The states.** `open`: the trace is in the answer. `repeat`: the trace is in the answer under an earlier junction. `closed`: the reader sees no span of the trace. `missing`: the store has no span of the trace. `cut`: a limit stopped the read.
- **The access rule.** `hidden` is a list of services, as in [TraceQL](#traceql). The answer has no span and no log record of these services. A junction to a trace with only such spans is `closed`, not absent.
- **The limits.** The answer has at most 50 traces, 8 junctions of depth, 500 junctions and 5000 spans, and each trace has at most 1000 spans. `truncated` is true when a limit stopped the read.
- **As a library.** `stitchedTrace(db, { traceId, hidden })` gives the same answer. Each read is one span `stitch spans`.

## Retention

The retention rules are data (`RetentionRules`). Each signal has a maximum age and a maximum size.

- **The defaults.** Spans and logs: 3 days and 256 MiB each. Metric points: 7 days and 128 MiB.
- **The profiles.** The field `profiles` gives the rule of the profiles. When the rules do not give it, the profiles keep 7 days and 192 MiB at most. That is approximately 7 days of one busy service. The size is then less when the other rules leave less space under the hard limit, and 0 when they leave no space. Thus the rules of an older file stay valid. The samples of a profile go with it. The delete of the last sample of a stack deletes the stack.
- **The hard limit.** The sum of the sizes must be 1 GiB or less. A host with more space gives a different limit: `SINK_LIMIT_BYTES`, or the option `limitBytes` of `openStore` and `declare`. `openStore` refuses rules with problems, and `retentionProblems` gives those problems.
- **A store of 4 GiB.** `node bench/large-store.ts <bytes>` fills a store with rows of 3 days. Then it measures the memory of the sink and the time of its queries. `bench/large-store-run.json` is the record of one run on 2026-12-31, on a shared virtual machine. Thus its times tell only the order of a size.
  - The store had 5.0M spans, 5.0M log records and 10.1M points in a file of 5.2 GB.
  - The sink used 180 MiB of memory after its start and 313 MiB at its peak. The start took 15 s.
  - The slowest query was a page of the logs of 72 hours: 8.8 s at the median of 3 calls. The slowest single call was the first page of traces of 1 hour: 14.9 s.
  - A query operates on the event loop, so the sink takes no export in that time. Before you set a limit of 4 GiB, make sure that no page or alert reads a window of days.
- **The check before a restart.** The sink reads its rules only at its start, and it stops when they have a problem. `otel-sink check <rules file>` checks a file with the functions of that start, and it does not touch the sink that operates. For bad rules, it writes each problem on a line, and its exit code is 1. For good rules, it writes the sum of the sizes, and its exit code is 0.
  With `--env-file <path>`, the check takes the limit from the env file of the service. With no rules file, it also takes the rules file from there. In a program, `checkRetention` gives the same result.
- **The size of a row.** The store counts the bytes of the text of each row, 8 bytes for each number and 32 bytes for the row. An id of a trace counts 16 bytes, and an id of a span counts 8. The ids of the resource and the scope are numbers. The events and the links of a span count toward the size of the span. The store keeps each stack of the profiles once, and the size of the profiles counts each stack once. Triggers keep the sum of each signal in the table `sizes`.
- **The resources and the scopes.** Triggers count the rows of each resource and each scope. Each prune deletes the resources and the scopes with no rows. The links of a span go with the last copy of that span.
- **The cap at each write.** After each export, the store deletes the oldest rows of a signal that is past its size. Thus a signal goes past its size by one export at most.
- **The prune.** A worker deletes the rows past their age each minute, and the oldest rows past each size. Each delete is one transaction of at most 5000 rows. A prune of the worker has a time budget of 50 ms (`PRUNE_BUDGET_MS`, the option `pruneBudgetMs`) and at most 20 deletes. After each prune, the event loop turns, thus the intake continues. When the work is not done, the next prune starts at once.
- **The size of a delete.** The store measures the time of the delete of one row of each signal. It sizes each delete so that the delete ends in the budget. The first delete of a prune always runs, and the first delete of a signal with no measure has 64 rows (`FIRST_DELETE_ROWS`). `Store.pruneStats()` gives the times of the prunes and the measured cost of a row.
- **The measure of the cost.** The time of a small delete is mostly the fixed cost of its commit. Thus a delete of fewer than 16 rows sets the cost only when the signal has no measure. The first delete of 16 rows or more replaces that cost, and each later one adds to a moving mean. The first delete of a prune has 16 rows at least, so a cost that is too high cannot hold the deletes under 16 rows with no end.
- **The file.** The file uses `auto_vacuum = INCREMENTAL`, and each prune gives the free pages back to the disk. A prune with a time budget frees pages only in its budget, and the next prune frees the rest.
- **The ids.** The columns of the trace ids and the span ids hold 16 and 8 bytes, not 32 and 16 hex digits. Thus a row and its index are smaller, and the delete of a span row costs less. Each answer of the sink has the ids as lower-case hex digits. The first start of a version with this form writes the old rows again in one transaction. In 5 jobs of CI, that step took 7.0 s to 8.8 s for a store of 713 MB with 849,000 spans and 1,107,000 log records. The write-ahead log then had 596 MB. The sink takes no export in that time, and the file system needs free space of the size of the store for the write-ahead log. An older version of the sink cannot open the file after that start. A tool that reads the file with SQL gets the digits with `lower(hex(trace_id))`.
- **The checkpoints.** A worker thread copies the write-ahead log into the file (`startCheckpointWorker` of `@mark1russell7/sqlite`), and no commit does a checkpoint. Before, the commit that filled 1000 pages of the log copied the log and synced the file on the event loop. That one step stopped the intake for up to 450 ms in CI. The option `checkpoints` of `openStore` and of the sink selects the place: `worker` (the default of the sink) or `commit` (the default of `openStore`). When the worker does not start or ends, the commits do the checkpoints again. `Store.checkpointStats()` gives the place, the notes of the worker and the holds.
- **The step of a prune.** A copy of the worker syncs the log and the file. In CI, a delete statement that ran in that time stopped the event loop for up to 287 ms. Thus the retention worker does each prune as a step (`Store.pruneStep()`). The prune runs in a pause of the worker of checkpoints, so no copy and no sync share the disk with a delete. Then each prune with work left holds (`Store.holdForCheckpoints()`). The hold asks the worker for a round, until the log has `HOLD_PAGES` (64) pages or fewer that wait for a copy. A hold ends after `HOLD_MAX_MS` (1 s) at most. Then a slow worker does not stop the retention. The log then starts again at its first page before each prune.
- **The start of the log.** After a full copy, the next write starts the log again. SQLite then syncs the header of the log on the thread of that write, also in a pause of the worker. Thus each step does a small write first, on a thread of its own, and the event loop goes on in the time of the sync. Before, the sync stopped the event loop for up to 214 ms in CI. An export at that time waits for the write lock with `writable`, thus it does not stop the event loop. When the thread does not run, the step does the write on the event loop. The sync adds to no prune, and it is no part of the measured cost of a row. Before, a sync of 60 ms held each prune at 16 rows. `Store.pruneStats()` gives the longest start as `longestLogStartMs`.
- **The prune gate.** The workflow `measure-prune.yml` prunes 100k spans in fresh processes on each pull request that changes the store. It gives the cost of each part of the delete of one span row. The parts are the triggers of the size, the links and the references, and the indexes of the spans. The arm `text-ids` has the ids as text, and its pair with the store gives the gain of the ids as bytes. `bench/migrate-ids.ts` gives the time of the schema step of the ids on a full store. The first gate holds the longest stop of the event loop by a prune of the worker at 100 ms, with the steps of the retention worker. A second gate holds the write-ahead log after the prunes at 20 MiB. A time gate holds the prune of the store at 12.3 times the bare table. A second time gate holds the budget prune at 1.04 times the full prune. The arm `budget-no-pause` does the same prunes with no pause, and its timer starts a round each 100 ms. The arm `budget-commit` does them with the checkpoints at a commit. These two arms only report. Refer to `bench/prune-gate.ts`.
- **The event rules.** The field `events` is a list of rules, each with a `pattern`, a maximum age and a maximum size. The sink keeps the events of a rule apart from the logs, with the age and the size of the rule. Thus a rare event, for example a change of state, can stay 30 days while the logs stay 3 days. An exact name has priority over a prefix, and a longer prefix has priority over a shorter one. The sizes of the event rules count toward the hard limit.
- **The metric rules.** The field `metrics` is a list of rules of the same form, for the names of metrics. The names are the names of OTLP, for example `host.memory.used`. The points of a rule have its age and its size, apart from the other points. Thus the memory of a computer can stay 30 days while the other points stay 7 days. The queries read these points as each other point. The sizes of the metric rules count toward the hard limit.
- **The cost of the metric rules.** With metric rules, the file has one more index on the points. With no metric rule, the sink deletes that index at the start.
- **A change of the rules.** At each start, the sink moves each event to the rule that it matches, or to the logs when no rule matches it. It gives each point the metric rule of its metric in the same way. A prune starts at the rule where the last prune stopped, so each rule gets its turn.

The file of `SINK_RETENTION` gives the rules as JSON. Each signal that the file does not give keeps its default rule. The rule `otel_ts.page.*` keeps the crashes, the discards and the uncaught errors of the pages for 30 days:

```json
{
  "events": [
    { "pattern": "alerts.uptime.*", "maxAgeMs": 2592000000, "maxBytes": 16777216 },
    { "pattern": "otel_ts.page.*", "maxAgeMs": 2592000000, "maxBytes": 16777216 }
  ],
  "metrics": [{ "pattern": "host.memory.*", "maxAgeMs": 2592000000, "maxBytes": 67108864 }]
}
```

## As a library

`openStore`, the decoders (`spanRows`, `logRows`, `pointRows`) and the queries (`slowest`, `errors`, `trace`, `services`, `events`) are plain functions. `retentionOf(json)` reads the rules of a JSON text. `budget`, `downTime`, `sloProblems`, `sloOf(json)` and `sloCrossings` are the functions of the SLOs. `LINKS` and `linkTarget` give the links between the signals. `coverage(db, window)` gives the coverage of the context keys. `traceShape(db, window)` gives the shape of the traces, and `traceShapeReadings(shape)` gives its readings. `traceShapeRatchet(runs)` gives the ratchet of each measure over a record of runs, `traceShapeBreaks(shape, floors)` gives the values below their floors, and `traceShapeGains(shape, floors)` gives the values above them.

`profileRows` decodes an export of profiles. `framePath` removes the home folder from the path of a frame. `profiles(db, window)`, `flame(db, window)` and `flameSpans(db, window)` are the queries of the profiles. `compileLogql(query)` gives the plan of a LogQL query, and `logql(db, window, nowMs)` runs it. `compilePromql(query)` and `promql(db, window, nowMs)` do the same for PromQL. `compileTraceql(query)` and `traceql(db, window)` do the same for TraceQL. `traceqlText(plan)` gives the text of a plan, and `traceqlSpans(set, spans)` runs a span set on the spans of one trace. `declare(options)` gives the service with its receiver, its queries and its retention worker, and it starts nothing.

```ts
import { declare, PROFILES } from "@mark1russell7/otel-sink";

const life = await declare({ port: 4318, probePort: 9090, profile: PROFILES["local"]!, path: "sink.db" }).run();
```

The entry `@mark1russell7/otel-sink/routes` gives only the lists of the routes: `QUERY_ROUTES`, `GRAFANA_ROUTES`, `ANNOTATION_ROUTES`, `SILENCE_ROUTES` and `WRITE_ROUTES`. It has no imports. A proxy before the sink reads its allow list from it, and it loads no store.
