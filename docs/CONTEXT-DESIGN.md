# One context for logs, metrics and traces

Status: a proposal, 2026-11-08. The items are in [ROADMAP.md](ROADMAP.md), from C1.

## The problem

Mark asked for one context manager: code registers its context ids in one place, the ids go in async storage, and baggage takes them across the network. Today the parts do not join:

| Part | What it does today | What it does not do |
| --- | --- | --- |
| otel-ts, browser entries | Registers async-browser-context (or zone.js) as the context manager. The fetch and XHR instrumentations send `traceparent` and `baggage` to the origin of the page only (0.2.0). | It has no call that adds a context id. It copies only `session.id` to spans and log records. |
| otel-ts, `/node` | `startNodeTelemetry()` starts the NodeSDK. The SDK registers AsyncLocalStorage and the W3C trace context and baggage propagators. | With no OTLP endpoint, the SDK does not start. Then no context manager is registered, `context.with()` keeps nothing, and the logs get no ids. |
| `@procedures/client` | Its own W3C code (`tracing/traceparent.ts`, 61 lines) and its own span records (`tracingInterceptor`). It sends `traceparent` in the metadata of local, HTTP and WebSocket calls. | No OpenTelemetry API, no baggage, no async storage. Its spans do not go to an OpenTelemetry exporter. |
| `@mark1russell7/service` | Runs the service and writes its output. | No trace ids in its logs. Its HTTP and gRPC parts do not read `traceparent`. |
| `@procedures/peer` | Hosts procedures on HTTP, WebSocket and MCP. | It does not run the handler in the context of the caller. |

## The design

### 1. Libraries use the OpenTelemetry API only

`@procedures/client`, `@procedures/peer`, `@mark1russell7/service` and each other library depend on `@opentelemetry/api` only. The API has no dependencies, and it does nothing until a program registers an SDK. This is the rule of OpenTelemetry for libraries.

- A library sends context with `propagation.inject(context.active(), carrier)`.
- A library reads context with `propagation.extract(...)`, and runs the handler in `context.with(extracted, handler)`.
- A library makes its spans with `trace.getTracer("<package name>")`.
- No library registers a context manager, a propagator or a processor. A library that does it is a fault, and a test of the gate finds it (section 6).

So `@procedures/client` does not depend on otel-ts. The browser bundle of a client gets the API only, not Faro and not the SDK.

### 2. otel-ts is the one place that registers

otel-ts is the only package that calls `context.setGlobalContextManager`, `propagation.setGlobalPropagator` and adds span and log processors. Each program calls it one time, at its start:

| Program | Call | Context manager |
| --- | --- | --- |
| Browser page or Web Worker | `init()` (main entry) | async-browser-context (`/zone`: zone.js, `/core`: none or the app's own) |
| Node service | `startNodeTelemetry()` (`/node`) | `AsyncLocalStorageContextManager` of `@opentelemetry/context-async-hooks` |

The change: both calls register the context manager and the propagators **also when export is off**. Then ids go to the logs of a service with no collector. Today `/node` registers nothing when `OTEL_EXPORTER_OTLP_ENDPOINT` has no value.

A second registration is refused with an error that names the first caller. The OpenTelemetry API itself keeps the first registration and only writes a diagnostic message, which nobody reads.

A registration over an SDK outside otel-ts is refused too. Without the error, the stop of otel-ts turns off that SDK.

### 3. One call adds context ids

The entry `@mark1russell7/otel-ts/context` is light: it depends on `@opentelemetry/api` only, so application code and tests can import it in the browser and on Node.

The common keys are always defined, in `COMMON_CONTEXT_KEYS` of this entry. Each program part uses these names, so a query of one id finds the signals of each part:

| Key | What it identifies | Cardinality | Propagate |
| --- | --- | --- | --- |
| `enduser.id` | The person. The name of the semantic conventions (`ATTR_ENDUSER_ID`). | high | internal |
| `session.id` | The session. The name of the semantic conventions (`ATTR_SESSION_ID`). | high | internal |
| `request.id` | One call of a procedure. | high | internal |
| `record.id` | The record or the node that the signal is about. | high | internal |
| `otel_ts.workspace.id` | The workspace of the person. The count of the workspaces has no limit, so the key has high cardinality. | high | internal |
| `client.address` | The network address of the first caller. The name of the semantic conventions (`ATTR_CLIENT_ADDRESS`). The edge sets it. | high | internal |

```ts
import { COMMON_CONTEXT_KEYS, extendContextKeys, withContext, contextValue } from "@mark1russell7/otel-ts/context";

// One time, in the app: its own keys, as data, added to the common keys
export const keys = extendContextKeys(COMMON_CONTEXT_KEYS, {
  "tenant.id": { cardinality: "low", propagate: "internal" },
  "feature.flag": { cardinality: "low", propagate: "none" },
});

// Where the id is known
await withContext({ "enduser.id": user.id, "request.id": call.id }, () => handle(request));

// Anywhere below, in the same async flow
contextValue("enduser.id");
```

- `withContext` puts the values in the baggage of a new context and runs the function in it. The async storage keeps the context through `await`, timers and callbacks.
- A key that no call defined is refused with an error. Thus a typing error does not become a silent new key.
- `extendContextKeys` refuses a key that the base set has already, also with the same rules. Thus each name has one home. `defineContextKeys` defines keys with no base set, and it refuses a common key with other rules.
- The keys are data. The processors (section 4), the propagator (section 5) and the gate (section 6) read the same data.
- The registry adds the common keys at its first read. An import of the entry changes no global.
- `linkedContext(from)` gives a context whose `setValue()` adds one link. `setValue()` of the API copies a map for each value. A library that adds more than one value for each call uses it. At `MAX_CONTEXT_LINKS` links, the next value drops the hidden values.

### 4. Where an id goes

| Signal | Low cardinality key | High cardinality key |
| --- | --- | --- |
| Span attributes | Yes | Yes |
| Log record attributes | Yes | Yes |
| Metric attributes | Yes | **No** |
| Metric exemplars | (none) | (none: see below) |

Each metric point also has the `service.version` of its resource.

- A span processor copies each named key of the baggage to each new span. A log record processor does the same for each log record. These are the same processors as the `session.id` processors (`session-processors.ts`), made general.
- Each start installs them by default: `init()`, `startNodeTelemetry()` (with export on or off) and `startNodeContext()`. The option `contextAttributes: false` installs none. `startNodeContext()` puts the span processor first, unless the processors of the program have one. A logger provider of the program gets the keys on each record before its processors see the record.
- In the browser, one processor writes `session.id` and the context keys. A `session.id` of `withContext` wins over the session of the page. An attribute that the caller set wins over both.
- The automatic spans of a page (its load, a click, a fetch) start outside each call of the app, so `withContext` cannot give them the person. The option `defaultContext` of `init()` gives the values of the context keys for each such span and log record. The order is: an attribute of the caller, `withContext`, `defaultContext`, the session. The values stay in the page: they go in no baggage and on no metric point.
- A log record keeps its context, so it gets the trace id and the span id of the active span with the keys. A record of the diagnostics of `init()` that has no active span gets a span of its own, `otel_ts.diagnostic`. A library does the same with the option `withoutSpan` of `diagnostics()`.
- OpenTelemetry JS has two logs APIs: the logs API of `@opentelemetry/api` (from 1.10) and the package `@opentelemetry/api-logs`. Each API has its own global logger provider. Each start gives its logger provider to the two (`src/logs-api.ts`). Thus a log record of each API has the same processors, the same trace context and the same keys.
- The global of `@opentelemetry/api-logs` has a `Symbol.for` key, so one write serves each copy of the package in the program. A provider that the program set there first stays. The stop removes only the provider of the start.
- A limit: a logger that a module took from `@opentelemetry/api-logs` before the start stays a no-op logger. Take that logger at the call or after the start. A logger of `@opentelemetry/api` or of `diagnostics()` has no such limit.
- A metric attribute of high cardinality makes one time series for each value. Mimir then stores one series for each user. So a view of the meter provider removes each high cardinality key from the metric attributes, and a test holds it. The view also removes each name of `HIGH_CARDINALITY_ATTRIBUTES` of `/metric-keys`: the address and the port of the other side, the full URL and its query, the data of a person, and the id of an error record. These names are not context keys. `url.path` stays, because a service with a fixed set of paths uses it.
- One rule names these keys: `isHighCardinalityKey` of `/metric-keys`. The views use it, and a gate of a program calls `highCardinalityKeysOf` on each point that it reads. Each gate thus has the same list as the views. The rule has its own entry, so `/node/context` does not load the list.
- The same view adds each low cardinality key of the context to each measurement, and the `service.version` of the resource. An attribute that the caller set wins. An observable instrument has no context, so its points get only the version. `contextAttributes: false` adds no context key.
- **Exemplars: none in the SDK.** `@opentelemetry/sdk-metrics` 2.6.1 and 2.12.0 have the reservoir classes (`build/src/exemplar/`), but no aggregator or exporter uses them (read on 2026-11-08). 3.1.1 and 3.2.0 have no exemplar code (read on 2026-11-18 and 2026-12-25). So no metric point carries a trace id. The link from a metric to a trace comes from the storage: the metrics generator of Tempo makes the request rate, error and duration metrics from the spans, with exemplars. This is the link of a metric to its trace, and a part of item C9. Item C16 stays open: when an aggregator of the SDK records exemplars, the meter provider turns them on. The test `test/node/exemplars.test.ts` goes red with that release, and then it is the gate. The sink (`@mark1russell7/otel-sink`) is ready: it keeps the exemplars of each point from a sender that records them, and its link from a metric point to a trace follows them.

### 5. Baggage crosses only trusted calls

The W3C baggage propagator sends each baggage entry on each outgoing request. A user id must not go to a third party. So the rules are:

- `traceparent` goes on each call. It holds only random ids. A call to an untrusted origin gets it only when the existing option `propagateTraceHeaderCorsUrls` (browser) permits it.
- `baggage` goes only on a call to a trusted destination. The propagator of otel-ts injects baggage only when the active context has the mark `internal call`. `@procedures/client` sets the mark around the send of each of its transports. A program can set it with `withInternalCall(fn)`. Each other outgoing call (a fetch of a third party, a database driver) gets no baggage.
- A key with `propagate: "none"` never leaves the process.
- On the server side, `@procedures/peer` extracts baggage only from a caller that passed its token check. An untrusted caller keeps its `traceparent` (the trace joins), but its baggage is dropped.
- A server is the edge of its calls. The option `edgeValues` of `incomingContext()` and of `runInIncomingSpan()` gives the ids that it knows: a new `request.id`, the `client.address` of the connection, and the `enduser.id` of its login check. The value of a trusted caller wins, thus an id is set one time, at the first edge. The sink sets `request.id` and `client.address` on each request in this way.
- A server reads the context of an incoming call with `incomingContext(headers, { trust })` of `/context`. It reads the headers of `node:http` or the `Headers` of Fetch. It starts from the root context. With `trust: "trace"` (the default), only the span context of the caller stays: the baggage goes, and each key that a propagator of the program read goes too. `trust: "all"` keeps the two. `trust: "none"` gives the root context, thus a public edge starts a new trace. The W3C trace context lets a server restart the trace of a caller that it does not trust. A program can have an SDK and no registered propagator. Then the call reads `traceparent`, `tracestate` and `baggage` with the W3C codec of `/context`, with the same trust rules. The codec uses the API only (D2), and nothing registers it.
- The propagator keeps the W3C limits: at most 180 entries and 8192 bytes. A value longer than its key's limit is dropped, not cut.

### 6. The propagation gate

A test helper of the rigor test helpers (the home of test helpers) holds the claim "one id goes everywhere":

1. The test starts an in-memory span exporter, log exporter and metric reader.
2. A client sets `request.id` with `withContext`, then calls a procedure of a server.
3. The handler on the server reads `contextValue("request.id")`, writes a log line and records a metric.
4. The gate reads: the server span has the client span as its parent, with the same trace id; the server span and the log record have `request.id`; the metric has no `request.id` attribute; a third-party call of the handler has no `baggage` header.
5. The gate runs on each transport: local, HTTP, WebSocket, port (a worker), MCP (`_meta`) and the CLI (the variables `TRACEPARENT` and `BAGGAGE` of the OpenTelemetry environment carrier).

The flip test: a transport that drops the header turns the gate red, and a clean copy stays green in the same job. A transport that the gate cannot reach is a "no read" line on the pull request, not a pass.

An event of a log is not a call: its consumer starts a new trace with a link (section 9), and the event carries no baggage. So the claims of the gate for a call (a parent, and the key in the baggage) do not hold for an event. The test `test/node/event-trace.test.ts` holds the claims of a link instead: the span of the consumer is in a new trace, its link names the span of the producer and the event, and a log record of the work is in the span of the consumer. A copy of the event that loses its trace fields fails the test.

### 7. Sampling

- The root of a trace decides: the browser page, or the first service of a call with no `traceparent`. The default is all traces (ratio 1.0). `OTEL_TRACES_SAMPLER_ARG` sets a ratio.
- Each other part follows its parent (`ParentBased`), so a trace is never cut in the middle. The exception is a caller that is not trusted.
- A server does not follow the sampled flag of a caller that it reads with trust `"trace"` (section 5). An outside caller can set the flag on each request, and each sampled trace costs money at its store. The sampler of `/node` with export on decides as for a new trace of the service. The input of that decision is a random id, not the trace id that the caller chose. The span keeps the trace id of the caller. `/node/context` has no ratio and keeps the default of the SDK.
- A log record keeps its trace id and its context keys also when its trace is not sampled. Thus a log line always leads to its request.
- Tail sampling (keep each trace with an error) is a part of the collector, in item C9.

### 8. Storage

`grafana-infra` already has Alloy, Tempo, Loki and Mimir in Docker Compose, for local work. The plan for the home cluster waits on the talk about the home cluster. Until then, the collector and storage are local only. Item C9 adds: the OTLP of Node services, the link from a log line to its trace (a derived field on `trace_id`), the metrics generator of Tempo, and tail sampling.

### 9. A parent or a link

A span connects to the work that caused it in one of two ways. The choice decides what a trace shows, so each library uses the same rule.

**A parent** when the caller waits for the work, or the work is a part of the same request:

- a procedure call, an HTTP call or a database statement that the caller awaits.
- a step of a handler, for example a read, a render or a nested call.
- a retry inside the same call, as a sibling span with `http.request.resend_count` or `procedure.request.resend_count`.

**A link** when the work runs apart from its cause, later or for many causes:

- a job from a queue: the worker span starts a new trace, with a link to the span that queued the job.
- a batch: one span processes the jobs of many requests, with one link to each request.
- a detached job, for example work that continues after the response is sent.
- each tick of a loop or a timer: a new trace for each tick, with a link to the span that started the loop.
- a retry in a new trace, for example a job that a supervisor starts again.

A long trace is hard to read, and a trace with no end grows with no limit. A link keeps each trace short and keeps the path to the cause. The sink stores the links of each span, and the trace view opens the trace at the other end of a link.

The helpers of the entry `/spans`:

- `captureLink()` gives the active span as a W3C `traceparent`. A queue stores it with each job. It holds random ids only.
- `runInLinkedSpan(name, causes, fn, options)` runs the work in a new trace with a link to each cause. A cause can be a `traceparent`, a span context or a link. A cause that is not valid gives no link. With `root: false`, the span is a child of the active span, with the links. An example is the process span of a batch in the trace of its receive.
- `eventTrace(from)` gives the `traceparent` and `tracestate` of the active span, for the fields of an event (the Distributed Tracing extension of CloudEvents). An event gets no baggage: a log keeps it for a long time, and each reader of the log can read it.
- `runInEventSpan(event, fn, options)` runs the work of a consumer of an event in a CONSUMER span with a link to the span of the producer. The producer does not wait for the consumer, so the link is not a parent. The span has the attributes `cloudevents.event_id`, `cloudevents.event_source` and `cloudevents.event_type`. Thus the trace of the consumer names its event, and the trace of the producer shows the consumer in "Linked by". `eventLink(event)` gives the same link, with the event id, for one span that processes a batch of events.
- `tracedFetch(input, init, options)` runs a fetch in a CLIENT span with the HTTP names of the conventions. It sends `traceparent` only to the hosts of `propagateTo` (default: the origin of the page and the loopback hosts). The value of `url.full` has no user name, no password and no secret query values.

The entry `/semconv` has the names of the conventions for HTTP, RPC, databases, messaging and CloudEvents, with the values of `@opentelemetry/semantic-conventions` 1.45. Each library takes the names from it, not from a local copy. A test compares each value with that package.

### 10. A junction

A junction is a third shape, between a parent and a link. The work of the callee continues in its own trace, and the caller keeps a short record of the call in its trace.

- The caller starts a **stub span**: a child of the active span, in the trace of the caller.
- The callee starts a **root span** of a new trace for the remote work.
- The stub has a **forward link** to the root, and the root has a **back link** to the stub. Thus each side finds the other side.

Use a junction when one trace for the two sides is too large, or when the two sides must stay apart:

- a run of hours: the trace of the caller stays short.
- a call across a workspace boundary: each trace follows the access rule of its own side.
- a fan-out to many children: the trace of the caller shows one stub for each child, not each child tree.
- a separate sampling: the root samples as a new trace, so each side keeps its own sampling.

Use a parent when the caller waits for short work of the same request. Use a link when the work has no single caller (a batch, a tick of a loop).

The links go both ways by default. The caller plans the trace id and the span id of the root before the call. Thus the stub writes the forward link at its start, and the root writes the back link at its start. Neither side waits for the other side. The sink indexes each link in both directions, so a link that only one side wrote reads both ways too.

The helpers of the entry `/spans`:

- `runInJunction(name, fn, options)` starts the stub, plans the ids of the root, and gives `fn` the junction as data: `{ root, stub }`, two W3C `traceparent` values. The call sends the junction, or the queue stores it with the job.
- `continueJunction(name, junction, fn, options)` starts the root with the planned ids and the back link. The option `trust` reads as in `incomingContext()`. With "trace" (the default), the root takes the planned ids, and the sampler of `/node` decides on a new random id. With "all", the sampler decides on the planned id. With "none", the root gets new ids and no back link.
- `init()`, `/node` and `/node/context` put the id generator of their tracer provider in a global slot. `continueJunction` gives the planned ids to that generator for the one span start of the root. The junction code stays in `/spans`, so the registration of `/node/context` keeps only the slot, and each other span start does not change.
- `plannedIdGenerator()` is the id generator that gives the planned ids to the root in a tracer provider that a program makes itself. The program gives it as the option `idGenerator`. With another id generator, the root gets new ids. Then the forward link names a trace with no spans, and the back link still joins the two traces.

The stub has the attribute `junction.role` with the value `stub`, and the root has `junction.role` with the value `root`. Each junction link has the attribute `junction.link`, with the value `forward` or `back`. Thus the sink can tell a junction link from the link of a cause.

The sink puts the traces together again: `GET /api/trace/stitched` gives a trace with each trace that continues its work. It follows the links in both directions, so one side of a junction is sufficient. The caller of the route gives the services that the reader does not see. A junction to a trace with only such spans is a closed junction, not an absent one. The trace view of `@mark1russell7/otel-sink-ui` expands a stub in place, and its switch goes between the stitched view and the split view.

One part is not in this repository: the policy as data that picks the shape at each call edge. `@procedures/client` has it in `call-shape.ts`, and its propagation gate checks each edge.

## The decisions to make

| ID | Question | Proposal | Who |
| --- | --- | --- | --- |
| D1 | Where is the home of the context? | **Decided on 2026-11-08 by the maintainer: yes.** otel-ts, with the entries `/context` (light) and `/node` (registers). The map area "Observability and context" has otel-ts as its home (template#262). No new package. | The maintainer (a change of the map) |
| D2 | Do the libraries depend on otel-ts? | No. They depend on `@opentelemetry/api` only (section 1). | This role |
| D3 | Does baggage leave the process on each call? | No. Only on calls with the internal mark (section 5). | This role |
| D4 | Do ids of high cardinality go on metrics? | No, never as attributes. No exemplars in the JS SDK, so Tempo's span metrics give the link (section 4). | This role |
| D5 | Does `@procedures/client` keep its own W3C code and span records? | Its W3C code goes: the API propagator replaces it. `tracingInterceptor` and its `onSpan` records stay for the trace view of the site, and take their ids from the active OpenTelemetry span. | This role, with the owner of client |
| D6 | What does `@procedures/client` do when no program registered an SDK? | **Decided on 2026-11-08 with the client role.** The API propagator then does nothing. So C8 is additive: with an SDK, the client uses the API propagator and the active span. With no SDK, it keeps its W3C code, now `@deprecated`. A later break removes that code only when the site and each private application register an SDK in a released version. | This role, with the owner of client |
| D8 | When is a span a child, and when does it get a link? | **Decided on 2026-12-07 by this role.** A child when the caller waits, or the work is a part of the request. A link for a queue, a batch, a detached job, a tick of a loop and a retry in a new trace (section 9). | This role |
| D9 | How does a junction join its two traces? | **Decided on 2026-12-21 by this role.** With links both ways. The caller plans the ids of the root, so each side writes its link at its start. The trust of the callee decides whether the sampler reads the planned trace id (section 10). | This role |

## What this design does not do

- No new logger. Logs go through the OpenTelemetry Logs API, and a service's own lines get `trace_id` and `span_id` from the active span.
- No change of the browser instrumentations.
- No storage on the home cluster before its talk.
