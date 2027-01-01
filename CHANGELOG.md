# Changelog

## 0.21.14

### Patch Changes

- Release the files that the current dependencies build. The shipped files differed from npm at the same version, and no code of the package changed (a dependency or tool update).

## 0.21.13

### Patch Changes

- cc14407: The new option `dropGoneGauges` stops the gauge of a thing that is gone, for example a removed drive.
  
  - By default, the OpenTelemetry SDK repeats the last value of each set of attributes of an observable gauge. It does so also when the callback gives no value. A store then shows an old value as current.
  - With `dropGoneGauges: true`, an export has only the sets of attributes that the callbacks gave after the last export. Counters, histograms, up-down counters and synchronous gauges do not change.
  - `exportMeterProvider()`, `meterProviderFromEnv()` (in its new second parameter) and `PullMetricReader` have the option.
  
  PATCH before 1.0.0: a new option with a default that keeps the old behavior.
- eed80bd: The entry `/context` has the new function `linkedContext(from)`. It gives a context whose `setValue()` adds a link and copies no map. Use it where a hot path adds more than one value for each call. `MAX_CONTEXT_LINKS` (32) is the most links before the next value drops the hidden values.
  
  PATCH: a new export, before 1.0.0.

## 0.21.12

### Patch Changes

- ebcfcb0: The entry `/page` has the new function `startVitals(report)`. It gives the Web Vitals of a report of the start watch. Each one has its standard name and its rating: `ttfb`, `fcp`, `lcp`, `cls` and `inp`. `vital()` of the entry `/page-usage` makes the event `browser.web_vital` of each one.
  
  Before each report, the start watch also takes the entries that wait in the browser. Thus the last input before a person leaves is in the report. A browser that does not measure layout shifts now gives no attribute `cls`. Before, it gave the value 0.
  
  The new entry `/lag-profile` has the profile of the lag monitors and the gate of their cost: `lagProfileOf`, `withLagProfile` and `lagCostGate`. It loads no package at run time, so a page with no SDK does not load the API for it. Its types come from `@mark1russell7/lag`.
  
  PATCH: a new entry, a new export and a repair, before 1.0.0.

## 0.21.11

### Patch Changes

- 711be4e: The optional peers of `@mark1russell7/otel-ts` accept one more minor version: the OTLP exporters and `@opentelemetry/instrumentation` 0.303, the web instrumentations 0.72, the long-task instrumentation 0.71 and the Node.js runtime instrumentation 0.40. The older versions stay in the ranges. The service graph of `@mark1russell7/otel-sink-ui` uses `ireko` 0.3. PATCH: the public API does not change.

## 0.21.10

### Patch Changes

- 44ef9df: The new option `edgeValues` of `incomingContext()` and `runInIncomingSpan()` gives the ids that a server knows at its edge: a new `request.id`, the `client.address` and the `enduser.id` of its login check. The span of the server, each span below it and each log record have them. The value of a trusted caller wins. PATCH: a new optional option with no change to the old behavior, before 1.0.0.
  
  A record of the diagnostics of `init()` with no active span gets a span of its own, so it has a trace id. The metric views also remove `otel_ts.request.id`, `otel_ts.record.id` and `otel_ts.error.record.id`: each has one value for each request, record or error.

## 0.21.9

### Patch Changes

- 7dde4ed: The new option `defaultContext` of `init()` gives the values of the context keys for each span and each log record that no `withContext()` covers. Thus the automatic spans of a page (its load, a click, a fetch) carry the person of the page in `enduser.id`. PATCH: a new optional option with no change to the old behavior, before 1.0.0.

## 0.21.8

### Patch Changes

- 104d97d: `toOtlpSpans` of `/page-health` has the new option `added`: a function that gives the attributes that the host puts on each span, for example the person that sent it. The allow-list does not apply to them, and they win over an attribute of the page with the same key.

## 0.21.7

### Patch Changes

- 0776170: `errorKind()` knows seven more codes of Node.js and of its fetch: `EADDRINUSE` is `conflict`, `EADDRNOTAVAIL`, `UND_ERR_CLOSED` and `UND_ERR_DESTROYED` are `unavailable`, and `EDQUOT`, `ENFILE` and `ERR_WORKER_OUT_OF_MEMORY` are `exhausted`.
- 0776170: The link of a trace and the link of a derived field give their value to `replaceAll` as a function. A `$` in a value can thus never change the link.

## 0.21.6

### Patch Changes

- bf0a077: The option `lagMonitors.profile` selects the monitors of lag in a page: `full` (the default, with no change), `phone` or `auto`. The profile `phone` starts no monitor that costs a callback in each frame, in each idle period or in each heartbeat. The counter `otel_ts.page.lag.starts` has the profile of each start. The entry `/lag` exports `withLagProfile()`, `lagProfileOf()` and `lagCostGate()` for an app that starts the monitors itself.

## 0.21.5

### Patch Changes

- f34511f: The README names the version of `page-lifecycle-tracker` that gives the crash of a page its trace: 0.1.4. With 0.1.3, the records have no ids. The code does not change.

## 0.21.4

### Patch Changes

- da909d4: The baggage of an incoming call can also have the later names of `request.id` and `record.id`: `otel_ts.request.id` and `otel_ts.record.id`. The propagator and `incomingContext()` read them as `request.id` and `record.id`. An outgoing call keeps the names of this version.
- da909d4: `watchPageHealth()` has the option `buffer`. With `true`, the records of one task of the page go to `send` together, in the next task. They go at once when the page hides or ends, and at `stop()`. Thus 20 errors in one task make one request, not 20. The second argument of `send` has `last: true` for a call at the end of the page. The default is `false`, so a page with no option sends as before.
- da909d4: The new entry `/page-usage` records the usage of a site with no SDK and no third party. `watchPageUsage()` gives the page views, the view time, the actions, the Web Vitals and the errors, and `toOtlpUsageLogs()` gives their OTLP body. The routes, the roles and the actions are closed sets, so a record names no person.

## 0.21.3

### Patch Changes

- f7b8c59: The new entry `./page` has the parts of a page that operate before its modules, with no SDK. They are the context of the page, the watch of its start and the scripts of the two. It also has `pageTracer`, the tracer port of a component on the span function of a page.
- f7b8c59: `diagnostics()` has the option `withoutSpan`. It gives a record with no active span a span of its own, so each record has a trace id.

## 0.21.2

### Patch Changes

- c615655: `rate`, `irate` and `increase` of PromQL count the first value of a counter. The store keeps the start time that the sender gives with a cumulative counter or histogram. The range has a value of 0 at that time. Before, a series with one point in the range gave no value. Three failures with three statuses were 0 in an error budget, not 3. A restart whose first value is higher than the last value before it counts in full. The types `OtlpNumberPoint` and `OtlpHistogramPoint` have the optional field `startTimeUnixNano`, and the histogram of `OtlpMetric` has `aggregationTemporality`. PATCH: a bug fix and optional fields, with no break before 1.0.0.

## 0.21.1

### Patch Changes

- 40016d2: The README names the registry of the metrics of the service runner: the loops, the worker pools and the restarts of the parts. The code of the package does not change.

## 0.21.0

### Minor Changes

- 8e2e2dd: The common context keys have two new keys: `otel_ts.workspace.id` (the id of the workspace of the work) and `client.address` (the address of the caller). Both have the rule `high` and `internal`: they go on spans and log records, no metric gets them, and they leave the program only on an internal call. MINOR: `extendContextKeys` now refuses a key of a program with one of these two names, which is a breaking change before 1.0.0.
  
  The details of a record in the views show the two keys with the other context keys.

## 0.20.0

### Minor Changes

- a47e0aa: BREAKING: our own telemetry names are in our own namespaces, so a later version of the semantic conventions cannot take them.
  
  - The attributes `page.*` of page health are `otel_ts.page.*`, for example `otel_ts.page.load.id`.
  - The events `browser.page.*` are `otel_ts.page.*`, for example `otel_ts.page.crash`. The values of `PAGE_HEALTH_EVENTS` change with them.
  - The attributes `error.record.id`, `error.code`, `error.causes`, `error.procedure` and `error.input_digest` are `otel_ts.error.*`. The attributes `exception.type` and `exception.message` do not change.
  - The attributes of the store metrics of the sink are `otel_sink.signal`, `otel_sink.retention.rule` and `otel_sink.prune.reason` (before: `signal`, `rule` and `reason`).
  
  Records in a store keep the names that they came with. A query over an old window asks for the two names, for example `GET /api/events?name=browser.page.*` and `GET /api/events?name=otel_ts.page.*`. A retention rule for `browser.page.*` needs a second rule for `otel_ts.page.*`.
- 58547d9: `incomingContext()` reads `traceparent`, `tracestate` and `baggage` also when the program has no registered propagator for them. Before, it gave the root context, so each call started a new trace. The entry `/context` exports the W3C codec that it uses: `extractW3cTraceContext`, `injectW3cTraceContext`, `encodeW3cBaggage`, `decodeW3cBaggage`, `injectW3cBaggage`, `tracestateMembers`, the limits, and `allowedBaggage`.

### Patch Changes

- 58547d9: The batch processors of the browser entries count each span and each log record that they lose. The processors of the Node entries do the same. The metrics `otel.sdk.processor.span.processed` and `otel.sdk.processor.log.processed` go to the meter provider of `init()`, with `error.type`. A page that loses no record gets no new metric.
- 3d9b1a5: The built JavaScript has no comments. Node.js keeps the source text of each loaded module on the heap, so each service that loads `/node/context` uses about 15 KB less. The declarations keep their doc comments, and the source maps still name `src`.
- bd606d1: The batch processors of the entries `/node` and `/node/export` count the spans and the log records that they drop or fail to export. The metrics `otel.sdk.processor.span.processed` and `otel.sdk.processor.log.processed` go to the meter provider of the program. Their `error.type` is `queue_full` for a drop, and the name of the error for a failed export. A program that loses no record gets no new metric.
- bd606d1: The entry `/error-kind` gives each error a kind and an action (`retry`, `stop` or `report`): `withErrorKind()`, `errorKind()`, `errorType()` and `failSpan()`. The error record has `kind` and `action`, and its log record and its span have `error.type`. Each function that runs work in a span sets `error.type` on a failure. `tracedFetch()` gives the kind for an error that has one: a refused connection is `unavailable` and an abort is `aborted`, where `error.type` was the name of the class before.
- 58547d9: The peer range of `@mark1russell7/lag` includes 0.6. That version has `recordEventLoop()`, so `startRuntimeMetrics()` and `withRuntimeMetrics()` of `/node/env` then record each block of the event loop. Its metric names follow the rules of OpenTelemetry, for example `lag.drift.delay`. An app that reads the old names must change its queries first.
- 58547d9: The records of a crash, a discard and a hang of a page have the trace id and the span id of the last active span of the load. `watchPageHealth()` gives the live mark a function that reads the active span, and `liveMark.trace` replaces it for a page with no SDK. The ids come from the live mark of a `page-lifecycle-tracker` later than 0.1.3. With 0.1.3, the records have no trace id, as before. This is a new option, so before 1.0.0 it is a patch.
- a47e0aa: The peer range of `async-browser-context` also takes 0.4. The 0.3 line stays in the range.
- bd606d1: The first profile of a process costs less CPU time: the random id of a profile no longer loads Web Crypto. The id comes from `Math.random()`, as the ids of the OpenTelemetry SDK do.
- 58547d9: The CPU profiles of `@mark1russell7/otel-ts/node/profile` can keep the span of each sample. With `startNodeProfiles({ spans: true })`, the collector records the active span during each capture, and each sample gets a link with the trace id and the span id. `captureCpuProfile()` has the same option, and `cpuProfileToOtlp()` takes its record. This is a new option with the default `false`, so before 1.0.0 it is a patch.
- a47e0aa: A new entry `/trace-words`: `traceWords()` gives ` trace_id=<id> span_id=<id>` of the active span, and `withTraceWords(log)` puts it at the end of each line of a text log. It depends on `@opentelemetry/api` only, so a small service takes the one form of these words with no other code.

## 0.19.0

### Minor Changes

- b852702: The metric views remove more attributes of high cardinality. Before, they removed the context keys with `cardinality: "high"` and `client.address`. Now they also remove each name of the new list `HIGH_CARDINALITY_ATTRIBUTES` of the new entry `/metric-keys`: the address and the port of the other side (`client.*`, `source.*`, `network.peer.*`), `url.full`, `url.query`, `user_agent.original` and the data of a person (`user.*`, `enduser.pseudo.id`, `session.previous_id`). `url.path` stays. The new functions `isHighCardinalityKey` and `highCardinalityKeysOf` of `/metric-keys` give the same rule to the gate of a program, so each gate has the list of the views. MINOR before 1.0.0: a point loses attributes that a caller set.
- b852702: `init()` with tracing, `startNodeTelemetry()` and `startNodeContext()` now throw when an SDK outside otel-ts registered the global tracer provider, context manager or propagator. Before, the start continued, and its stop turned off that SDK. To keep a program that starts over another SDK, start only when `contextOwner()` of `/context` gives `undefined`. A `startNodeTelemetry()` that fails in the SDK now also removes the globals that it set. MINOR: a change of behavior before 1.0.0.

### Patch Changes

- b852702: The new entries `/inspector` and `/inspector-view` show the context of a page. The panel shows the active trace and span, each context key with its value and source, the baggage, and the last spans and log records. A key with no value shows as missing. `mountContextInspector()` adds the panel behind a key press (Alt+Shift+C). `inspectContext()` and `readContext()` give the same facts as data. PATCH before 1.0.0: new entries, no change to an existing entry.
- b852702: The entry `/node/profile` captures heap profiles. The new option `heap` of `startNodeProfiles()` samples the allocations of each window with the HeapProfiler of `node:inspector` and sends them as OTLP profiles of the type `alloc_space` in `bytes` (or `inuse_space` with `heap: { kind: "inuse" }`). The option `cpu: false` turns off the CPU profiles. `captureHeapProfile()` gives one capture, and `heapProfileToOtlp()` converts a sampling heap profile of V8. The default does not change: with no option `heap`, the collector captures CPU profiles only. PATCH before 1.0.0: a new feature that keeps the old behavior.
- b852702: The entry `/node/context` loads less code. It does not load `incomingContext()` now, because the start of a service does not read the headers of a call. The entry `/context` exports the same names as before. PATCH: no change of the API.
- b852702: The sink keeps the exemplars of each metric point, and `GET /api/points` gives them in `exemplars`. It keeps 16 exemplars of each point at most: an even spread of their values, with the smallest and the largest. The link from metrics to traces now has the key `exemplar` and the precision `exact`: `linkTarget` gives the trace of the exemplar with the largest value. A point with no exemplar keeps the link by resource and time, which the new field `fallback` of the link names. The entry `@mark1russell7/otel-ts/otlp` has the new type `OtlpExemplar` and the optional field `exemplars` of a number point and a histogram point.
  
  otel-sink: MINOR, because the key of one link changes, and before 1.0.0 a breaking change raises MINOR. otel-ts: PATCH, a new optional type before 1.0.0.
- 48ebf11: docs: the start contract of the sink. The file `capacity-app.json` at the root of the repository tells a lab how to seed a store and start the sink on it, and the README describes it. The code of the package does not change.
- b852702: The entry `/spans` has trace junctions, a third shape beside a parent and a link. `runInJunction()` starts a stub span in the trace of the caller and plans the ids of a new root trace. `continueJunction()` starts that root in the callee. The stub has a forward link to the root, and the root has a back link to the stub. The root takes the planned ids in the tracer providers of `init()`, `/node` and `/node/context`. `plannedIdGenerator()` gives them in a tracer provider that a program makes itself. The constants `ATTR_JUNCTION_ROLE` and `ATTR_JUNCTION_LINK` name the attributes of a junction. The sampler of `/node` decides on a new random id for the root of a caller that is not trusted. PATCH: a new feature before 1.0.0.

## 0.18.0

### Minor Changes

- 6278a88: The sampler of the entry `/node` does not follow the sampled flag of a caller that is not trusted. Such a caller is one that `incomingContext` read with trust `"trace"`, the default, also through `runInIncomingSpan`. Before, an outside caller forced the sampling of each request with the flag `01`, and each sampled trace costs money at its store. Now the service decides as for a new trace of its own, with its ratio, and the span keeps the trace id of the caller. The flag `00` of such a caller does not stop the sampling. A caller with trust `"all"` does not change. A service that follows the decision of its caller must give trust `"all"` to that caller. MINOR before 1.0.0: a change of behavior.

### Patch Changes

- c85f4a7: The entry `/spans` gets the trace of an event. `eventTrace()` gives the `traceparent` and `tracestate` of the active span for the Distributed Tracing extension of CloudEvents. `runInEventSpan(event, fn)` runs the work of a consumer in a CONSUMER span with a link to the span of the producer, not as its child. The span has the attributes `cloudevents.event_id`, `cloudevents.event_source` and `cloudevents.event_type`. `eventLink(event)` gives that link for a batch span. The entry `/semconv` gets the five names of CloudEvents.

## 0.17.1

### Patch Changes

- ccce8c9: A logger of `diagnostics()` of the entry `/log` follows the global logger provider. Each record goes to the provider of that moment. Before, the logger kept the first provider that it used. Thus the records after a second provider went to the stopped one. PATCH: a bug fix with no change of the API.
- 380383d: The entry `/page-health` has the new export `toOtlpSpans`. It gives the body of an OTLP/HTTP JSON export of traces (`POST /v1/traces`) for the spans that a page made with no SDK, and it keeps only the attributes of an allow-list. The entry also has the types `PageSpan` and `PageSpanOptions` and the constant `PAGE_SPAN_MAX_VALUE_CHARS`. PATCH: a new feature before 1.0.0.

## 0.17.0

### Minor Changes

- 7c5530e: Each metric point carries its context, as each span and each log record does.
  
  - A point gets the value of each active context key with `cardinality: "low"`. The design had this rule, but only the caller could set the key before.
  - A point gets the `service.version` of the resource. A page with the default version `0.0.0` gets none.
  - A point gets no key with `cardinality: "high"`, as before. The views now also remove `client.address`.
  - An attribute that the caller set stays. An observable instrument has no context, so its points get only the version.
  - `contextAttributes: false` adds no context key to the points. `exportMeterProvider()` has this option too.
  
  SemVer: MINOR. Before 1.0.0, a breaking change raises MINOR. The attributes of each point change, so a query that compares the full set of attributes must change.
- bb513ba: In a page, `init()` starts the browser monitors of the optional peer `@mark1russell7/lag`. They record the lag of the main thread, the long animation frames, the Web Vitals (INP, LCP, CLS and others) and the changes of the page lifecycle. Their metrics go to the meter provider of the instance, so the OTLP export sends them. Their events and spans go to the logger and the tracer of the instance. `shutdown()` stops them.
  
  - The code of the monitors loads with `import()` after `init()`, so the entry chunk of an app does not have it. The CI job `entry-size` measures the start chunks and the lazy chunks of each browser entry, and it fails when a start chunk has the code of lag.
  - Each series of the monitors has the route of the page in `url.template` (the new constant `ATTR_URL_TEMPLATE`). The new option `lagMonitors.routes` is the closed set of its values. A route outside the set becomes `_OTHER`. The option `lagMonitors.route` reads the route; the default is `location.pathname`.
  - A series has no id attribute. The id of the page view stays on the events and the spans of the monitors.
  - `lagMonitors: false` starts no monitor, for an app that starts the monitors itself.
  - The new option `attributes` of `lagDeps()` adds attributes to each value of the meter of lag.
  
  SemVer: MINOR. Before 1.0.0, a breaking change raises MINOR. Two changes can break an app. First, the monitors start by default, so an app that starts them itself gets a second copy until it gives `lagMonitors: false`. Second, the bundler of an app of the main entries resolves the `import()` of lag, so the app must install `@mark1russell7/lag`.

### Patch Changes

- eee102e: `startRuntimeMetrics()` and `withRuntimeMetrics()` of `/node/env` also record the blocks of the event loop. When the optional peer `@mark1russell7/lag` is installed and its entry `/node` has `recordEventLoop()`, the function starts it on the meter `lag`. Then `lag.event_loop.blocks` and `lag.event_loop.block.duration` go to the meter provider of the service, with no code in the service. An older lag records no block, and the start does not fail. With neither optional peer, `startRuntimeMetrics()` gives `undefined`, as before.
  
  SemVer: PATCH. Before 1.0.0, a new feature raises PATCH. No signature changes.

## 0.16.9

### Patch Changes

- 95116e5: A new entry `/node/profile`: CPU profiles of a Node program, sent as OTLP profiles.
  
  - `startNodeProfiles()` captures 10 s in each minute with the Profiler of `node:inspector`, with a sample each 10 ms. It sends each capture as OTLP profiles JSON to `/v1development/profiles` of `OTEL_EXPORTER_OTLP_ENDPOINT`. With no endpoint, or with `OTEL_PROFILES_EXPORTER=none`, it starts nothing.
  - `captureCpuProfile()` gives one capture, and `cpuProfileToOtlp()` converts a CPU profile of V8 to OTLP profiles (opentelemetry-proto 1.12.0).
  - The entry `/otlp` has the types of the OTLP profiles JSON, for the sink.
  
  The entry installs no package. A patch: a new feature before 1.0.0, and no other entry changes.

## 0.16.8

### Patch Changes

- 955ef40: Each start gives its logger provider to the two logs APIs of OpenTelemetry JS: the logs API of `@opentelemetry/api` and the package `@opentelemetry/api-logs`. The starts are `init()`, `startNodeTelemetry()` with export on, and `startNodeContext()` with a logger provider.
  
  Before, a start registered its provider in `@opentelemetry/api` only. A library that logs with `@opentelemetry/api-logs` got the no-op logger, and its log records went nowhere. After this change, a log record of each API gets the same processors. It has the trace id and the span id of the active span, and the context keys of `withContext`.
  
  - The two APIs get the same provider object, so a record is there one time.
  - The global of `@opentelemetry/api-logs` has a `Symbol.for` key. One write serves each copy of the package in a program, and otel-ts imports no new package.
  - A provider that the program set first in `@opentelemetry/api-logs` stays. The stop of a start removes only its own provider.
  - A limit: a logger that a module took from `@opentelemetry/api-logs` before the start stays a no-op logger. Take that logger at the call or after the start.
  
  A change of behaviour: a library that logs with `@opentelemetry/api-logs` wrote nothing before. After this change, its records go to the logger provider of the start and to its exporters.
  
  The tests use `@opentelemetry/api-logs` as a development dependency. A patch: a fix with no change of the exports, before 1.0.0.

## 0.16.7

### Patch Changes

- 16f4809: Two new entries for the spans of the shared libraries.
  
  - `/spans` has three helpers. `captureLink()` gives the active span as a W3C `traceparent`, to store with a queued job. `runInLinkedSpan()` runs work in a new trace with a link to each cause: a queue, a batch, a detached job or a tick of a loop. `tracedFetch()` runs a fetch in a CLIENT span with the HTTP names of the conventions. It sends `traceparent` only to the permitted hosts, and keeps secrets out of `url.full`.
  - `/semconv` has the names of the semantic conventions 1.45 for HTTP, RPC, databases and messaging, with no import. A test compares each value with `@opentelemetry/semantic-conventions`.
  
  The rule for a parent or a link is in section 9 of the context design. A patch: new exports only, before 1.0.

## 0.16.6

### Patch Changes

- aa9d08d: The entry `/context` has one shared set of context keys: `COMMON_CONTEXT_KEYS`, with `enduser.id`, `session.id`, `request.id` and `record.id`. Each key has high cardinality and goes in the baggage of internal calls only. The keys are always defined, so `withContext` takes them with no call of `defineContextKeys`. `extendContextKeys` adds the keys of a program part to the set, and it refuses a name that the set has already.
  
  The starts copy the context keys to each span and each log record by default: `init()`, `startNodeTelemetry()` with export on or off, and `startNodeContext()`. The option `contextAttributes: false` installs no processor of the context keys. `exportSpanProcessors()` and `exportLoggerProvider()` have the same option. In the browser, one processor writes `session.id` and the context keys, and a `session.id` of `withContext` wins over the session of the page. A metric gets no common key: the existing metric view removes each key of high cardinality.
  
  A change of behaviour: before, `startNodeContext()` and `startNodeTelemetry()` with export off added no context key to a span or a log record. After this change, a span or a log record made in `withContext` gets them. Give `contextAttributes: false` to keep the old behaviour.
  
  Patch, not minor: before 1.0.0, a new feature raises the patch. The change adds exports and optional options. The change of the default is also a patch before 1.0.0.

## 0.16.5

### Patch Changes

- 3ee4c8d: The OTLP JSON types of the entry `/otlp` have the events and the links of a span. The new types are `OtlpSpanEvent` and `OtlpSpanLink`, and `OtlpSpan` has the optional fields `events` and `links`. The sink reads them.
  
  Patch, not minor: before 1.0.0, a new feature with no break raises the patch. The new fields are optional, thus each value that was an `OtlpSpan` stays one.

## 0.16.4

### Patch Changes

- 1b7e50c: page-health: a notice of the browser is not an error of the page. Chrome sends the ResizeObserver loop notice as an `error` event with no error object. Thus `capturePageErrors` gave it a `browser.page.error` record at `ERROR`.
  
  With this change, such an event with a text of `BROWSER_NOTICES` gives a `browser.page.notice` record at `WARN`. The record has its count in the load (`page.notice.count`). A notice gets a record at the counts 1, 10, 100 and so on, so a loop shows as a count that grows. The notices do not use the limit of the errors.
  
  New exports: `BROWSER_NOTICES`, `browserNotice` and the event `PAGE_HEALTH_EVENTS.notice`. PATCH: before 1.0.0, a new feature or a fix raises PATCH.

## 0.16.3

### Patch Changes

- 345b903: The entry `/node/env` has `loggerProviderFromEnv()`: the logger provider of `exportLoggerProvider()` when `OTEL_EXPORTER_OTLP_ENDPOINT` has a value, else `undefined`. A Node service then sends its log records to the endpoint with their severity and trace ids.

## 0.16.2

### Patch Changes

- 396af35: The new entry `@mark1russell7/otel-ts/weaver` gives the samples of OpenTelemetry Weaver from OTLP JSON bodies of logs, traces and metrics. `weaver registry live-check` reads them and compares them with a registry of semantic conventions. The type `OtlpMetric` of `/otlp` gets the optional fields `unit`, `description` and the monotonic flag of a sum. Before 1.0.0, a new feature is a patch.

## 0.16.1

### Patch Changes

- f990e4a: The entry `/otlp` gives the types of the OTLP/HTTP JSON body of traces and metrics, next to the types of logs: `OtlpSpan`, `TracesExport`, `OtlpNumberPoint`, `OtlpHistogramPoint`, `OtlpMetric` and `MetricsExport`. A sender with no SDK uses them.
  
  `@mark1russell7/otel-sink` exports the same names as before. They now come from `@mark1russell7/otel-ts/otlp`. `TracesExport` and `MetricsExport` get the optional field `scope`, as `LogsExport` has.

## 0.16.0

### Minor Changes

- ad0e20b: `init()` writes nothing to the console. With `debug: true`, it emits the configuration as a debug log record of the scope `@mark1russell7/otel-ts`. The first error of an `onBeforeFlush` listener is an error log record of the same scope, and it goes out in the flush that follows. These records go to the logger provider of the instance. The `/log` entry has the new option `provider` of `diagnostics()`: a program that holds its own provider gives it there. The output of `debug` and of the listener error goes to a new place, and a caller can see this change. Thus before 1.0.0 it is a minor change.

## 0.15.0

### Minor Changes

- e02c5fa: The release train: the ranges of @mark1russell7/text change to a version outside the old range. This release has breaking changes.

### Patch Changes

- 9e4bb7c: The new entry `/log` gives a library a logger for its diagnostics: `diagnostics(name)` with `debug`, `info`, `warn` and `error`. Each record goes to the global logger provider, in the active context. The entry imports only `@opentelemetry/api` and `@mark1russell7/text`, so a library installs no SDK. `/error` also exports `redactText`. This is a new feature with no change to the old API, so before 1.0.0 it is a patch.

## 0.14.0

### Minor Changes

- 9ea1c69: The new entry `./page-health` reports the health of a page with no SDK and no Faro. `capturePageErrors()` captures the uncaught errors and the unhandled rejections as error records. `watchPageHealth()` also sends the crashes, discards and hangs of the earlier loads, from the live mark of `page-lifecycle-tracker/live-mark`. It sends a retraction when a reported load continues. `toOtlpLogs()` gives the body of `POST /v1/logs`. The new entry `./otlp` has the types of the OTLP JSON body of logs. The optional peer `page-lifecycle-tracker` is now `^0.1.3`. An install with strict peers and a version from 0.1.0 to 0.1.2 can fail, so this release is a MINOR.

## 0.13.0

### Minor Changes

- 3af91de: The release train: the ranges of @mark1russell7/text change to a version outside the old range. This release has breaking changes.

## 0.12.6

### Patch Changes

- 51cac4d: The `shutdown()` of `withRuntimeMetrics(context)` stops the context first, then the metrics. Before, it stopped the metrics first. Then the last export of the context had no gauges of the runtime, for example `nodejs.eventloop.utilization`. A service that stopped before its first export interval sent no gauge. This is a patch: a bug fix before 1.0.0.

## 0.12.5

### Patch Changes

- 0438f2a: The entry `/node/env` has `withRuntimeMetrics(context)`. It starts the metrics of the Node runtime for a started context and gives a context. Its `shutdown()` stops the metrics, then the context. It is for a host that takes its context synchronously, for example `runProcedureHost()`. This is a patch: a new feature before 1.0.0.

## 0.12.4

### Patch Changes

- dbe76eb: The entry `/node/env` has two new functions for the metrics of a service. `meterProviderFromEnv()` gives the meter provider of `exportMeterProvider()` only when `OTEL_EXPORTER_OTLP_ENDPOINT` has a value, and it loads the metric exporter with `import()`. `startRuntimeMetrics()` records the metrics of the Node runtime, for example `nodejs.eventloop.delay.p99`, with the new optional peer `@opentelemetry/instrumentation-runtime-node`. With no package, it records nothing. This is a patch: a new feature before 1.0.0.

## 0.12.3

### Patch Changes

- 7b1f987: `spanProcessorsFromEnv()` of the entry `/node/env` loads the OTLP trace exporter with `import()`. Before, the load through `require()` added a CommonJS copy of the exporter and of its OpenTelemetry dependencies to an ES module program. In one service, that was 216 modules and 1.2 MB of RSS. The entry `/node/export` exports `preloadOtlpExporters()` for the other async callers.
  
  This is a patch: before 1.0.0, a new export raises PATCH. The synchronous functions keep their behavior.

## 0.12.2

### Patch Changes

- b691ae7: The entries `/node` and `/node/export` load each OTLP exporter only when the variables name its signal and its protocol. A service that sends only spans as OTLP JSON installs only `@opentelemetry/exporter-trace-otlp-http` of the six exporters. A missing exporter package is an error that names the package and the setting that needs it.
  
  The six exporters were optional peer dependencies before this change, and they stay so. Before, the import of `/node/export` failed when any one of them was missing. Thus each setup that worked before works the same.

## 0.12.1

### Patch Changes

- 8d307ad: `startNodeContext()` of the entry `/node/context` takes the option `loggerProvider`. The context registers the logger provider as the global logger provider, and its `shutdown()` flushes and stops it.
  
  The entry `/node/export` has `exportLoggerProvider({ env, exporter })`. Its logger provider has the resource of the spans and the log processors of the entry `/node`. They are the context processor, then one processor for each exporter of `OTEL_LOGS_EXPORTER`. Thus a log record of the API gets the trace context of its call. With no value in `OTEL_EXPORTER_OTLP_ENDPOINT` and no exporter, it gives `undefined`.
- 9e2a59c: `startNodeContext()` stops the meter provider of its factory when the logger provider factory throws. Before this fix, that meter provider went on to export on its timer.
- 6ec1868: The new entry `/node/env` has two functions for a service that reads its export settings from a file. `loadOtelEnv(file)` sets only the `OTEL_` variables of the file that the environment does not have. A missing file sets nothing. `spanProcessorsFromEnv()` loads the exporters of `/node/export` only when `OTEL_EXPORTER_OTLP_ENDPOINT` has a value. The functions are not in `/node/context`, because the memory gate of that entry stays the same.
- 0e9ab10: An automated dependency update changes the shipped files, so this PATCH ships them.
- 43695bc: The build uses TypeScript 7. The source maps of the shipped files change. The JavaScript and the type files do not change.

## 0.12.0

The release train changes the range of `@mark1russell7/text` to a version outside the old range. The public types name @mark1russell7/text, so its new version outside the old range can change them.

### Breaking

- The range `^0.0.20` of `@mark1russell7/text` in `dependencies` does not hold `0.0.21`, so it changes.

## 0.11.2

### Added

- The option `meterProvider` of `startNodeContext()`: a function that makes the meter provider of the service from the resource of the service. The context registers it as the global meter provider, and `shutdown()` flushes and stops it. A part of the program that set the global meter provider first keeps it. With no option, the entry `/node/context` does not change, and it loads no metric package.
- `exportMeterProvider({ env, exporter })` of the entry `/node/export` gives that function. The meter provider has the views of the entry `/node` and one periodic reader for each exporter of `OTEL_METRICS_EXPORTER`, with `OTEL_METRIC_EXPORT_INTERVAL` and `OTEL_METRIC_EXPORT_TIMEOUT`. With no value in `OTEL_EXPORTER_OTLP_ENDPOINT` and no exporter, it gives `undefined`. Thus a service of `/node/context` exports its metrics, for example the runtime metrics of `@opentelemetry/instrumentation-runtime-node`, with no SDK of `@opentelemetry/sdk-node`.
- The new types are `NodeMeterProvider`, `NodeMeterProviderFactory` and `ExportMetricOptions`. The type `OtlpSignal` has `"metrics"`.
- The new optional peer dependency `@opentelemetry/exporter-metrics-otlp-proto`, for the entry `/node/export`.

## 0.11.1

### Added

- `contextOwner()` and `OTHER_SDK` of `/context`: the part of the program that registered the context. It gives the call of otel-ts that holds it, `OTHER_SDK` when a part outside otel-ts registered the global tracer provider, context manager or propagator, or `undefined`. A runner starts the context only on `undefined`, so it does not replace the context of the program or the capture of a test.

## 0.11.0

### Changed (breaking)

- The package depends only on `@opentelemetry/api` and `@mark1russell7/text`. Each SDK, exporter, instrumentation and browser package is an optional peer dependency. Thus a library that imports `/context` installs 3 packages, not 101 (33 MiB). A program installs the packages of each entry that it imports. The README has the table of each entry and its packages, and a test holds the table equal to the imports of each entry.

## 0.10.5

### Added

- The entry `/node/export` has `exportSpanProcessors({ env, exporter })`. It gives the span processors of the entry `/node` for the option `spanProcessors` of `startNodeContext()`: the context processor, then a processor for each exporter of `OTEL_TRACES_EXPORTER`. With no value in `OTEL_EXPORTER_OTLP_ENDPOINT` and no exporter, it gives no processor. Thus a small service or a command line exports its spans with no SDK of `@opentelemetry/sdk-node`. The entry `/node/context` does not change, and it does not load the exporters.

## 0.10.4

### Changed

- The memory bench of the entry `/node/context` is TypeScript (`bench/*.ts`), with types and a test. The API does not change.

## 0.10.3

### Changed

- Each entry of `exports` has the condition `default`, with the file of `import`. Thus `require()` of an entry resolves on Node 22 and later, and it does not stop with `ERR_PACKAGE_PATH_NOT_EXPORTED`.
- The package has an API report, `test/api/public-api.txt`, and the script `check:api` compares it with the build in CI. Thus each change of the public API shows in the diff of a pull request. The API does not change.

## 0.10.2

### Added

- The entry `/call-trace` has `callTrace(options)`. It gives one outgoing call a trace context, also on a page with no SDK. With a valid span in the context, the call is in its trace. Else the call starts a new sampled trace with random ids, in a span that does not record. The result has `headers` (only `traceparent`) for the request, and `context` for `errorRecord()` and `reportError()`. Thus the record of a failed call has the trace id that the server got. The entry depends on `@opentelemetry/api` only.

## 0.10.1

### Added

- The entry `/incoming-span` has `runInIncomingSpan(name, headers, fn, options)`. It starts the handler of an incoming call in a SERVER span. The parent of the span is `incomingContext(headers, { trust })`, so with the default trust "trace" the span continues the trace of the caller and takes no baggage. The options `tracer` and `attributes` are optional. An error of the handler gives the span the status ERROR and passes through. The entry depends on `@opentelemetry/api` only. It is apart from `/context`, so the memory of `/node/context` does not change.

### Changed

- `runInRemoteTrace` and `runInIncomingSpan` use one internal rule for the end and the status of the span. An error of `fn` also gives the status its message.

## 0.10.0

The release train changes the range of `@mark1russell7/text` to a version outside the old range. The public types name @mark1russell7/text, so its new version outside the old range can change them.

### Breaking

- The range `^0.0.19` of `@mark1russell7/text` in `dependencies` does not hold `0.0.20`, so it changes.

## 0.9.1

### Changed

- CI runs the whole check of `@mark1russell7/conventions` (the script `check:conventions`). The rule `no-console` holds the 2 console calls of `src`: a new call fails at once, and the last ones fail from 2026-12-23. No API changes.
- The script `typecheck` also checks the tests and `vitest.config.ts` (`tsconfig.test.json`), and CI runs it.
- CI runs on each commit of `main`, on pull requests and on a manual start. A newer push cancels only the run of a pull request. The same holds for the security scans.
- The Pages site builds again after each release.
- `pnpm-workspace.yaml` sets the trust policy of pnpm (`no-downgrade`), and the dev dependency `@mark1russell7/grafana-infra` is pinned to a commit.

## 0.9.0

The release train changes the range of `@mark1russell7/text` to a version outside the old range. The public types name @mark1russell7/text, so its new version outside the old range can change them.

### Breaking

- The range `^0.0.18` of `@mark1russell7/text` in `dependencies` does not hold `0.0.19`, so it changes.

## 0.8.7

### Added

- The entry `/error-view`: one view of an error record, as a custom element with no framework (E1). It shows the message in plain words, the procedure and the time. Its actions are retry, copy the whole record, report, and open the trace. Its details give each id, the context keys and the cause chain.
- Retry and report are events (`otel-error-retry`, `otel-error-report`), so the page decides what they do. `waitUntil(promise)` keeps the retry button busy. Copy writes the text of `errorRecordText()` to the clipboard. When the clipboard refuses, the view opens the text for a manual copy.
- The trace link comes from the attribute `trace-url`, a template with `{traceId}` and `{spanId}`. Only an `http:` or `https:` link shows. With no template or no trace id, the link stays hidden.
- The colors follow the `color-scheme` of the page, and the custom properties `--otel-error-*` change them. The layout works from 320 px. The import registers nothing: call `defineErrorView()` or `errorView(record, options)`.
- `redactErrorRecord(record)` in `/error` redacts a record from another place, for example the JSON of a server. The view and `errorRecordText()` use it, so no secret reaches the view, the copy or a report. A test holds this.
- The site shows the view: "Fail a job" now gives an error view, with retry and a link that opens the trace in the page.

### Changed

- `init()` registers its logger provider as the global logger provider of the API, when it owns the globals (`tracing` on) and `logs` is on. `shutdown()` removes it. A library that logs through the API, for example `reportError()`, then reaches the export of the page, with the trace and the session.

## 0.8.6

### Added

- The entry `/error` makes an error record from the context manager (E1). An error that a page or a service shows as bare text loses its trace, its session and its procedure. The record keeps them.
- `errorRecord(error, options)` gives plain JSON: the name, the message and the code, the cause chain (`cause`, then the `errors` of an `AggregateError`, with no loop and at most 8 causes), the trace and span id of the active span, the values of the context keys, the procedure with the digest of its input, and the time. It never throws.
- Each text of the record goes through the redaction of `@mark1russell7/text/redact`. The stacks stay out unless the option `stacks` asks for them.
- `reportError(error, options)` makes the record, emits one log record of severity ERROR in the same context, and marks the active span as failed. The view, the log line and the span thus give the same ids. `errorLogAttributes(record)` gives the attributes of that log record.
- `errorRecordText(record)` gives the text to copy or to put in a report: the message, each id, the causes and the JSON.
- The entry needs only `@opentelemetry/api` and `@mark1russell7/text`. A test holds this rule. otel-ts now depends on `@mark1russell7/text`.

## 0.8.5

### Added

- The entry `/pull` reads the metrics of a process when the program asks (C26). It has `PullMetricReader`, `metricReadings` and `collectReadings`.
- `PullMetricReader` is a metric reader with no timer and no export. Its temporality is an option, and the default is `"cumulative"`.
- `metricReadings` gives the readings `{ series, at, value }` of one collection. Each set of attributes is a series by default. The option `attributes: "sum"` gives one sum for each metric. A histogram gives its count and its sum.
- The entry needs only `@opentelemetry/sdk-metrics`. A test holds this rule, and a gate test runs it on the real SDK.

## 0.8.4

### Added

- The entry `/node/context` with `startNodeContext()`: the context of a Node service that exports nothing. It registers AsyncLocalStorage, the propagator of otel-ts and a tracer provider with the resource of the service. Each span gets a trace id. It loads no SDK of `@opentelemetry/sdk-node`, no exporter and no instrumentation. A test holds this rule.
- `startNodeContext()` takes `spanProcessors`, so a test can capture the spans of the service. Its `shutdown()` flushes the processors before the stop of the provider: the stop of the provider alone does not wait for an export of a `SimpleSpanProcessor`.
- The workflow `measure-memory.yml`: a memory gate in CI. Each arm is a fresh process: the bare `@opentelemetry/api`, `/node/context` and `/node` with export off. The gate holds the bytes that `/node/context` adds to the bare API. Each run uploads its raw records.

### Changed

- `startNodeTelemetry()` with export off starts no SDK. It registers the context with the code of `startNodeContext()`, so the two paths cannot drift. The instrumentations and the loader hook stay. Two details change with export off: the tracer provider has the default sampler of the SDK (parent-based, always on) and does not read `OTEL_TRACES_SAMPLER`, and no logger provider is registered (a log record goes nowhere, as before).
- otel-ts depends on `@opentelemetry/context-async-hooks`, the AsyncLocalStorage context manager of the SDK.

## 0.8.3

### Fixed

- `startNodeTelemetry()` in the entry `/node` gives each span a trace id with export off, as its doc tells. Before, each span had the trace id zero and recorded nothing. The SDK registers its tracer provider only for a list of span processors that is not empty, and export off gave an empty list. Thus the log lines of a service had no trace id. The same fix applies with export on and `OTEL_TRACES_EXPORTER=none`. Nothing leaves the process with export off.

## 0.8.2

### Added

- `startNodeTelemetry()` in the entry `/node` takes `resourceAttributes`: the attributes of the resource of the service, for example `service.version` and `service.instance.id`. They win over the detected attributes and over `OTEL_RESOURCE_ATTRIBUTES`. Before, a `service.instance.id` of the service lost to the random id of the detector of the SDK.
- The README tells how a service of `@mark1russell7/service` starts telemetry: `stopOnSignals: false`, and `shutdown()` in the stage `flush the output`. Two tests show why: with `stopOnSignals: true`, the context goes at the signal, while the service still drains its requests.

## 0.8.1

### Fixed

- `incomingContext()` with trust `"trace"` (the default) keeps only the span context of the caller, as its doc tells. Before, it removed only the W3C baggage. A propagator of the program that reads the baggage header, or another header, into a key of its own then kept that key on a call that is not trusted. With the propagator of otel-ts, the result does not change.

## 0.8.0

### Changed (breaking)

- otel-ts uses OpenTelemetry JS 3.x: `@opentelemetry/sdk-trace`, `sdk-logs` and `sdk-metrics` 3.1, and the exporters and the instrumentation 0.301.
- The processors of the entries are processors of the 3.x SDK. Give them to a 3.x provider. A provider of the 2.x SDK does not take them.
- `startNodeTelemetry()` in the entry `/node` takes a `traceExporter` and a `logExporter` of the 3.x SDK. The optional peer `@opentelemetry/sdk-node` is now `>=0.300.0 <0.400.0`.
- `getLogger()` gives the `Logger` of `@opentelemetry/api`, because the logs API is in `@opentelemetry/api` 1.10. `@opentelemetry/api-logs` is not a dependency now.
- The minimum version of Node.js is 22.15, the minimum of the 3.x SDK (`engines`).

### Changed

- The tracer provider of 3.x has no `register()`. So `init()` sets the global tracer provider, the context manager and the propagator itself. The behavior does not change.

## 0.7.7

### Fixed

- The package builds with `@opentelemetry/api` 1.10. That version ships separate CommonJS and ES module types, and the CommonJS types of Faro did not take the ES module `trace` and `context`. No change to the behavior or the API.

## 0.7.6

### Added

- `incomingContext(headers, { trust })` in the entry `@mark1russell7/otel-ts/context`: the context of an incoming call, for its handler. The registered propagator reads the trace context and the baggage from the headers, from the root context. The headers are a record of `node:http` (a name in any case, a value or a list) or the `Headers` of Fetch (docs/CONTEXT-DESIGN.md, section 5).
- The option `trust` is `"all"` (the trace and the baggage), `"trace"` (the trace only) or `"none"` (the root context, for a public edge). The default is `"trace"`, the safe value. The types `IncomingTrust`, `IncomingContextOptions`, `IncomingHeaders` and `IncomingHeaderRecord` are new too.

## 0.7.5

### Fixed

- The package no longer ships `dist/.tsbuildinfo`, the build cache of `tsc`. The file changed on each build, also after a bump of a dev dependency, so the release of an unchanged version stopped. No change to the code or the API.

## 0.7.4

### Fixed

- With `faroCollectorUrl`, each export of the OTLP exporters made a fetch span, and the next export sent that span. The exporters send with `fetch.__original`, so that the fetch instrumentation does not see them. The request monitor of Faro replaced `fetch()` with a wrapper without `__original`. Now `init()` gives that wrapper the `__original` of the fetch that Faro replaced.

## 0.7.3

### Added

- The entry `@mark1russell7/otel-ts/lag`, with `lagDeps()` (decision D7). One call gives the monitors of `@mark1russell7/lag` the meter, the logger, the event sink and the span sink of an instance. `connect()` records the values of the monitors before each flush of the instance. Thus an app does not connect them by hand. The adapters are the adapters of lag. `@mark1russell7/lag` 0.4.2 or later is a new optional peer dependency, and no other entry imports it.

## 0.7.2

### Fixed

- `outgoingTraceparent()` and `runInRemoteTrace()` accepted a `traceparent` whose trace id or span id has only zeros. Such a value is not valid in W3C Trace Context. Now they check the value with `isSpanContextValid()` of `@opentelemetry/api` (decision D7). `outgoingTraceparent()` refuses the value, and `runInRemoteTrace()` only runs the function.
- `outgoingTraceparent()` gave a header of a later version (for example `01`) back with its extra fields. Now it gives the header in the form of version `00`, as W3C Trace Context tells a receiver to send it on.

## 0.7.1

### Fixed

- When a part of `init()` failed after the claim of the context (the tracing, the metrics, the logs, Faro or the page handlers), the claim stayed. `init()` gave no instance, so nothing could call `shutdown()`, and each later `init()` or `startNodeTelemetry()` of the program threw "The context is registered already by init()". Now `init()` stops the providers that started, removes the globals of the context, gives back the claim, and throws the error.
- `startNodeTelemetry()` with an `importMetaUrl` whose loader hook did not resolve kept the claim of the context. Now it gives back the claim, so a next start can operate.
- The SIGTERM and SIGINT listeners of `startNodeTelemetry()` stayed after `shutdown()`. After a new start, a signal ended the process before the new SDK flushed: the new listener counted the old one as a listener of the service, and the old one raised the signal at once. Now `shutdown()` removes the listeners, and a listener of otel-ts is never counted as a listener of the service.
- An empty `OTEL_EXPORTER_OTLP_<SIGNAL>_PROTOCOL` or `OTEL_EXPORTER_OTLP_PROTOCOL` was an error at the start. Now an empty variable is not set, as in the OpenTelemetry specification.

## 0.7.0

### Breaking changes

- Faro has no tracing of its own. `init()` no longer gives Faro the `TracingInstrumentation` of `@grafana/faro-web-tracing`, and otel-ts no longer depends on that package. The traces go only through the OTLP exporter of otel-ts, so the Faro collector gets no traces. Before, with `tracing: false` and `faroCollectorUrl`, Faro sent its own traces to its collector. Faro still sends the errors, the logs, the Web Vitals and the views.

### Fixed

- With `faroCollectorUrl`, each `fetch()` and each XHR request had two spans. The `TracingInstrumentation` of Faro wrapped `fetch()` and XHR a second time with the global tracer provider, which is the provider of otel-ts. Its own tracer provider, propagator and context manager did not register, because otel-ts registers first. Now each request has one span.
- Each request of Faro to its collector had a span. The fetch and XHR instrumentations of otel-ts now ignore the URL of the Faro collector.
- An error or a log of Faro has the trace and the span of its context: Faro reads the context of otel-ts (`faro.api.initOTEL()`).

## 0.6.0

### Breaking changes

- The fetch and XHR spans use the stable HTTP semantic conventions, from `instrumentation-fetch` and `instrumentation-xml-http-request` 0.223 (through `auto-instrumentations-web` 0.68). The span name is the method (`GET`), not `HTTP GET`. The attributes are `url.full`, `http.request.method`, `http.response.status_code`, `server.address` and `server.port`, not `http.url`, `http.method`, `http.status_code` and `http.host`. Change the queries, dashboards and alerts that use the old names. The OpenTelemetry packages have no option for the old names.

### Security

- The OpenTelemetry packages move to the 2.12 and 0.223 lines: `@opentelemetry/core` `^2.12.0` (and `resources`, `sdk-metrics`, `sdk-trace-base`, `context-zone`, `sdk-trace-web`), the exporters, `instrumentation`, `sdk-logs` and `api-logs` `^0.223.0`, `auto-instrumentations-web` `^0.68.0` and `instrumentation-long-task` `^0.67.0`. Before 2.8.0, the W3C baggage propagator of `@opentelemetry/core` could allocate memory with no limit for a large `baggage` header (GHSA-8988-4f7v-96qf). The propagator of otel-ts uses it.
- `@grafana/faro-web-sdk` and `@grafana/faro-web-tracing` move to `^2.13.0`. The earlier versions brought `@opentelemetry/core` 2.6.0 through `otlp-transformer` 0.213.0.
- Vitest 4.1.12, for the development only (GHSA-qxg6-89mg-rqv8, GHSA-xp26-3454-mjgp).

No change to the TypeScript API of otel-ts.

## 0.5.0

### Breaking changes

- `init()` registers the propagator of otel-ts, as `startNodeTelemetry()` does. The fetch and XHR instrumentations add `traceparent` and `tracestate` to each request that `propagateTraceHeaderCorsUrls` permits, as before. They add `baggage` only to an internal call (`withInternalCall()`), with only the defined context keys. Before, each request to the origin of the page got the whole baggage. To send the context keys to your own API, start its call in `withInternalCall()`.
- A second `init()` with tracing on, before the `shutdown()` of the first, throws. Before, the second call did not register its context manager, and nothing told it. `shutdown()` now also removes the globals of the trace, propagation and context APIs, so a next `init()` registers its own.

### Added

- `init()`: each span and each log record gets the value of each context key of its context. Each metric loses the keys with `cardinality: "high"`.
- `histogramAggregation()` in `@mark1russell7/otel-ts/node`: the aggregation that `OTEL_EXPORTER_OTLP_METRICS_DEFAULT_HISTOGRAM_AGGREGATION` names.

### Fixed

- `startNodeTelemetry()` (0.4.0): the metric view of the context keys replaced the histogram aggregation of each reader. Thus `OTEL_EXPORTER_OTLP_METRICS_DEFAULT_HISTOGRAM_AGGREGATION=base2_exponential_bucket_histogram` gave explicit-bucket histograms. The views now take that aggregation. A reader of `metricReaders` with its own aggregation gets the aggregation of the variable: a view decides the aggregation.

## 0.4.0

### Breaking changes

- `startNodeTelemetry()` registers the context ids also when export is off (no `OTEL_EXPORTER_OTLP_ENDPOINT`): AsyncLocalStorage, the propagator of otel-ts and the metric view. Before, it registered nothing then.
- A second `startNodeTelemetry()` before the `shutdown()` of the first throws. `shutdown()` now also removes the globals of the API, so a next start registers its own.
- The propagator of otel-ts replaces the propagator of `OTEL_PROPAGATORS`: `traceparent` and `tracestate` go on each call, and `baggage` goes only on an internal call, with only the defined context keys.
- With export on, otel-ts makes the span and log processors. `OTEL_TRACES_EXPORTER` and `OTEL_LOGS_EXPORTER` take `otlp`, `console` or `none`, and the OTLP protocol is `http/protobuf` or `http/json`. Another value throws: for grpc, give `traceExporter` and `logExporter`.

### Added

- With export on, each span and each log record gets the value of each context key of its context. Each metric loses the keys with `cardinality: "high"`.
- The option `logExporter` of `startNodeTelemetry()`.
- `exporterNames()` and `otlpProtocol()` in `@mark1russell7/otel-ts/node`: the exporters and the protocol that the `OTEL_*` variables name.

## 0.3.1

### Added

- The entry `@mark1russell7/otel-ts/context`: `defineContextKeys`, `withContext`, `contextValue`, `contextValues`, `contextWith`, `withInternalCall` and `isInternalCall`. It adds context ids in one call, and it depends on `@opentelemetry/api` only. Refer to [Context ids](README.md#context-ids) and [docs/CONTEXT-DESIGN.md](docs/CONTEXT-DESIGN.md).

## 0.2.0

### Breaking changes

- The default of `propagateTraceHeaderCorsUrls` is `[]`: the fetch and XHR instrumentations add the trace headers (`traceparent`) only to the requests to the origin of the page, as OpenTelemetry does. Before, the default was `[/.*/]`, so each cross-origin request got the headers. A server without `traceparent` in `Access-Control-Allow-Headers` refused the preflight, and the request of the app failed. The trace IDs also went to third parties.
- To keep the trace of your own API on another origin, give its origin: `init({ propagateTraceHeaderCorsUrls: [/^https:\/\/api\.example\.com\//] })`. To get the old behavior, give `[/.*/]`.

Refer to [Trace headers to other origins](README.md#trace-headers-to-other-origins).

## 0.1.4

### Fixed

- `startNodeTelemetry()`: at `SIGTERM` and `SIGINT`, a service without a listener of its own now ends after the flush. Before, the listener of `stopOnSignals` removed the default action of Node.js, so the service continued to run until `SIGKILL`, and Ctrl+C had to be pressed two times. The listener now raises the signal again after the flush when no other listener exists. A service with its own listener ends the process itself, as before.
- The `shutdown()` of `startNodeTelemetry()`: a second call waits for the flush of the first call. Before, it returned at once.
- The documentation of the option `env` tells that the SDK reads its exporter settings from `process.env`.

## 0.1.3

### Changed

- The package has the MIT license: the file `LICENSE` and the field `license` in `package.json`. The code does not change.

## 0.1.2

### New

- `runInRemoteTrace()` in each entry: it runs the apply of a remote change in a consumer span whose parent is the `traceparent` of the message. It is the client side of `createTraceEcho()`.

Refer to [Apply a remote change in its trace](README.md#apply-a-remote-change-in-its-trace).

## 0.1.1

### New

- The entry `@mark1russell7/otel-ts/node`: `startNodeTelemetry()` starts OpenTelemetry in a Node.js service. It registers the ES module loader hook of OpenTelemetry before the SDK starts.
- `createTraceEcho()` and `outgoingTraceparent()` in `@mark1russell7/otel-ts/node`: they carry the trace of a write to its echo from a change stream or a queue.
- The entry `@mark1russell7/otel-ts/node/testing`: `startStubCollector()`, a stand-in OTLP collector for a CI check of the spans of a service.
- The optional peer dependency `@opentelemetry/sdk-node`. Only the Node entry uses it.

Refer to [Node.js services](README.md#nodejs-services).

## 0.1.0

### Breaking changes

- `@mark1russell7/otel-ts` keeps the active span with async-browser-context. The default of `contextManager` is `"async"`: the `AsyncContextManager` of async-browser-context. Before this version, the default was `"zone"`.
- `@mark1russell7/otel-ts` does not load zone.js. Before, it loaded zone.js for all values of `contextManager`, also for `"stack"`.
- `contextManager: "zone"` is only in the new entry `@mark1russell7/otel-ts/zone`. zone.js and async-browser-context patch the same functions with different rules, so they cannot share a page. In `@mark1russell7/otel-ts`, `"zone"` makes `init()` throw an error that tells you to import `init` from `@mark1russell7/otel-ts/zone`.
- When `@mark1russell7/otel-ts` loads, the runtime of async-browser-context patches `Promise.prototype.then`, the timers, the event listeners and other callback APIs. This is also true when you set `"stack"`. For a page without patches, use `@mark1russell7/otel-ts/core`.
- Each entry exports its own `OtelTsConfig` and `ContextManagerOption` types, with the `contextManager` values of the entry.

### New

- The `contextManager` value `"async"`.
- The entry `@mark1russell7/otel-ts/zone`: the same API, with zone.js. The default is `"zone"`.
- The entry `@mark1russell7/otel-ts/core`: the same API, without a context library. The default is `"stack"`.
- The type `ContextManagerName`.
- The dependency `async-browser-context` (`^0.2.2`).

Refer to [Context manager](README.md#context-manager).

## 0.0.1

- The first version.
