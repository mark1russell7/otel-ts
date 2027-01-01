# Changelog

## 0.8.1

### Patch Changes

- 272612a: Each request of a prune to the worker of checkpoints has telemetry. It gives the span `checkpoint pause` or `checkpoint round`, a log record and a point of the histogram `sqlite.checkpoint.request.duration`. A failed request has the status ERROR, and its `error.type` is the kind of the fault. Before, a slow or failed round gave no span and no log record.
  
  When a reader stops the copy of the log, a prune asks for fewer rounds: the wait between two rounds doubles from 5 ms to 100 ms. Before, it was always 5 ms. The limit of the wait stays 1 second.
  
  The sink takes `@mark1russell7/sqlite` 0.10.10 or a later 0.10 version. PATCH: new telemetry of the sink itself and a dependency update, with no change to the API.

## 0.8.0

### Minor Changes

- 2baf115: The supervisor of the sink says `ready` only after the API of its child answers with the process ID of the child. Before, it said so at each start, also when the sink stopped at once.
  
  After 5 failed starts in sequence, the supervisor ends with the cause and the exit code 1. On Linux, systemd then shows the result `exit-code` and starts it again after 1 minute. The metric `otel_sink.supervisor.starts` counts the starts by their outcome.
  
  A supervisor with `PORT=0` ends with a cause that names the port, because it cannot find its sink. Before, that sink operated on a port that no program knew. MINOR: before 1.0.0, a change that refuses a setting is a breaking change.

### Patch Changes

- 2baf115: The new command `otel-sink check [<rules file>] [--env-file <path>]` checks the retention rules before a restart. It writes each problem, and its exit code is 1. The function `checkRetention` gives the same result to a program. The limit of the sum of the sizes is a new setting: `SINK_LIMIT_BYTES`, or the option `limitBytes` of `openStore` and `declare`. Its default stays 1 GiB.
  
  A rule that is not an object is a problem with its place, not a `TypeError`. PATCH: a new feature with no change to the old behavior, before 1.0.0.
- 8e296fb: A lost request body is an error of the client. When the client closes the connection before its body arrives, the sink records the status 400, not 500. This applies to the routes of the OTLP receiver, the `POST` routes of the Prometheus API and `POST /api/trace-shape/retired`. An export with a lost body now has the outcome `refused` in `otel_sink.intake.exports`, not `failed`.
  
  The body of a retire now has the limit of the notes and the silences: 64 KiB, not 8 MiB. Each valid input is smaller.

## 0.7.12

### Patch Changes

- 44ef9df: The span and the log records of each request of the sink have a `request.id` and the `client.address`. The values of a trusted caller win. No metric point has them. PATCH: new attributes on the telemetry of the sink itself.
- Updated dependencies [44ef9df]
  - @mark1russell7/otel-ts@0.21.10

## 0.7.11

### Patch Changes

- 7dde4ed: An alert rule can read the gate of the coverage: the new query language `coverage` has the measures `break` and `age`. Each floor, limit or budget is one instance with its labels, so a sender that drops its context gives a notice. The check of the coverage has the new field `budgets`, with the reading of each budget. The new function `coverageSeries` gives the series, and the engine of the alerts has the new option `coverage`. PATCH: a new feature with no change to the old behavior, before 1.0.0.
- 7dde4ed: The README of each package has one metric table with the kind, the unit and the attributes of each metric. A test compares the table of the sink with its readings. It found a wrong name: a hold of a prune ends with `fault`, not `rounds`. The count `otel_sink_ui.view.renders` has the unit `{render}`.
- Updated dependencies [7dde4ed]
  - @mark1russell7/otel-ts@0.21.9

## 0.7.10

### Patch Changes

- 104d97d: The events of the charts for one service now include the alerts about that service. The sink writes an alert record with its own service, so the filter `service` of `GET /api/chart-events` removed each alert before. Now the filter also reads the label `service` of the alert.
- Updated dependencies [104d97d]
  - @mark1russell7/otel-ts@0.21.8

## 0.7.9

### Patch Changes

- 0776170: The sink can put resource attributes on each PromQL series: `SINK_RESOURCE_LABELS=host.name`, or the option `resourceLabels` of `declare` and `openStore`. Two computers with the same service then have two series, so `rate` sees no false reset and an alert rule names the computer. Without the setting, each series keeps its labels.
- Updated dependencies [0776170]
- Updated dependencies [0776170]
  - @mark1russell7/otel-ts@0.21.7

## 0.7.8

### Patch Changes

- f34511f: The sink moves to the runner `@mark1russell7/service` 0.15. Its version 0.13 took no newer otel-ts than 0.16.
  
  - Each round of a worker (the prune, the alert rules, the check of the shape and the check of the coverage) is one span in a new trace, for example `retention round`. The deletes of a prune are child spans of their round. Before, each delete had a trace of its own.
  - The loop metrics (`loop.rounds`, `loop.failures`, `loop.lateness` and `loop.round.duration`) name each worker.
  - The check of the shape and the check of the coverage have a link to the span that started them.
  - A request still has one SERVER span, and an export still has none.
  - The README gives the measured time of the first start that writes the ids as bytes. For a store of 713 MB, it was 7.0 s to 8.8 s in CI.
- Updated dependencies [f34511f]
  - @mark1russell7/otel-ts@0.21.5

## 0.7.7

### Patch Changes

- da909d4: A test holds the telemetry of each route. It has one case for each route of the entry `/routes`: one SERVER span in the trace of the caller, the duration of the request, and a CLIENT span for each read of the store. A new route with no case fails the test.
- da909d4: The shape of the traces counts the failed spans with no `error.type` (`untypedErrors`). A floor and a limit of a coverage gate can name `untyped_errors.count` and `untyped_errors.share`. The failed spans of the sink take their `error.type` from the entry `/error-kind` of `@mark1russell7/otel-ts`: the kind of the error (for example `unavailable` for `ECONNREFUSED`), else the name of its class.
- Updated dependencies [da909d4]
- Updated dependencies [da909d4]
- Updated dependencies [da909d4]
  - @mark1russell7/otel-ts@0.21.4

## 0.7.6

### Patch Changes

- f7b8c59: The store keeps the trace ids and the span ids as 16 and 8 bytes, not as 32 and 16 hex digits. Thus the rows and the indexes of the ids are smaller, and the prune of a span row costs less. No answer of the sink changes: each id is a text of lower-case hex digits. The first start writes the old rows again in one transaction. The sink takes no export in that time, and an older version cannot open the file after it. A tool that reads the file with SQL gets the digits with `lower(hex(trace_id))`.
- Updated dependencies [f7b8c59]
- Updated dependencies [f7b8c59]
  - @mark1russell7/otel-ts@0.21.3

## 0.7.5

### Patch Changes

- c615655: A write of a note or of a silence ends when its client closes the connection during the request hook. Before, the sink waited without an end for the body. That request had no span and no duration, and it stayed in memory.
- c615655: `rate`, `irate` and `increase` of PromQL count the first value of a counter. The store keeps the start time that the sender gives with a cumulative counter or histogram. The range has a value of 0 at that time. Before, a series with one point in the range gave no value. Three failures with three statuses were 0 in an error budget, not 3. A restart whose first value is higher than the last value before it counts in full. The types `OtlpNumberPoint` and `OtlpHistogramPoint` have the optional field `startTimeUnixNano`, and the histogram of `OtlpMetric` has `aggregationTemporality`. PATCH: a bug fix and optional fields, with no break before 1.0.0.
- c615655: The gate of `SINK_COVERAGE` takes `limits`. A limit reads the traces with child spans, the traces across services or the spans with a missing parent. It also reads the records that a sender lost and the lag of its exports. The check of the coverage reads each limit, and gives a WARN log record for each one that does not hold. The metric `otel_sink.limit.breaks` counts them, and the answer of `GET /api/coverage/floors` has `limits` and `limitBreaks`. The saved view "Coverage" shows each limit with its value and its state.
- c615655: The restart command and the hold of a prune wait on the loop of `@mark1russell7/service`. Before, each one had a loop and a timer of its own. The times and the answers are the same. PATCH: no change to the API.
- Updated dependencies [c615655]
  - @mark1russell7/otel-ts@0.21.2

## 0.7.4

### Patch Changes

- 65ae7aa: A notice of an alert that a contact point did not take goes again. Before, a failed alert waited for the repeat interval (4 hours by default), and a failed end was lost. The first wait is 30 seconds, and each next wait is two times longer. A restart keeps the notices that did not go out. When the store takes no write, the records of the states and of the notices wait. The next tick writes them, so the state history has no hole. Each delivery is a span `otel_sink.alert.deliver`.
- 65ae7aa: An export at the time of the log start of a prune no longer stops the event loop. The thread of the log start holds the write lock for the sync of the log header, up to 217 ms in CI. An insert at that time waited for the lock on the main thread. The receiver waits for the new method `writable` of the store first, and the event loop goes on.
- 65ae7aa: PromQL runs operations between two vectors: arithmetic and comparisons with `on`, `ignoring`, `group_left` and `group_right`, the operators `and`, `or` and `unless`, and the function `vector`. Thus an alert rule can read the rest of an error budget, for example `1 - sum(increase(errors[3d])) / (sum(increase(requests[3d])) * 0.05)`. Before, the sink refused each operation between two vectors, so such a rule had the state `error`. An `offset` in an operation is for the selector before it.

## 0.7.3

### Patch Changes

- e2865ca: The retention rules take rules for metrics. The field `metrics` of `RetentionRules` and of the file of `SINK_RETENTION` is a list of rules, each with a pattern of metric names, a maximum age and a maximum size. Thus the points of some metrics can stay for longer than the other points. The new exports are `MetricRule`, `metricRuleOf` and `metricSizeKey`. The answers of `Store.sizes()`, `deleted()`, `prune()` and `pruneStats()` have the new field `metrics`. This is a new feature with no change to the old rules, so before 1.0.0 it is a patch.
- 2d2bd81: The command `otel-sink` tells why its service failed. Before, a start on a port that another server holds ended with the exit code 1 and no text. Each error of the service gives one line on the standard error, for example `FAIL otel-sink: the startup failed: listen EADDRINUSE: address already in use :::4318`. It also gives one log record in the trace of a failed span `otel_sink.service.error`. The same is true for `otel-sink supervise`. The texts have no secret and no full path. PATCH: a bug fix, with no change to the API.

## 0.7.2

### Patch Changes

- Updated dependencies [8e2e2dd]
  - @mark1russell7/otel-ts@0.21.0

## 0.7.1

### Patch Changes

- 84fecd6: The new entry `@mark1russell7/otel-sink/routes` gives the route lists `QUERY_ROUTES`, `GRAFANA_ROUTES`, `ANNOTATION_ROUTES`, `SILENCE_ROUTES` and `WRITE_ROUTES`. It has no imports, so a proxy or a build tool reads the lists with no store and no server.

## 0.7.0

### Minor Changes

- 7b013a8: The shape of the traces reads the anchors of each token shape from `@mark1russell7/text/redact` (the field `anchors` of `SecretShape`). The export `SECRET_ANCHORS` goes away: read `anchors` of the shapes in `SECRET_SHAPES`. A shape of the caller with `anchors` now uses the filter in SQLite.

## 0.6.0

### Minor Changes

- a47e0aa: BREAKING: our own telemetry names are in our own namespaces, so a later version of the semantic conventions cannot take them.
  
  - The attributes `page.*` of page health are `otel_ts.page.*`, for example `otel_ts.page.load.id`.
  - The events `browser.page.*` are `otel_ts.page.*`, for example `otel_ts.page.crash`. The values of `PAGE_HEALTH_EVENTS` change with them.
  - The attributes `error.record.id`, `error.code`, `error.causes`, `error.procedure` and `error.input_digest` are `otel_ts.error.*`. The attributes `exception.type` and `exception.message` do not change.
  - The attributes of the store metrics of the sink are `otel_sink.signal`, `otel_sink.retention.rule` and `otel_sink.prune.reason` (before: `signal`, `rule` and `reason`).
  
  Records in a store keep the names that they came with. A query over an old window asks for the two names, for example `GET /api/events?name=browser.page.*` and `GET /api/events?name=otel_ts.page.*`. A retention rule for `browser.page.*` needs a second rule for `otel_ts.page.*`.

### Patch Changes

- bd606d1: The sink checks the coverage of the context keys against floors. A floor is data: a service, a signal, a key and the least share of the records that carry the key. The sink adds the variable `SINK_COVERAGE`, the option `coverage` of `declare`, the worker `coverage-check`, `GET /api/coverage/floors`, three metrics and the functions `coverageCheck`, `coverageFloorReadings`, `coverageGateOf` and `coverageGateProblems`. This is a new feature with no change to the old API, so before 1.0.0 it is a patch.
- bd606d1: The sink measures the lag of the exports of each service: the time from the end of the newest record of an export to its arrival. `GET /api/metrics` gives `otel_sink.receive.lag` and `otel_sink.receive.longest`, and the function `exportLag` is the tally. This is a new feature with no change to the old API, so before 1.0.0 it is a patch.
- 3d9b1a5: The package uses version 0.303 of the OTLP exporters of OpenTelemetry. The API is the same.
- 58547d9: The prune of the retention worker no longer stops the event loop for the sync of the write-ahead log. A thread of its own does the write that starts the log before each prune (`Store.pruneStep()`). On a slow disk that sync stopped the intake for up to 214 ms.
- bd606d1: A LogQL log query has pages. `GET /api/logql` takes `pages=true` and `cursor`, and its answer then has the count of all the matches (`total`) and the cursor of the next page (`next`). The LogQL mode of the logs view shows that count and loads the older records, as its filter mode does. With an older sink, it shows the newest records as before. These are new features with no change to the old answer, so before 1.0.0 they are patches.
- a47e0aa: The Loki API gives the labels `trace_id` and `span_id` on the stream of a log record with these ids, as Loki does. Thus a derived field of the Grafana data source on the label `trace_id` links each log record to its trace. Before, only a trace id in the text of the line gave a link.
- bd606d1: All 12 links between the signals are live. The six links of the profiles go by the service and the time: `linkTarget` takes a `ProfileView`, and it gives `/api/profiles` as a target. A link has the new optional field `exact` for a better key that it waits on. The map `CORRELATIONS` of the views now tells that the exemplars of a chart open their traces, which already works. These are new features with no change to a call, so before 1.0.0 they are patches.
- bd606d1: `GET /api/cardinality` gives the count of the series of each metric of each service. The gate of `SINK_COVERAGE` takes budgets: the most series of a metric. Each check of the coverage gives the metrics that overrun their budget, with one WARN log record for each one and the metric `otel_sink.cardinality.overruns`. The new functions are `cardinality`, `seriesOverruns` and `seriesBudgetProblems`. This is a new feature, so before 1.0.0 it is a patch.
- 58547d9: The time of `GET /api/service-graph` no longer grows with the size of the store. The statement finds the parent of each call in the spans of the window first. It reads the table of the spans only for a parent that starts outside the window.
- 58547d9: `GET /api/events` takes `order`, an attribute key. The events with the largest numbers of that attribute come first, each with its number in `rank`. One read then gives the longest tasks of a window.
- a47e0aa: A click on a function of the flame graph lists the spans that ran during the profiles of that function.
  
  - `GET /api/flame/spans?name=<function>&file=<path>` gives the spans of the same service that overlap a profile with the function, the longest overlap first. The function `flameSpans(db, window)` gives the same answer.
  - The precision is a window: a sample has no span id. `windowMs` gives the length of the longest profile, and the view shows it above the list.
  - A click on a span opens its trace with that span.
- 58547d9: The metrics of the sink count the exports of its receiver. `otel_sink.intake.exports` gives the exports by signal and by outcome (`stored`, `refused` or `failed`). `otel_sink.intake.body.size` gives the bytes of the stored exports. The start contract of the repository has the body of each class of exports, these counters and a home folder that the sink can write.
- 58547d9: `GET /api/services` gives `newestMs` for each service: the time of its newest record of each signal. A service that sends only logs or metrics after its last span is thus not stale. The store keeps this time in one small table, which the first start of this version makes.
- a47e0aa: The sink uses the PromQL grammar 0.317. The OTLP JSON exporters of OpenTelemetry 0.303 write a number that is not finite as a string (`"NaN"`, `"Infinity"`). The sink now keeps such a number as null, as it does for older exporters.
- 58547d9: The command `otel-sink` can take the writes of notes. Before, the command had no request hook for notes, so it refused each write with 403. The new variable `SINK_NOTES` gives the path of a JSON file with the writers: the id of each principal, the SHA-256 of its token and its actions. A request gives its token in the header `authorization: Bearer <token>`. The root entry has the new exports `noteWritersOf`, `noteWritersProblems`, `tokenNoteWriter`, `NOTE_WRITE_ACTIONS`, `NOTE_REFUSAL_ATTRIBUTE` and the types `NoteWriterEntry` and `NoteWritersConfig`. The span of a write has the action, the principal and the cause of a refusal. This is a new feature with no change to the old API, so before 1.0.0 it is a patch.
- 58547d9: The default rule of the profiles is 192 MiB, not 64 MiB. The old size held 2 days of one busy service, and the rule has an age of 7 days. The size is still less when the other rules leave less space under the hard limit.
- 58547d9: The README tells about the quiet measures of the shape gate: `quiet`, `silentRuns` and `longestGap`. The metric `otel_sink.shape.losses` counts them too.
- bd606d1: Each query and each write of the API is one SERVER span in the trace of its caller, and the histogram `http.server.request.duration` has its duration. Before, a request started no span and did not join the trace. The new option `trustBaggage` of `declare` tells which requests can also give their baggage. The default drops it. This is a new feature with no change to the old API, so before 1.0.0 it is a patch.
- 58547d9: The sink keeps the span of each profile sample that has a link to a span. `GET /api/flame/spans` then gives the exact spans of a function, with `precision`, `linked` and the `total` of each span. `GET /api/flame` takes `trace` and `span`, and gives the flame graph of that trace or span only. Samples with no link give the same list by time as before. The columns `trace_id` and `span_id` of the table `samples` come from a new migration step. These are new fields and new options, so before 1.0.0 they are a patch.
- a47e0aa: The user service survives a switch of the Node version. The task and the unit start a launcher in `~/.otel-sink`, not the entry in the folder of one Node version. When the installed entry is gone, the launcher starts the entry of the global folder of the Node program. `otel-sink service status` shows the entry, and it gives the exit code 1 with the missing files when the service cannot start. Do `otel-sink service install` one time to get the launcher.
- 58547d9: A person adds and ends a silence at run time: `POST /api/alerts/silences` and `DELETE /api/alerts/silences/<id>`. The request hook `silenceWriter` gives the principal of each write, and the command reads its writers from the file of `SINK_SILENCES`. The context of a delivery has the contact point with its settings. The command loads the delivery function from the module of `SINK_ALERT_DELIVERY`. A notice of a sink with no delivery function has the result `none`, not `sent`.
- 58547d9: The route `GET /api/trace/stitched` gives a trace with each trace that continues its work. It follows the links of the junctions in both directions, so one side of a junction is sufficient. A trace that the reader does not see is a closed junction, not an absent one. `stitchedTrace` is the same read as a function.
- a47e0aa: The query gate measures the text search of logs (`GET /api/logs?text=`) at 10^4, 10^5 and 10^6 log records in a window of one week. The README tells when a sink needs an index for this search. The sink does not change.
- 58547d9: An alert rule can read the error budgets: the query language `slo` with the measures `burn.fast`, `burn.slow`, `spent` and `difference`. An SLO can also name the share that its service reports (`reported`). `GET /api/slo` then gives the difference between that share and the measure of the sink.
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

## 0.5.0

### Minor Changes

- b852702: The sink keeps the exemplars of each metric point, and `GET /api/points` gives them in `exemplars`. It keeps 16 exemplars of each point at most: an even spread of their values, with the smallest and the largest. The link from metrics to traces now has the key `exemplar` and the precision `exact`: `linkTarget` gives the trace of the exemplar with the largest value. A point with no exemplar keeps the link by resource and time, which the new field `fallback` of the link names. The entry `@mark1russell7/otel-ts/otlp` has the new type `OtlpExemplar` and the optional field `exemplars` of a number point and a histogram point.
  
  otel-sink: MINOR, because the key of one link changes, and before 1.0.0 a breaking change raises MINOR. otel-ts: PATCH, a new optional type before 1.0.0.

### Patch Changes

- b852702: LogQL reads the labels `trace_id` and `span_id` from the trace id and the span id of a log record, then from its attributes. Thus `{service="api"} | trace_id="<id>"` gives the records of one trace, as in Loki. The link from a span to its logs in Grafana and in otel-sink-ui writes this query. Before, these labels read only the attributes, and a record with the ids of OTLP did not match.
- b852702: The sink evaluates alert rules. A rule is a PromQL or LogQL query with a reducer, a threshold and a pending time. Each change of the state of an instance is the event `otel_sink.alert.state`, and each notice is the event `otel_sink.alert.notification` with the values of CAP 1.2. Contact points, a policy tree and silences are data. The sink adds `GET /api/alerts`, the option `alerting` of `declare`, the variable `SINK_ALERTS`, the module `alerting.ts` and three metrics. This is a new feature with no change to the old API, so before 1.0.0 it is a patch. A rule with no data sends a notice by default, as in Grafana. The option `alertLimits` gives a time limit for each rule, a time budget for each tick and a time limit for each delivery. By default, a failure of the alerting worker is an error log record with the trace of its tick.
- b852702: The sink gives the events of the charts (annotations). The new route `GET /api/chart-events` gives the event records and the notes of a window as marks and regions, with the count of each kind. A producer gives the end of a region, the tags and the link of an event with the attributes `annotation.time_end`, `annotation.tags` and `annotation.url`. The sink also answers the annotations API of Grafana: `GET /api/annotations` reads the events, and `POST`, `PUT`, `PATCH` and `DELETE` add, change and delete a note. The new table `notes` keeps the notes. Each write of a note goes through the new request hook `noteWriter` of the sink options: it gives the principal of the request, and the login of the note is the id of that principal. With no hook, the sink refuses each write of a note with 403. `type=alert` of the annotations API gives the records of the alert rules (`otel_sink.alert.state` and `otel_sink.alert.notification`). The root entry has the new exports of `annotations.ts`, `annotationApi`, `annotationRouteOf`, `annotationWindowOf`, `ANNOTATION_ROUTES` and the types `NoteWriter` and `NoteAction`. PATCH: a new feature before 1.0.0.
- b852702: The new route `GET /api/exemplars?query=<PromQL>` gives the exemplars of the series that a PromQL query reads. It has the parameters and the refusals of `GET /api/promql`. An exemplar of a histogram is on the bucket series of its value.
  
  `GET` and `POST /api/v1/query_exemplars` of the Prometheus API give these exemplars, not empty data. Each one has the labels `trace_id` and `span_id`, so Grafana shows a mark for it. The example data source of Prometheus links `trace_id` to the traces data source.
  
  The root entry has the new exports `promqlExemplars`, `MAX_EXEMPLARS`, `PromqlExemplars` and `ExemplarSeries`. `QUERY_ROUTES` has the new route. PATCH: a new feature before 1.0.0.
- b852702: The sink keeps the unit of each metric point, in the form of UCUM, from the field `unit` of the OTLP export. A new step of the schema adds the column `unit` to the table `points`. The rows from before the step have no unit. The route `GET /api/names?of=metrics` gives the `unit` of each metric that has one. `PointRow` and `NameView` have the new optional field `unit`. PATCH: a new feature before 1.0.0.
- b852702: The size of the profiles counts each stack once. Before, each sample counted the frames of its stack again, so the default rule of the profiles held approximately one day, not seven. A trigger adds the bytes of a stack when it comes in. The delete of the last sample of a stack deletes the stack and takes its bytes off the size. A migration step counts the stored profiles again. A stack also counts its hash two times, for the unique index of the hashes, so the count stays at or above the bytes that the profile tables use on disk. PATCH: a fix before 1.0.0.
- b852702: The receiver takes OTLP protobuf (`application/x-protobuf`) on `POST /v1/traces`, `/v1/logs` and `/v1/metrics`, with gzip or without it. It is the default protocol of the OTLP exporters, thus a sender needs no `OTEL_EXPORTER_OTLP_PROTOCOL=http/json`. The same row decoders and the same limits apply, and the success reply is protobuf. The profiles path still takes only JSON. A metric with no name and an attribute with no key now have the empty string. The package has the new dependency `protobufjs`. PATCH: a new feature before 1.0.0.
- b852702: The sink has the new route `GET /api/service-graph`. It gives the services as nodes and the calls between two services as edges. A call is a span whose parent span has another service. Each edge has its calls, its rate, its errors, the p50 and p95 of its durations, and `sampled`. One statement reads the spans of the window one time. SQLite counts the calls and the errors of each edge, and the quantiles come from the newest 1000 calls of each edge. A new step of the schema adds the span id to the index `spans_trace`, so the read of the parent of a call is one step of the index. The first start of an old store makes this index again. The route refuses a window longer than 24 hours, and the answer has the flag `truncated` when the window has more edges than `limit`. The root entry of the sink has the new exports `serviceGraph`, `serviceGraphWindowProblems`, `serviceGraphQuery`, `MAX_SERVICE_GRAPH_MS`, `SERVICE_GRAPH_SAMPLE` and the types `ServiceGraph`, `ServiceGraphNode` and `ServiceGraphEdge`, and `QUERY_ROUTES` has the new route. The query gate of the sink times the service graph. The traces tab of the views has the new saved view "Service graph": it draws the services and the calls, and a table gives the rate, the errors and the p95 of each edge. For a range longer than 24 hours, it shows the last 24 hours and tells it. The root entry of the views has the new exports `readServiceGraph`, `graphLayout`, `serviceGraphParams`, `graphRangeClipped`, `sampleServiceGraph`, `edgePath`, `edgeMiddle`, `rateText`, `errorShareText`, `GRAPH_BOX`, `GRAPH_EDGE_LIMIT`, `GRAPH_MAX_RANGE_MS` and the types `ServiceGraphView`, `GraphNode`, `GraphEdge`, `GraphLayout` and `PlacedNode`. `SavedView` has the new value `service-graph`, and `SinkRoute` has the new route `service-graph`. PATCH: a new feature before 1.0.0.
- b852702: Each daily check of the shape of the traces is now one span `shape check` in a new trace, with the reads of the store as its children. The span tells if the check kept a run, and it counts the readings, the runs and the losses. A new run with losses gives one WARN log record for each loss, with its service, measure, value, state and limit. A failed check gives an ERROR log record with its error record, and its span fails. Before, a check with a loss or a failure gave no span and no log record.
- b852702: Retire a service from the record of the shape checks. A service that you stop on purpose is quiet, so the trace-shape gate failed until its readings left the record. `POST /api/trace-shape/retired` with `service` and `reason` adds a retire record with the time of the sink, and `GET /api/trace-shape/retired` lists the records. The ratchet skips each series of the service with no reading after that time, and a span that starts later brings the service back. The store gets the table `shape_retired`, the answer of the ratchet route gets the field `retired`, the sink gets the metric `otel_sink.shape.retired`, and the view Shape lists the retired services. PATCH: a new feature before 1.0.0.
- 48ebf11: docs: the start contract of the sink. The file `capacity-app.json` at the root of the repository tells a lab how to seed a store and start the sink on it, and the README describes it. The code of the package does not change.
- Updated dependencies [b852702]
- Updated dependencies [b852702]
- Updated dependencies [b852702]
- Updated dependencies [b852702]
- Updated dependencies [b852702]
- Updated dependencies [48ebf11]
- Updated dependencies [b852702]
- Updated dependencies [b852702]
  - @mark1russell7/otel-ts@0.19.0

## 0.4.21

### Patch Changes

- c32eada: All reads build the JSON path of an attribute key with one function, thus they have one rule for the quotes. An attribute key with a backslash now selects its value. For example, `GET /api/events?distinct=<key>` groups by such a key. Before, the sink read no value for it.
- c85f4a7: `sloCrossings(state, budgets, timeMs)` gives the crossings of the fast and slow burn alerts of the SLOs, one tick at a time, from the answers of `GET /api/slo`. An alert starts at its threshold and stops below the threshold times `1 - hysteresis`. Each crossing carries its evidence (the query, the value, the threshold and the burn rate of each window), so an event of the crossing keeps its meaning after a prune.
- Updated dependencies [c85f4a7]
- Updated dependencies [6278a88]
  - @mark1russell7/otel-ts@0.18.0

## 0.4.20

### Patch Changes

- 0f1b9b0: The sink answers the query APIs of Loki, Prometheus and Tempo. Thus a Grafana server with no change reads the sink as three data sources in Explore. The new routes run the LogQL, PromQL and TraceQL subsets of the sink and give the documented shapes of each API. A trace by its id is protobuf with `Accept: application/protobuf`. The root entry has the new exports `grafana`, `GRAFANA_ROUTES` and `labelNameOf`. CI starts a Grafana server in Docker and reads one log, one series and one trace through it. PATCH: a new feature before 1.0.0.
- 1ec4b02: The route `GET /api/names` has the new signal `labels`. `?of=labels` gives the attribute keys of the log records and the events of the window. `?of=labels&label=<key>` gives the values of one key, as the text that a LogQL matcher compares. The key `service` gives the services. Each row has its count, its newest time and its services. The root entry has the new exports `labelsQuery` and `SERVICE_LABEL`. PATCH: a new feature before 1.0.0.
- 23d80b1: The new routes `GET /api/logs/page` and `GET /api/traces/page` give one page of the logs or of the trace search, the count of all the matches (`total`) and the cursor of the next page (`next`). A page starts at the time and the row of the last record of the page before (keyset, not offset). Thus each record of the window comes on one page only, also when new records arrive. The root entry has the new exports `logPage`, `tracePage`, `logPageWindowProblems`, `tracePageWindowProblems`, `logFilter`, `traceFilter` and the types `LogPage`, `TracePage`, `PageWindow`, `LogPageWindow` and `TracePageWindow`. PATCH: a new feature before 1.0.0.
- 69d9e2d: The shape of the traces counts the links of each service. `GET /api/trace-shape` and `traceShape` give `linked` (the spans with one or more links) and `danglingLinks` (the links to a span that is not in the store). `TRACE_SHAPE_FLOOR_MEASURES` has the new counts `linked.count` and `dangling_links.count`. The new export `traceShapeGains(shape, floors)` gives each value that is better than its floor, so a gate on a fixture can fail until its floor gets a gain. The CI gate on real traces now has a job with a link to its request in each trace pair. PATCH: a new feature before 1.0.0.
- Updated dependencies [ccce8c9]
- Updated dependencies [380383d]
  - @mark1russell7/otel-ts@0.17.1

## 0.4.19

### Patch Changes

- 9afbfd3: The errors query and the trace search take an optional person filter `enduser`: the attribute `enduser.id` of a record, or else of its resource. Each trace of the trace search and of a TraceQL answer gives `endusers`, the persons of its spans. PATCH: a new optional parameter and a new field of a result before 1.0.0.
- 62812b6: The sync of the write-ahead log is no part of a prune. After the worker of checkpoints copied the full log, the next write starts the log again. SQLite then syncs the header of the log on the thread of that write, also in a pause of the worker. Before, that write was the first delete of each prune. Its sync added to the stop of the prune and to the measured cost of a row. With a sync of 60 ms, each prune thus deleted 16 rows, and the retention fell behind the intake.
  
  `Store.pruneStep()` now does a small write first, and the event loop turns before the prune. `PruneStep` gives the time of that write as `logStartMs`, and `Store.pruneStats()` gives the longest one as `longestLogStartMs`. The metrics add `otel_sink.prune.log_start.longest`. The sync still stops the event loop for its own time.
  
  PATCH: a fix and new result fields, before 1.0.0.
- 5b473b4: `traceShapeBreaks(shape, floors)` gives each value of the shape of the traces that is worse than its floor, with `TRACE_SHAPE_FLOOR_MEASURES` (the measures of the ratchet and the counts of deep traces, traces across services and orphans). A new gate in CI runs two services in their own processes through the real spans, exporters and receiver, and the shape of the sink must hold its floors.

## 0.4.18

### Patch Changes

- b88c6b7: Each PromQL query is now one client span `promql points`, with the names of the semantic conventions of databases. A refused query gives the status ERROR, `error.type` and the position of the problem. Property tests compare the answers with a model of PromQL.
- 24dccc2: The services query and the route `GET /api/services` give `lastMs` for each service: the end of its newest span in the window, in milliseconds since the epoch. A reader can use it to see a stale service. PATCH: a new field of a result before 1.0.0.

## 0.4.17

### Patch Changes

- 9444695: A prune with a time budget corrects a cost of a row that is too high. Before, a small first delete set the cost of a part, and its time is mostly the fixed cost of the commit. When 80% of the budget held fewer than 16 rows at that cost, no later delete changed it. Then the part deleted at most 13 rows in each prune until a restart, and an intake above that rate grew the store with no bound. Now the first delete of each prune has 16 rows at least. The first delete of 16 rows or more replaces a cost that only a small delete measured.
  
  PATCH: a fix with no change of the API, before 1.0.0.
- a18994d: The prune has a time budget, so the intake continues during a long prune. A prune of the retention worker stops after 50 ms (`PRUNE_BUDGET_MS`, the new option `pruneBudgetMs`) or 20 deletes. Then the event loop turns, and the next prune continues the work. The store measures the time of the delete of one row of each signal, and sizes each delete so that it ends in the budget. The first delete of a prune always runs. A prune with a time budget also frees the empty pages of the file in its budget only. Before, one prune of 100k spans stopped the intake for 11 to 14 seconds.
  
  `Store.prune(nowMs, limits)` takes `{ batches, budgetMs }` or the old count of batches. The result also gives `ms`, `deletes`, `vacuumMs` and `steps`: the longest step of each kind (a delete statement, its commit, the sweep and a step of the page free). `Store.pruneStats()` gives the count and the times of the prunes, the longest prune, the state `behind` and the measured cost of a row. The option `clock` of `openStore` gives the clock of these times. The metrics of the sink add `otel_sink.prune.count`, `otel_sink.prune.time`, `otel_sink.prune.longest`, `otel_sink.prune.behind` and `otel_sink.prune.row.cost`.
  
  The checkpoints of the write-ahead log move to a worker thread (`startCheckpointWorker` of `@mark1russell7/sqlite` 0.8). Before, the commit that filled 1000 pages of the log did the checkpoint on the event loop. That one step stopped the intake for up to 450 ms. The new option `checkpoints` of `openStore` is `commit` (the default) or `worker`, and the sink uses `worker`. `Store.checkpointsReady` resolves when the checkpoints are at their place. `Store.closed` resolves when the worker stopped. `Store.checkpointStats()` gives the place and the notes of the worker. The metrics add `otel_sink.checkpoint.worker` and `otel_sink.checkpoint.notes`.
  
  A copy of the worker syncs the log and the file. A delete statement that ran in that time stopped the intake for up to 287 ms in CI. Thus the retention worker of the sink does each prune as a step (`Store.pruneStep()`). The prune runs in a pause of the worker (`pause` of `@mark1russell7/sqlite` 0.8.3), so no copy and no sync share the disk with a delete. Then a prune with work left holds (`Store.holdForCheckpoints()`). The hold asks the worker for a round, until 64 pages or fewer wait for a copy (`HOLD_PAGES`). A hold ends after 1 s at most (`HOLD_MAX_MS`). The option `checkpointEveryMs` of `openStore` gives the time between two rounds of the timer of the worker. `Store.checkpointBehind()` gives the pages that wait, from the checkpoint mode `NOOP` of SQLite 3.51.0. The metrics add `otel_sink.checkpoint.behind`, `otel_sink.prune.holds` and `otel_sink.prune.hold.time`.
  
  PATCH: a new feature with no break, before 1.0.0. A call with no limits keeps the old behavior, and a store opens with the checkpoints at a commit by default.
- b992f56: The shape gate fails a service that stops its traces. Before, a service with no spans in the newest runs kept the state of its older readings, so the gate did not fail. Each verdict of `traceShapeRatchet` has the new fields `silentRuns`, `longestGap` and `quiet`. A measure is quiet when its ratchet has a level and its silence is longer than each gap of the record. Thus a silence that the record already shows, for example a weekend with no load, does not fail the gate. `traceShapeLosses`, the route `GET /api/trace-shape/ratchet` and the metric `otel_sink.shape.losses` count each quiet measure as a loss. The view "Shape" of the UI shows a quiet measure with a red badge and counts it as a loss. PATCH: a fix and new fields of an output type before 1.0.0.
- d71652e: The store moves to `@mark1russell7/sqlite` 0.9.0, and its connection gets `sqliteTrace({ namespace: "otel-sink" })`. Each statement and each transaction of a query gets a CLIENT span of SQLite under the span of its request. The writes of an export get no span. Two sinks can send their own spans to each other, and a span for each write then makes a new export for each export.
  
  SemVer: PATCH. Before 1.0.0, a new feature raises PATCH. The public API does not change.
- f1846c3: TraceQL: `&&` and `||` have one precedence and group from the left, as in Tempo. This rule applies in a span set and between span sets. Thus `{ .a = 1 || .b = 2 && .c = 3 }` is `{ (.a = 1 || .b = 2) && .c = 3 }`, and a query from Grafana or Tempo gives the same answer in the sink.
- 455d040: `GET /api/traceql?query=<TraceQL>` runs a TraceQL query over the spans of the store. The sink supports span sets with conditions on `name`, `status`, `kind`, `duration`, `statusMessage` and attributes, `&&`, `||` and `!` in a span set, `&&`, `||`, `>` and `|` between span sets, and `select`. The parameter `hidden` gives the services that the reader must not see. Their spans are not in the store for the query. `compileTraceql`, `traceqlText`, `traceqlSpans` and `traceql` are the functions of the library. Each query is one span `traceql spans` with the names of the semantic conventions of databases.
- Updated dependencies [7c5530e]
- Updated dependencies [eee102e]
- Updated dependencies [bb513ba]
  - @mark1russell7/otel-ts@0.17.0

## 0.4.16

### Patch Changes

- f9d787f: The sink checks the shape of its traces each day and keeps a record of each check in the table `shape_runs`. The worker `shape-check` keeps one run for each window of 24 hours, so a restart does not add a run. `GET /api/trace-shape/ratchet` gives the ratchet of each measure over the record and the losses. The metrics `otel_sink.shape.losses` and `otel_sink.shape.age` give the losses and the age of the newest run.

## 0.4.15

### Patch Changes

- 301acd3: The ratchet of the shape of the traces. `traceShapeRatchet(runs)` reads a record of runs of `traceShapeReadings` and gives the `ratchet` of `@mark1russell7/rigor-statistics` for each measure of each service. The direction and the margin come from each measure of `TRACE_SHAPE_MEASURES`. `traceShapeLosses(verdicts)` gives the losses, which fail a gate. PATCH: a new feature before 1.0.0.

## 0.4.14

### Patch Changes

- 8d283e7: The new query route `GET /api/trace-shape` gives the shape of the traces of each service: the median and the 0.9 quantile of the spans of each trace, the traces with two or more spans, the traces across services, the spans whose parent is not in the store, the spans with an attribute of HTTP, RPC, a database or messaging, and the count of the strings of the attributes with the shape of a token. The answer gives no token. `traceShape(db, window)` is the same query as a function. `TRACE_SHAPE_MEASURES` gives the direction of the gain of each measure, and `traceShapeReadings(shape)` gives one reading for each service and each measure, the input of a ratchet. PATCH: a new feature before 1.0.0.

## 0.4.13

### Patch Changes

- 0e33876: The trace list and the names of a window read only the window. `traceSearch` walks the spans of the window on the time index, the newest first, and stops at the limit. Before, a search with no service grouped the whole span table by trace. `names` groups the rows of the time index, not the rows of the index of the names. New exports `traceWalk`, `newestTraceIds` and `namesQuery` give the statements, so a test can read their plans.

## 0.4.12

### Patch Changes

- 9ad5303: The sink keeps OTLP profiles. `POST /v1development/profiles` takes a body of OTLP profiles JSON. The store keeps each profile with the samples of each stack, and each stack once. `GET /api/profiles` gives the profiles of a window, and `GET /api/flame` gives the flame graph of their samples. The path of each frame holds no home folder. The retention rules take an optional rule `profiles`. When a file does not give it, the profiles keep 7 days and 64 MiB at most, in the space that the other rules leave under the hard limit. A feature before 1.0.0 is a PATCH.

## 0.4.11

### Patch Changes

- 24c85ac: The new query route `GET /api/coverage` gives the coverage of the context keys. For each service and each signal (spans, logs and metrics), the answer has the count of the records of the window. For each key, it has the count and the share of the records that carry the key. The default keys are the common context keys of `@mark1russell7/otel-ts/context` and `trace_id`. The parameter `keys` gives other keys. A key counts when it is an attribute of the record with a value that is not null. The attributes of the resource do not count. `coverage(db, window)` is the same query as a function. PATCH: a new feature before 1.0.0.

## 0.4.10

### Patch Changes

- 3ee4c8d: The sink keeps the full OTLP record of each span, log record and metric point, not only the service name. Each read gives the attributes of the resource and the instrumentation scope of the record. A span also gives its status message, its events and its links. `GET /api/trace` also gives `linkedBy`, the spans of other traces with a link into the trace.
  
  The store keeps each resource and each scope one time, in their own tables, and each row has their ids. The prune deletes the links of a span with the span, and the resources and the scopes with no rows. The rows from an earlier version give a null resource and a null scope.
  
  Patch, not minor: before 1.0.0, a new feature with no break raises the patch. The change only adds fields, and the migration keeps each row.
- Updated dependencies [3ee4c8d]
  - @mark1russell7/otel-ts@0.16.5

## 0.4.9

### Patch Changes

- 2e0f0e9: Fix `otel-sink supervise`: the supervisor declares its readiness, liveness, startup budget and shutdown profile. In 0.4.8, `run()` refused the declaration, so the user service stopped at once and no sink started. A test calls `describe()` on the declaration of the supervisor for each profile.

## 0.4.8

### Patch Changes

- de6205c: The user service runs the new command `otel-sink supervise`, and the supervisor starts the sink as its child. On Windows, the end of the task stopped only the console host, and the old sink kept its port. The supervisor stops when its parent stops, and the sink stops when its IPC channel closes. The log of the sink goes to `logs/sink.log`.
  
  The new action `otel-sink service restart --env-file <path>` stops the process tree and starts the service. It ends when `GET /api/health` gives a new process ID and the installed version. Its last line gives the old ID, the new ID and the version.
  
  The new route `GET /api/health` gives the version, the process ID and the start time of the sink. This is a patch before 1.0.0, because the new options of `declare` and `attachApi` are optional.

## 0.4.7

### Patch Changes

- e5a93ae: Add the route `GET /api/promql`. It runs a query in a subset of PromQL over the metric points, and compiles each query to one SQLite query. The subset has selectors with `=`, `!=`, `=~` and `!~`, and the functions `rate`, `irate` and `increase`. It has `sum`, `avg`, `min`, `max` and `count` with `by` and `without`. It also has `histogram_quantile` over the stored buckets, operators with numbers, and `offset`. The answer has the shape of a LogQL metric query. A query that the sink cannot run gets 400 with the position of the problem. The package has a new dependency: `@prometheus-io/lezer-promql` (the grammar). The LogQL module shares its regular expression check with the PromQL module. PATCH: SemVer before 1.0, a feature raises PATCH.

## 0.4.6

### Patch Changes

- 66b74d5: The list of the query routes (`QUERY_ROUTES`) moves to its own module with no imports. The export from the package root does not change. PATCH: an internal change with no effect on the public API.

## 0.4.5

### Patch Changes

- 43562b9: Add the route `GET /api/logql`. It runs a query in a subset of LogQL, and compiles each query to one SQLite query. The subset has stream selectors, line filters, `json` and `logfmt`, label filters, `count_over_time`, `rate`, `bytes_over_time`, and `sum`, `avg` and `max` with `by`. A log query gives log records, and a metric query gives series on a step. A query that the sink cannot run gets 400 with the position of the problem. The package has two new dependencies: `@grafana/lezer-logql` (the grammar) and `re2js` (a regular expression engine in linear time).

## 0.4.4

### Patch Changes

- e1afa00: Two new query routes and a text search of logs. `GET /api/traces` finds the traces with a span that matches each filter: the span name, the least duration, the status, the service and the window. `GET /api/names?of=metrics|spans|events` gives the names of a signal for the pickers of a page. `GET /api/logs` takes `text`: only the records whose body contains the text.

## 0.4.3

### Patch Changes

- b286511: A flips indicator of an SLO can give `maxGapMs`: the longest time that one state record gives the state. After it, the time is no data, not bad time. Thus a lost flip does not make a stale state hold for the whole window. `measureStates` gives the measure from the state records. With no `maxGapMs`, the measure does not change. This is a patch: a new option before 1.0, and its default keeps the old behavior.

## 0.4.2

### Patch Changes

- f990e4a: The entry `/otlp` gives the types of the OTLP/HTTP JSON body of traces and metrics, next to the types of logs: `OtlpSpan`, `TracesExport`, `OtlpNumberPoint`, `OtlpHistogramPoint`, `OtlpMetric` and `MetricsExport`. A sender with no SDK uses them.
  
  `@mark1russell7/otel-sink` exports the same names as before. They now come from `@mark1russell7/otel-ts/otlp`. `TracesExport` and `MetricsExport` get the optional field `scope`, as `LogsExport` has.
- Updated dependencies [f990e4a]
  - @mark1russell7/otel-ts@0.16.1

## 0.4.1

### Patch Changes

- Updated dependencies [ad0e20b]
  - @mark1russell7/otel-ts@0.16.0

## 0.4.0

### Minor Changes

- e02c5fa: The release train: the ranges of @mark1russell7/text change to a version outside the old range. This release has breaking changes.

### Patch Changes

- 01030c5: The sink gives the links between the signals. `LINKS` holds the 12 directed links between logs, metrics, traces and profiles, and `GET /api/links` gives them. `linkTarget` gives the query of a link for one record. Each query takes `until`, and `GET /api/logs` gives the log records of a window. Six links are live, and the six links of the profiles are missing. This is a new feature with no change to the old API, so before 1.0.0 it is a patch.
- Updated dependencies [9e4bb7c]
- Updated dependencies [e02c5fa]
  - @mark1russell7/otel-ts@0.15.0

## 0.3.3

### Patch Changes

- bfcc7f0: The sink gives the error budget of each SLO. It adds `GET /api/slo`, the SLOs as data in the file of `SINK_SLO`, and the functions `budget`, `downTime`, `sloProblems` and `sloOf`. An SLO has the indicator `flips` (the down time of a check) or `spans` (the spans with the status error). The answer has the spent share of the budget and the burn rates of 5 min, 30 min, 1 h and 6 h. This is a new feature with no change to the old API, so before 1.0.0 it is a patch.

## 0.3.2

### Patch Changes

- 9ea1c69: The sink takes the types of the OTLP JSON body of logs from `@mark1russell7/otel-ts/otlp`, and exports them as before. `OtlpLogRecord` has the new optional field `severityText`, and the new type `OtlpScope` gives the scope of a group of records. A test sends the records of `@mark1russell7/otel-ts/page-health` through `POST /v1/logs`, and finds them with `GET /api/events?name=browser.page.*`.
- Updated dependencies [9ea1c69]
  - @mark1russell7/otel-ts@0.14.0

## 0.3.1

### Patch Changes

- d7c9ac3: The sink keeps its discovery file until it stops. Before, the file was removed when the startup ended, so `service stop` found no process to stop. The file is the first dependency of the service: the shutdown removes it before the process exits. `declare` takes the new option `discovery`.

## 0.3.0

### Minor Changes

- 3af91de: The release train: the ranges of @mark1russell7/text change to a version outside the old range. This release has breaking changes.

### Patch Changes

- 5ebe96e: `otel-sink service stop` and `uninstall` stop the process of the sink. Before, on Windows, the end of the task left the Node process running, and it kept the port and the old code. The sink writes a discovery file in the folder `.otel-sink` at its start, and `status` shows its process ID and its port.
- Updated dependencies [3af91de]
  - @mark1russell7/otel-ts@0.13.0

## 0.2.0

### Minor Changes

- 0b96039: The sink gives the metrics of its store at `GET /api/metrics`. They are the rows and the bytes of each signal and each event rule, the file size, and the deleted rows. A pull reader collects them at each request, with no timer and no export. The new exports are `sinkMetrics` and `SINK_METRICS`.
  
  The interface `Store` has the new method `deleted()`. A caller that gives its own `Store` to `attachApi` must add it. Before 1.0, a change that can break a caller raises the minor version.

### Patch Changes

- f3703a4: The sink answers queries of metric points. `GET /api/points?name=<name>` gives the points of one metric name, or of a prefix with a last `*`, the newest first. The new exports are `points`, `pointWindowOf`, `pointWindowProblems`, `PointView`, `PointWindow` and `HistogramView`.
  
  This is a patch, because the version is below 1.0.0 and the change adds a feature. It breaks no caller.
- Updated dependencies [dbe76eb]
  - @mark1russell7/otel-ts@0.12.4

## 0.1.4

### Patch Changes

- 056145b: otel-sink takes `@mark1russell7/otel-ts` from the workspace (`workspace:^`). The published manifest keeps a caret range on the version of otel-ts of the same release.
- b2ef0d1: The sink keeps the event name of each log record. `GET /api/events?name=<name>` gives the events of one name or of a prefix, and `distinct=<attribute key>` gives the newest event of each value of that key.
  
  The retention rules take event rules (`events`): each rule keeps the events of its pattern with its own age and size. The file of `SINK_RETENTION` gives the rules as JSON, and `retentionOf()` reads them. A prune starts at the rule where the last prune stopped.
- 43695bc: The build uses TypeScript 7. The source maps of the shipped files change. The JavaScript and the type files do not change.
- Updated dependencies [8d307ad]
- Updated dependencies [9e2a59c]
- Updated dependencies [6ec1868]
- Updated dependencies [0e9ab10]
- Updated dependencies [43695bc]
  - @mark1russell7/otel-ts@0.12.1

## 0.1.3

### Added

- The command `otel-sink service install | uninstall | start | stop | status`. It makes the sink a user service that starts at logon, through `@mark1russell7/service/host`. On Windows it is a task of Task Scheduler, and on Linux a unit of systemd. `--env-file` gives the settings of the sink to the service.
- A command that is not known exits with the code 2 and the usage. Before, the sink started and did not read the words.

## 0.1.2

### Changed

- The OTLP/HTTP receiver and the checks of the query parameters go through the request tracking of the service, as the queries do. Thus the drain of a shutdown waits for each export. Before the start of the server, an export gets a 503 that the sender can send again.
- A refusal (400, 413 or 415) is a reply of the route with its status, and the request tracking records it as done, not as a failure.

### Added

- `RECEIVER_ROUTES`: the three routes of the receiver, on the controller `receiver`.

## 0.1.1

### Fixed

- Version 0.1.0 has no `dist` folder, so its entry points and the command `otel-sink` do not work. The build of the repository did not start the build of this package. Use 0.1.1 or later.

## 0.1.0

### Added

- The first release. `@mark1russell7/otel-sink` is an OTLP/HTTP receiver for one computer with no collector. It keeps spans, logs and metric points in one SQLite file.
- The receiver: `POST /v1/traces`, `/v1/logs` and `/v1/metrics` take OTLP JSON, with gzip or without it. A protobuf body gets 415, a body larger than 8 MiB gets 413, and a body that is not OTLP gets 400.
- The retention rules (`RetentionRules`): a maximum age and a maximum size for each signal, and a hard limit of 1 GiB on the sum. The store caps a signal at each write, and a worker prunes in bounded parts.
- The queries: `GET /api/slowest`, `/api/errors`, `/api/trace`, `/api/services` and `/api/stats`.
- The command `otel-sink`, with the environment variables `PORT`, `PROBE_PORT`, `SERVICE_PROFILE` and `SINK_DB`. It refuses to start when its own OTLP endpoint is its receiver.
- The plain functions `openStore`, `spanRows`, `logRows`, `pointRows`, `slowest`, `errors`, `trace` and `services`, and `declare(options)` for the service.
