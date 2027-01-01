# otel-ts

OpenTelemetry and Grafana Faro for TypeScript web apps, with one `init()` call.

Try the [live lab](https://mark1russell7.github.io/otel-ts/). It starts the real `init()` in your browser, and it shows each span, metric and log record as it leaves the package. The data stays in your browser.

## Install

Install the package from npm:

```bash
pnpm add @mark1russell7/otel-ts
```

The npm package contains the compiled `dist/` folder. You do not need a build step.

### The packages of each entry

The package depends only on `@opentelemetry/api` and `@mark1russell7/text`. Each other package is an optional peer dependency. Thus a library that imports `/context` installs no SDK, and a program chooses the SDK. Install the packages of each entry that the program imports:

<!-- entry-peers:start -->
| Entry | The packages to install with it |
| --- | --- |
| `.` | `@grafana/faro-web-sdk`, `@mark1russell7/lag` (on demand), `@opentelemetry/auto-instrumentations-web`, `@opentelemetry/core`, `@opentelemetry/exporter-logs-otlp-http`, `@opentelemetry/exporter-metrics-otlp-http`, `@opentelemetry/exporter-trace-otlp-http`, `@opentelemetry/instrumentation`, `@opentelemetry/instrumentation-long-task`, `@opentelemetry/resources`, `@opentelemetry/sdk-logs`, `@opentelemetry/sdk-metrics`, `@opentelemetry/sdk-trace`, `@opentelemetry/semantic-conventions`, `async-browser-context`, `page-lifecycle-tracker` |
| `./zone` | `@grafana/faro-web-sdk`, `@mark1russell7/lag` (on demand), `@opentelemetry/auto-instrumentations-web`, `@opentelemetry/context-zone`, `@opentelemetry/core`, `@opentelemetry/exporter-logs-otlp-http`, `@opentelemetry/exporter-metrics-otlp-http`, `@opentelemetry/exporter-trace-otlp-http`, `@opentelemetry/instrumentation`, `@opentelemetry/instrumentation-long-task`, `@opentelemetry/resources`, `@opentelemetry/sdk-logs`, `@opentelemetry/sdk-metrics`, `@opentelemetry/sdk-trace`, `@opentelemetry/semantic-conventions`, `page-lifecycle-tracker` |
| `./core` | `@grafana/faro-web-sdk`, `@mark1russell7/lag` (on demand), `@opentelemetry/auto-instrumentations-web`, `@opentelemetry/core`, `@opentelemetry/exporter-logs-otlp-http`, `@opentelemetry/exporter-metrics-otlp-http`, `@opentelemetry/exporter-trace-otlp-http`, `@opentelemetry/instrumentation`, `@opentelemetry/instrumentation-long-task`, `@opentelemetry/resources`, `@opentelemetry/sdk-logs`, `@opentelemetry/sdk-metrics`, `@opentelemetry/sdk-trace`, `@opentelemetry/semantic-conventions`, `page-lifecycle-tracker` |
| `./context` | none |
| `./metric-keys` | none |
| `./incoming-span` | none |
| `./node` | `@opentelemetry/context-async-hooks`, `@opentelemetry/core`, `@opentelemetry/exporter-logs-otlp-http` (on demand), `@opentelemetry/exporter-logs-otlp-proto` (on demand), `@opentelemetry/exporter-trace-otlp-http` (on demand), `@opentelemetry/exporter-trace-otlp-proto` (on demand), `@opentelemetry/instrumentation`, `@opentelemetry/resources`, `@opentelemetry/sdk-logs`, `@opentelemetry/sdk-metrics`, `@opentelemetry/sdk-node`, `@opentelemetry/sdk-trace`, `@opentelemetry/semantic-conventions` |
| `./node/context` | `@opentelemetry/context-async-hooks`, `@opentelemetry/core`, `@opentelemetry/resources`, `@opentelemetry/sdk-trace`, `@opentelemetry/semantic-conventions` |
| `./node/env` | `@mark1russell7/lag` (on demand), `@opentelemetry/instrumentation-runtime-node` (on demand), `@opentelemetry/resources`, `@opentelemetry/sdk-trace` |
| `./node/export` | `@opentelemetry/exporter-logs-otlp-http` (on demand), `@opentelemetry/exporter-logs-otlp-proto` (on demand), `@opentelemetry/exporter-metrics-otlp-http` (on demand), `@opentelemetry/exporter-metrics-otlp-proto` (on demand), `@opentelemetry/exporter-trace-otlp-http` (on demand), `@opentelemetry/exporter-trace-otlp-proto` (on demand), `@opentelemetry/resources`, `@opentelemetry/sdk-logs`, `@opentelemetry/sdk-metrics`, `@opentelemetry/sdk-trace` |
| `./node/testing` | none |
| `./lag` | `@mark1russell7/lag`, `page-lifecycle-tracker` |
| `./lag-profile` | `@mark1russell7/lag` |
| `./pull` | `@opentelemetry/sdk-metrics` |
| `./error` | none |
| `./error-kind` | none |
| `./error-view` | none |
| `./call-trace` | none |
| `./trace-words` | none |
| `./otlp` | none |
| `./page-health` | `page-lifecycle-tracker` |
| `./page` | none |
| `./page-usage` | none |
| `./log` | none |
| `./weaver` | none |
| `./semconv` | none |
| `./spans` | none |
| `./node/profile` | none |
| `./inspector` | none |
| `./inspector-view` | none |
<!-- entry-peers:end -->

An entry loads a package marked (on demand) only when the variables name its signal and its protocol. The main entries load `@mark1russell7/lag` only in a page, after `init()`, when the option `lagMonitors` is not `false`. The bundler of an app resolves each `import()`, so an app of the main entries installs lag also with `lagMonitors: false`.

For example, a Node service that imports `/node/context` installs these packages:

```bash
pnpm add @mark1russell7/otel-ts @opentelemetry/context-async-hooks @opentelemetry/core @opentelemetry/resources @opentelemetry/sdk-trace @opentelemetry/semantic-conventions
```

A test of the package holds this table equal to the imports of each entry.

## Quick start

```ts
import { init } from "@mark1russell7/otel-ts";

const otel = init({
  serviceName: "checkout-web",
  serviceVersion: "1.4.0",
  endpoint: "https://otel.example.com",
});

const meter = otel.getMeter("checkout");
meter.createHistogram("checkout.duration", { unit: "ms" }).record(120);
```

`init()` starts traces, metrics and logs. It sends them to `endpoint` with OTLP over HTTP. The paths are `/v1/traces`, `/v1/metrics` and `/v1/logs`.

`init()` also does these steps:

- It makes one resource for traces, metrics and logs.
- It sets a new `service.instance.id` for each `init()` call.
- It adds the `session.id` attribute to each log record and to each span.
- It exports metrics every 15 seconds.
- It flushes all telemetry each time the page becomes hidden.
- It stops all providers when the browser discards the page.
- It starts Grafana Faro only when you set `faroCollectorUrl`.
- It keeps the active span with async-browser-context. To use zone.js or no context library, import `init` from another entry. Refer to [Context manager](#context-manager).

`init()` also runs in Web Workers. There, it does not start the parts that need a DOM.

## Options

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `endpoint` | `string` | `"http://localhost:4318"` | The OTLP HTTP endpoint. |
| `serviceName` | `string` | `"frontend-app"` | The `service.name` resource attribute. |
| `serviceVersion` | `string` | `"0.0.0"` | The `service.version` resource attribute. |
| `serviceInstanceId` | `string` | A new random UUID v4 for each `init()` call | The `service.instance.id` resource attribute. Refer to [Writer identity](#writer-identity). |
| `contextManager` | `"async" \| "stack" \| ContextManager` | `"async"` | The context manager of the tracer provider. The zone and core entries have other values. Refer to [Context manager](#context-manager). |
| `browserAttributes` | `boolean` | `true` | Puts `browser.brands`, `browser.platform`, `browser.mobile`, `browser.language` and `user_agent.original` (semantic conventions) on the resource, from `navigator`. The attributes of `resourceAttributes` replace them when the key is the same. |
| `resourceAttributes` | `Record<string, string>` | `{}` | More resource attributes. They replace the attributes above when the key is the same. |
| `tracing` | `boolean` | `true` | Starts the trace provider. |
| `propagateTraceHeaderCorsUrls` | `Array<string \| RegExp>` | `[]` (the origin of the page only) | The other origins that get trace context headers. Requests to the origin of the page always get them. Refer to [Trace headers to other origins](#trace-headers-to-other-origins). |
| `metrics` | `boolean` | `true` | Starts the meter provider. |
| `metricsExportIntervalMs` | `number` | `15000` | The time between two metric exports, in milliseconds. Refer to [Metric export](#metric-export). |
| `metricsTemporality` | `"cumulative" \| "delta"` | `"cumulative"` | The aggregation temporality that the OTLP metric exporter requests. |
| `histogramAggregation` | `"explicit" \| "exponential"` | `"explicit"` | The aggregation for histogram instruments. Refer to [Histograms](#histograms). |
| `logs` | `boolean` | `true` | Starts the logger provider. |
| `instrumentDocumentLoad` | `boolean` | `true` | Records document-load spans. This instrumentation needs a DOM. |
| `instrumentFetch` | `boolean` | `true` | Records a span for each `fetch()` request. |
| `instrumentXhr` | `boolean` | `true` | Records a span for each `XMLHttpRequest` request. |
| `instrumentUserInteraction` | `boolean` | `true` | Records user-interaction spans. This instrumentation needs a DOM. |
| `instrumentLongTask` | `boolean` | `true` | Records long-task spans. |
| `lagMonitors` | `boolean | LagMonitorsOptions` | `true` | Starts the browser monitors of `@mark1russell7/lag` in a page, with the route of the page on each series. Refer to [The monitors of lag](#the-monitors-of-lag). |
| `faro` | `boolean` | `true` | Starts Grafana Faro. Faro also needs `faroCollectorUrl` and a DOM. Refer to [Grafana Faro](#grafana-faro). |
| `faroCollectorUrl` | `string` | Not set | The Faro collector URL. Without this URL, Faro does not start. |
| `faroAppName` | `string` | The `serviceName` value | The Faro app name. |
| `sessionTracking` | `boolean` | `true` | Keeps the session ID in `sessionStorage`. Refer to [Sessions](#sessions). |
| `contextAttributes` | `boolean` | `true` | Copies the [context keys](#context-ids) of the active context to each span and each log record. With `false`, only `session.id` of the session goes on them. |
| `defaultContext` | `DefaultContext` | None | The values of the [context keys](#the-person-of-a-page) for each span and each log record that no `withContext()` covers, for example the person of the page. A value is a string, or a function that gives the value of the moment. |
| `debug` | `boolean` | `false` | Emits the configuration as a debug log record of the scope `@mark1russell7/otel-ts` when `init()` runs. |

### Trace headers to other origins

The fetch and XHR instrumentations add the trace context headers (`traceparent`) to the requests to the origin of the page. A request to another origin gets them only when `propagateTraceHeaderCorsUrls` has a match for its URL. A custom header makes the browser send a CORS preflight, so each origin in the list must allow `traceparent` in `Access-Control-Allow-Headers`. Otherwise the browser refuses the request.

To join the spans of your API on another origin to the trace of the page, give that origin:

```ts
init({ propagateTraceHeaderCorsUrls: [/^https:\/\/api\.example\.com\//] });
```

Before 0.2.0, the default was `[/.*/]`: each cross-origin request got the headers, and third-party servers without `traceparent` in their CORS headers refused the requests.

## The returned object

| Member | Description |
| --- | --- |
| `forceFlush(): Promise<void>` | Exports all pending telemetry now. The providers continue to run. |
| `shutdown(): Promise<void>` | Exports all pending telemetry and stops all providers. A second call returns the same promise. |
| `onBeforeFlush(listener: (cause: FlushCause) => void): () => void` | Adds a function that runs before each flush. It gets the lifecycle transition that started the flush, if any. Refer to [Record values before a flush](#record-values-before-a-flush). |
| `getSessionId(): string` | Returns the current session ID. |
| `getMeter(name: string): Meter` | Returns a `Meter` for counters, histograms and gauges. |
| `getLogger(name: string): Logger` | Returns a `Logger` for log records. |

## Context manager

The context manager keeps the active span. A span that starts while a span is active gets the active span as its parent. Set the manager with the `contextManager` option.

zone.js and async-browser-context patch the same functions with different rules. Thus, they cannot share a page. The package has three entries, and each entry loads one context library or none:

| Entry | Context library | `contextManager` values | Default |
| --- | --- | --- | --- |
| `@mark1russell7/otel-ts` | [async-browser-context](https://github.com/mark1russell7/AsyncBrowserContext) | `"async"`, `"stack"`, a `ContextManager` | `"async"` |
| `@mark1russell7/otel-ts/zone` | zone.js | `"zone"`, `"stack"`, a `ContextManager` | `"zone"` |
| `@mark1russell7/otel-ts/core` | None | `"stack"`, a `ContextManager` | `"stack"` |

Each entry exports the same API. Only `init()` and the types `OtelTsConfig` and `ContextManagerOption` are different. Import from one entry in an app.

If you give a name that the entry does not have, `init()` throws an error before it starts. The error tells you which entry has the name. For example, `"zone"` in `@mark1russell7/otel-ts` gives this error:

```text
[otel-ts] contextManager: "zone" is not available in "@mark1russell7/otel-ts". This entry loads async-browser-context, and zone.js and async-browser-context cannot share a page: they patch the same functions with different rules. Import init from "@mark1russell7/otel-ts/zone" in place of "@mark1russell7/otel-ts".
```

| Manager | Where the active span stays |
| --- | --- |
| `"async"` | In synchronous code and in the callbacks of the patched APIs. With the transform, also after `await`. |
| `"zone"` | In synchronous code and in the callbacks of the patched APIs. Not after a native `await`. |
| `"stack"` | Only in synchronous code. A timer callback, a `then` callback and an event listener get no active span. |
| A `ContextManager` | As your manager operates. |

### The default: async-browser-context

`@mark1russell7/otel-ts` imports async-browser-context. When it loads, its runtime patches `Promise.prototype.then`, the timers, the event listeners, the observers and other callback APIs. Thus, a callback gets the active span of the code that registered it:

- A timer callback, for example of `setTimeout` or `requestAnimationFrame`.
- A `then`, `catch` or `finally` callback.
- An event listener. If the code that dispatches the event has no active span, the listener gets the span of the `addEventListener()` call. This is also true for a click of the user.

Import `@mark1russell7/otel-ts` before the other modules of the entry file. Code that keeps a reference to `setTimeout` or to another patched function before the runtime loads does not get the active span.

The runtime patches the page also when you set `"stack"` in this entry. For a page without patches, use `@mark1russell7/otel-ts/core`.

Profilers and the Long Animation Frames API of Chromium show the wrapper `asyncBrowserContextWrapper` of the runtime in place of the callback. With zone.js, they show the wrapper functions of zone.js.

On Node.js, the `node` export condition of async-browser-context selects the native `AsyncLocalStorage`. Nothing is patched, and the active span stays also after `await`. Server-side rendering and tests in Node.js get this entry. A bundler gives a Web Worker the browser runtime, which does not need a DOM.

### Keep the span after `await`

A native `await` does not use code that a library can patch. Thus, without a transform, the code after an `await` gets no active span. The Vite plugin and the Babel preset of async-browser-context change each async function. Then the runtime sets the active span again after each `await`.

1. Add async-browser-context to the dependencies of the app. The transformed code imports `async-browser-context/runtime`, and with pnpm, a module can import only the dependencies of its own package. Use the version range of otel-ts, so that the package manager installs one copy:

   ```bash
   pnpm add async-browser-context@^0.2.2
   ```

2. Add the Vite plugin to `vite.config.ts`:

   ```ts
   import { defineConfig } from "vite";
   import { asyncContext } from "async-browser-context/vite";

   export default defineConfig({
     plugins: [asyncContext()],
   });
   ```

   For other build tools, put the Babel preset `async-browser-context/babel-preset` last in the `presets` list. The [build tools guide](https://mark1russell7.github.io/AsyncBrowserContext/docs/guides/build-tools) gives the setup for webpack, Rollup, esbuild and Next.js.

The transform adds a small cost to each `await` step. The plugin has the options `include` and `exclude`. Use them to transform only the code that needs the active span after `await`. Code without the transform does not get the span of a different operation: after its own `await`, it gets no active span.

Firefox has a fast path for an `await` of a promise. A patch of `Promise.prototype.then` stops this fast path. Thus, with the runtime, each `await` of a promise takes approximately 0.8 µs more in Firefox, also in code without the transform. The patch of zone.js has the same cost. An `await` of a value that is not a promise does not change. If your app awaits many promises in hot code, measure it in Firefox.

Lag's experiment E8 compared the runtime without the transform with zone.js in Chromium, Firefox and WebKit. The runtime kept the active span in each case where zone.js kept it. It used less main-thread time, and it is smaller (5.7 KiB against 12.9 KiB with gzip). The [E8 results](https://mark1russell7.github.io/lag/research/local-experiments) give all the numbers.

### Use zone.js

Import `init` from the zone entry:

```ts
import { init } from "@mark1russell7/otel-ts/zone";

const otel = init();
```

The zone entry loads zone.js through `@opentelemetry/context-zone`. zone.js patches `Promise`, the timers and the event listeners of the page when it loads. The zone entry does not import async-browser-context.

`@opentelemetry/context-zone` is an optional peer dependency of otel-ts, as each package of the browser entries. An app that imports the zone entry installs it with the other packages of the entry (see [The packages of each entry](#the-packages-of-each-entry)). A bundle gets zone.js only through the zone entry.

### Use no context library

Import `init` from the core entry:

```ts
import { init } from "@mark1russell7/otel-ts/core";

const otel = init();
```

The core entry imports no context library, and it patches nothing. Its default is `"stack"`: the `StackContextManager` of OpenTelemetry. You can also give your own `ContextManager`.

## Context ids

The entry `@mark1russell7/otel-ts/context` adds context ids, for example a user id or a request id, in one call. It depends on `@opentelemetry/api` only, so a library and a browser bundle can import it. It registers nothing: `init()` or `startNodeTelemetry()` registers the context manager. The design is in [docs/CONTEXT-DESIGN.md](docs/CONTEXT-DESIGN.md).

The common keys are always defined. `COMMON_CONTEXT_KEYS` holds them, and each program part uses these names:

| Key | What it identifies |
| --- | --- |
| `enduser.id` | The person (`ATTR_ENDUSER_ID` of the semantic conventions). |
| `session.id` | The session (`ATTR_SESSION_ID` of the semantic conventions). |
| `request.id` | One call of a procedure. |
| `record.id` | The record or the node that the signal is about. |
| `otel_ts.workspace.id` | The workspace of the person. |
| `client.address` | The network address of the first caller (`ATTR_CLIENT_ADDRESS` of the semantic conventions). The edge sets it. |

Each common key has `cardinality: "high"` and `propagate: "internal"`. Thus a span and a log record get it, a metric does not, and only an internal call sends it.

A later version sends `request.id` and `record.id` as `otel_ts.request.id` and `otel_ts.record.id`. This version reads the two names in the baggage of a call, and it sends the names of the table. Thus a call between the two versions keeps its values.

1. Run the code that knows the id in a context with it:

   ```ts
   import { withContext, contextValue } from "@mark1russell7/otel-ts/context";

   await withContext({ "enduser.id": user.id, "request.id": call.id }, () => handle(request));

   // Anywhere below, also after await:
   contextValue("enduser.id");
   ```

2. For a key of your program part, add it to the common keys one time, as data. A key that the set has already is an error, so each name has one home:

   ```ts
   import { COMMON_CONTEXT_KEYS, extendContextKeys } from "@mark1russell7/otel-ts/context";

   export const keys = extendContextKeys(COMMON_CONTEXT_KEYS, {
     "tenant.id": { cardinality: "low", propagate: "internal" },
     "feature.flag": { cardinality: "low", propagate: "none", maxLength: 32 },
   });

   await keys.with({ "enduser.id": user.id, "tenant.id": tenant.id }, () => handle(request));
   ```

   `defineContextKeys()` defines keys with no base set.

The rules:

- `cardinality` tells how many values a key has. A key with `"low"` goes on each metric point that the code records in its context. A key with `"high"` never becomes a metric attribute.
- `propagate: "internal"` puts the key in the W3C baggage, for internal calls. `propagate: "none"` keeps the key in the process.
- `maxLength` is the longest value. The default is 256.
- A key that no `defineContextKeys` call defined is an error. A second definition of a key with other rules is an error too.
- An `undefined` or `null` value adds nothing. A value that is not a string, or that is longer than `maxLength`, is an error.
- `contextValues()` gives the value of each defined key. A baggage entry from outside with a key that is not defined is not in it.
- `withInternalCall(fn)` marks the calls that `fn` starts as internal calls. `isInternalCall()` reads the mark.
- `linkedContext(from)` gives a context whose `setValue()` adds one link. `setValue()` of the API copies a map for each value. Use it on a hot path that adds more than one value for each call. At `MAX_CONTEXT_LINKS` (32) links, the next value drops the hidden values, so a loop does not keep its old rounds.
- `incomingContext(headers, { trust })` gives the context of an incoming call, for its handler. It reads the headers of `node:http` or the `Headers` of a Fetch `Request`, from the root context. Start the handler in it: `context.with(incomingContext(req.headers, { trust }), handler)`. The option `trust` tells how much of the context of the caller stays:
  - `"all"`: the trace and the baggage, for a caller that passed its check.
  - `"trace"` (the default): the trace only. The baggage of the caller goes, and each key that a propagator of the program read from the headers goes too. The sampler of `/node` does not follow the sampled flag of this caller (see below).
  - `"none"`: nothing. The call starts a new trace, for a public edge.
  - The option `edgeValues` gives the ids that the server itself knows, for example `{ "request.id": randomUUID(), "client.address": req.socket.remoteAddress, "enduser.id": login.id }`. Each span and each log record of the call has them. The value of a trusted caller wins, so an id is set one time, at the first edge. The rules of `withContext()` hold.
  - The headers can be the environment of a command-line tool: `incomingContext(process.env, { trust: "all" })` reads `TRACEPARENT`, `TRACESTATE` and `BAGGAGE`.
  - A program can have no registered propagator for `traceparent` or `baggage`. Then `incomingContext()` reads the header itself, with the same trust rules. A registered propagator that reads the header keeps its decision.
- The W3C codec reads and writes the trace context and the baggage as text, with `@opentelemetry/api` only. A client library uses it when `propagation.fields()` does not have the field:
  - `extractW3cTraceContext(from, traceparent, tracestate)` and `injectW3cTraceContext(from, carrier)` for the trace context.
  - `encodeW3cBaggage()`, `decodeW3cBaggage()` and `injectW3cBaggage(from, carrier)` for the baggage, with the limits of W3C. They do not read the mark of an internal call. Call `injectW3cBaggage()` only for a destination that can get the baggage.
  - `allowedBaggage(baggage)` keeps only the entries of the defined internal keys.
- `runInIncomingSpan(name, headers, fn, { trust, edgeValues, tracer, attributes })` of the entry `@mark1russell7/otel-ts/incoming-span` starts `fn` in a span of the kind SERVER. The parent of the span is `incomingContext(headers, { trust, edgeValues })`, so the span continues the trace of the caller and has the ids of the edge. Use it for a route that no instrumentation covers, for example a raw route of `node:http`. The entry is apart from `/context`, so `/node/context` does not load it. The span ends when `fn` returns or its promise settles. An error of `fn` gives the span the status ERROR and passes through.
- A caller that is not trusted cannot force sampling. With trust `"trace"`, the sampler of `/node` with export on decides as for a new trace of the service, with its ratio (`OTEL_TRACES_SAMPLER_ARG`). The span keeps the trace id of the caller. The flag `00` does not stop the sampling. The ratio does not come from the trace id of the caller, because the caller chooses that id. To follow the decision of a caller, give it trust `"all"`. This rule does not cover a server that reads the headers with `propagation.extract`, for example the HTTP instrumentation of OpenTelemetry. `/node/context` has no ratio: it samples each new trace, and it follows the flag of each caller.

In the browser, `init()` registers the context when `tracing` is on (the default):

- The context manager of the entry, so a value of `withContext()` stays after `await` (refer to [Context manager](#context-manager)).
- The propagator of otel-ts. The fetch and XHR instrumentations add `traceparent` to each request that [`propagateTraceHeaderCorsUrls`](#trace-headers-to-other-origins) permits. They add `baggage` only to an internal call: start the calls to your own API in `withInternalCall()`.
- Processors that add the value of each context key to each span and each log record. An attribute that the caller sets stays. One processor writes `session.id`: a `session.id` of `withContext()` wins over the session of the page. The option `contextAttributes: false` removes the context keys, and `session.id` of the session stays.
- Metric views that set the attributes of each point. A point gets the `serviceVersion` of the app as `service.version`, and the value of each context key with `cardinality: "low"`. The views remove each key with `cardinality: "high"`, and each name of `HIGH_CARDINALITY_ATTRIBUTES` of the entry `/metric-keys` (for example `client.address` and `url.full`).

#### The person of a page

The automatic spans of a page (its load, a click, a fetch) start outside each call of the app, so no `withContext()` covers them. Give `init()` the person of the page, and each span and each log record has it:

```ts
init({ defaultContext: { "enduser.id": () => login.current?.id } });
```

- `init()` calls the function at each span and each log record, so a login or a logout in the page needs no new `init()`. With `undefined`, the record gets no key.
- An attribute of the caller wins, then `withContext()`, then `defaultContext`, then the session of the page.
- The values go on no metric point and in no baggage. A server reads the person of a call from its own login check, not from the page.
- `init()` throws for a key that is not defined and for a fixed value that is too long. A function that throws, or that gives a wrong value, adds no key: the record stays, and the diagnostics of the API get one warning for each key.

Only one part of a program registers the context. A second `init()` before the `shutdown()` of the first is an error. `shutdown()` removes the registration. With `tracing: false`, `init()` registers no context manager and no propagator.

An SDK outside otel-ts can hold the global tracer provider, context manager or propagator. Then `init()` with tracing, `startNodeTelemetry()` and `startNodeContext()` each throw an error, and that SDK stays on. Stop that SDK before the start, or make the start only when `contextOwner()` gives `undefined`.

`contextOwner()` of `/context` tells which part of the program registered the context. It gives the call of otel-ts that holds it, for example `"startNodeContext()"`. It gives `OTHER_SDK` (`"another SDK"`) when a part outside otel-ts registered the global tracer provider, context manager or propagator, for example the capture of a test. It gives `undefined` when nothing did. A runner that starts the context for a program does it only on `undefined`:

```ts
import { contextOwner } from "@mark1russell7/otel-ts/context";

if (contextOwner() === undefined) startNodeContext({ serviceName: "api" });
```

## Diagnostics of a library

The entry `@mark1russell7/otel-ts/log` gives a library a logger for its diagnostics, in place of the console. It depends on `@opentelemetry/api` and `@mark1russell7/text` only, so the library installs no SDK.

```ts
import { diagnostics } from "@mark1russell7/otel-ts/log";

const log = diagnostics("@example/cache", { version: "1.2.0" });

log.info("the cache is full", { entries: 1000 });
try {
  await refresh();
} catch (error) {
  log.error("the refresh failed", error, { key: "users" });
}
```

- Each record goes to the global logger provider of that moment, in the active context. Thus it has the trace id and the span id of the active span.
- With no provider, a record goes to the no-op logger of the API.
- A timer, a watch of files and the start of a process have no active span. The option `withoutSpan` gives their records a span, so each record has a trace id: `diagnostics(name, { withoutSpan: (emit) => runInLinkedSpan("my.log", [], emit) })`, with `runInLinkedSpan` of `@mark1russell7/otel-ts/spans`.
- A library can make its logger when its module loads. The records also arrive after the program registers a provider, or replaces one.
- `error()` puts the error record of the cause in the attributes: `exception.type`, `exception.message` and `otel_ts.error.record.id`. It gives the record. It does not mark the active span as failed, because the caller decides that.
- Each text goes through the redaction of the error record.
- `enabled(level)` tells if the provider takes the records of a level. Use it before the attributes of a record cost much to make.

## Trace ids in a text log

A service that prints its log as text puts the trace id and the span id of the active span at the end of each line. The entry `@mark1russell7/otel-ts/trace-words` has the one form of these words. It depends on `@opentelemetry/api` only.

```ts
import { withTraceWords } from "@mark1russell7/otel-ts/trace-words";

const log = withTraceWords((line) => process.stdout.write(`${line}\n`));
log("the job starts"); // the job starts trace_id=0af7651916cd43dd8448eb211c80319c span_id=b7ad6b7169203331
```

- `traceWords()` gives only the words, with one space at the start. With no active span, it gives the empty text.
- `withTraceWords(log)` passes the other arguments of the log through, for example a severity.

## Error records

The entry `@mark1russell7/otel-ts/error` makes a record of an error with the ids of its context. A view, a copy, a report and a log line then use the same record. It depends on `@opentelemetry/api` and `@mark1russell7/text` only, and it needs no SDK.

```ts
import { reportError, errorRecordText } from "@mark1russell7/otel-ts/error";

try {
  await save(item);
} catch (error) {
  // One ERROR log record in this context, the span marked as failed, and the record
  const record = reportError(error, { procedure: { name: "items.save", inputDigest } });
  show(record); // the message, the trace id, the context keys and the causes
  await navigator.clipboard.writeText(errorRecordText(record));
}
```

- `errorRecord(error, options)` gives the record only. It reads the active context, or the context in `options.from`.
- The record holds the trace and span id of the active span, the values of the context keys, the procedure, the cause chain and the time. It never holds the input: give the digest of the input, for example the SHA-256 of its canonical JSON.
- Each text goes through the redaction of `@mark1russell7/text/redact`. A stack stays out, unless you give `stacks: true`.
- Without an SDK, the record has no trace id, and the log record goes to the no-op logger of the API.

### The kind of an error

A caller must know what to do with an error, and a query must group the errors. A message can do neither: its text changes, and it can hold data. So each shared library follows one rule:

1. Each error of the library has a **kind** and an **action**. Use a common kind when one fits. Else add a kind of the library, as a word with no data.
2. The span and the log record of the error carry the kind as `error.type`.
3. A caller decides with the action, and not with a match on the message.

The entry `@mark1russell7/otel-ts/error-kind` holds the rule. It depends on `@opentelemetry/api` only.

```ts
import { errorKind, withErrorKind } from "@mark1russell7/otel-ts/error-kind";

// In the library
throw withErrorKind(new Error("The queue is full"), "busy");
throw withErrorKind(new Error("The file is read-only"), { kind: "read-only", action: "report" });

// In the caller
if (errorKind(error)?.action === "retry") await again();
```

| Action | What it tells | The common kinds |
| --- | --- | --- |
| `retry` | The fault can go away alone. Do the same work again later. | `busy`, `timeout`, `unavailable` |
| `stop` | The same call fails again. Change the call, or go on without the result. | `aborted`, `refused`, `invalid`, `not-found`, `conflict` |
| `report` | A person must act: the program or its computer is at fault. | `exhausted`, `corrupt`, `bug` |

- `errorKind(error)` reads the error first, and then its chain of causes. It also knows `AbortError`, `TimeoutError` and the common codes of Node.js, for example `ECONNREFUSED`. It gives undefined when no rule knows the error.
- `errorType(error)` gives the value of `error.type`: the kind, else the name of the class of the error, else `_OTHER`.
- `failSpan(span, error)` marks a span as failed with `error.type`. An `error.type` that the work set before stays.
- `reportError()`, the `error()` of `diagnostics()`, `tracedFetch()` and each function of this package that runs work in a span set `error.type`. The error record has the kind and the action, and the error view shows them.
- To find the failed spans that break the rule, ask the sink with TraceQL: `{ status = error && span.error.type = nil }`.

### The trace of a call with no SDK

The entry `@mark1russell7/otel-ts/call-trace` gives one outgoing call a trace context. It depends on `@opentelemetry/api` only, and it needs no SDK and no context manager.

```ts
import { callTrace } from "@mark1russell7/otel-ts/call-trace";
import { reportError } from "@mark1russell7/otel-ts/error";

const call = callTrace();
const response = await fetch("/map", { headers: call.headers });
// The record has the trace id that the server got
if (!response.ok) reportError(new Error(`HTTP ${response.status}`), { from: call.context, procedure: { name: "GET /map" } });
```

- With a valid span in the active context (or in `options.from`), the call is in the trace of that span.
- Else the call starts a new trace with random ids, in a span that does not record. The trace is sampled, so a server that trusts the caller and has a parent-based sampler records its span. A server that reads the call with trust `"trace"` samples it by its own ratio. Give `sampled: false` to clear the flag.
- `headers` holds only `traceparent`. The call sends no baggage.
- Give `call.context` as `from` to the record. Without a context manager, the active context does not change.

### The view of an error

The entry `@mark1russell7/otel-ts/error-view` shows an error record. It is a custom element with no framework, so each front end can use it.

```ts
import { reportError } from "@mark1russell7/otel-ts/error";
import { errorView } from "@mark1russell7/otel-ts/error-view";

const view = errorView(reportError(error, { procedure: { name: "items.save" } }), {
  summary: "Your change was not saved.",
  retry: true,
  report: "Report",
  traceUrl: "https://grafana.example/explore?trace={traceId}",
});
view.addEventListener("otel-error-retry", (event) => event.detail.waitUntil(save(item)));
view.addEventListener("otel-error-report", (event) => sendReport(event.detail.text));
slot.replaceChildren(view);
```

- In HTML, call `defineErrorView()` one time, then use `<otel-error retry report trace-url="...">` and set its property `record`.
- The element keeps the redacted copy of the record (`redactErrorRecord`), so the view, the copy and a report hold no secret.
- The colors follow the `color-scheme` of the page. Set `--otel-error-bg`, `--otel-error-ink`, `--otel-error-muted`, `--otel-error-rule`, `--otel-error-accent` and `--otel-error-accent-ink` to use the colors of your page.
- With `init()`, the log record of `reportError()` goes to the export of the page, with the trace id and the session.

### The context inspector of a page

The entry `@mark1russell7/otel-ts/inspector-view` adds a panel that shows the context of the page, live. The panel shows these items:

- the active trace id and span id;
- each context key of `defineContextKeys`, with its value and its source;
- the baggage;
- the last spans and log records, with their ids.

A key with no value shows as missing, and the head of the panel gives the count of the missing keys.

```ts
import { recentSignals } from "@mark1russell7/otel-ts/inspector";
import { mountContextInspector } from "@mark1russell7/otel-ts/inspector-view";

const recent = recentSignals();
mountContextInspector({
  keys: ["workspace", "url.template"],
  optional: ["request.id", "record.id"],
  sources: () => [{ name: "router", values: { "url.template": router.template, workspace: router.workspace } }],
  recent,
});
```

- Alt+Shift+C opens and closes the panel. The option `key` sets another key press, and `key: null` adds no listener.
- An open panel reads the context each second (option `refreshMs`). A closed panel does no read.
- The source `context` is the active context of `@opentelemetry/api`. Each source of the option `sources` comes after it. When two sources give different values, the panel shows both.
- Add `recent.spanProcessor` and `recent.logProcessor` to the providers of the page. A page with no SDK calls `recent.addSpan()` and `recent.addLog()`.
- The entry `@mark1russell7/otel-ts/inspector` has the model with no DOM: `inspectContext()` is a pure function of the facts, and `readContext()` reads the facts. A test or a check of a page uses it.
- The colors follow the `color-scheme` of the page. Set the custom properties `--otel-inspector-*` to use the colors of your page.

### The health of a page with no SDK

The entry `@mark1russell7/otel-ts/page-health` reports the uncaught errors of a page. It also reports the crashes, discards and hangs of the earlier loads. It needs no SDK and no Faro.

```ts
import { toOtlpLogs, watchPageHealth } from "@mark1russell7/otel-ts/page-health";

const health = watchPageHealth({
  send: (records) =>
    fetch("/v1/logs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(toOtlpLogs(records, { "service.name": "web" })),
      keepalive: true,
    }),
  buffer: true, // the records of one task go together
  liveMark: { sample: () => ({ domNodes: document.getElementsByTagName("*").length }) },
});
health.liveMark?.action("zoom"); // a short token, never typed text
```

| Event | Severity | When |
| --- | --- | --- |
| `otel_ts.page.error` | `ERROR` | An uncaught error or an unhandled rejection of this load |
| `otel_ts.page.notice` | `WARN` | A notice of the browser on the `error` event, with no error object |
| `otel_ts.page.crash` | `ERROR` | The next load finds the live mark of a load with no clean end |
| `otel_ts.page.discard` | `WARN` | The next load finds the live mark of a discarded load |
| `otel_ts.page.hang` | `WARN` | A visible load holds its Web Lock, but it does not answer |
| `otel_ts.page.crash.retracted` | `INFO` | A load continued after a report of its crash or its discard |

- The live mark comes from `page-lifecycle-tracker/live-mark`. Its README tells the verdicts, the basis of each verdict and the probes.
- Each record has the attribute `otel_ts.page.health.basis`: `error` or `unhandledrejection` for an error, the basis of the live mark for a crash.
- An error record comes from `errorRecord()`, with the trace and span id of the active context. A stack stays out, unless you give `stacks: true`.
- With `buffer: true`, the watch sends the records of one task of the page together, in the next task. It sends them at once when the page hides or ends, and at `stop()`. The second argument of `send` then has `last: true`. Thus 20 errors in one task make one request, not 20. The default is `false`: each record goes to `send` at once.
- The capture limits each message to 300 characters and each load to 20 records. A repeat of an error is not a new record.
- The path of a record has no query string and no hash. The message of an error is the text of the page itself, with the known secrets removed.
- A crash, a discard or a hang has the trace id and the span id of the last active span of its load. Thus its log record opens the trace. The live mark keeps these ids from version 0.1.4 of `page-lifecycle-tracker`. With 0.1.3 the records have no ids. A page that makes its spans with no SDK gives the ids with `liveMark: { trace: () => ({ traceId, spanId }) }`.
- The time of a crash, a discard or a hang is the last beat of its mark. The observed time is the time of the report.
- The watch looks for stale marks one time, at its start. A load that becomes stale later is found by a later load.
- `toOtlpLogs(records, resource)` gives the body of `POST /v1/logs` in OTLP/HTTP JSON. `@mark1russell7/otel-sink` stores it, and `GET /api/events?name=otel_ts.page.*` finds it.
- `toOtlpSpans(spans, { attributes, added, resource, scope })` gives the body of `POST /v1/traces` for the spans that a page made with no SDK. It keeps only the attributes that `attributes` lists, and `url.path` keeps no query string and no hash. `added` is a function of a span. It gives the attributes that the host puts on that span, for example the person that sent it. The page cannot change them. When the function throws for a span, the body leaves out that span, and one error record tells the count and the causes.
- `capturePageErrors()` captures the errors only. Where there is no `document`, the entry registers nothing.
- The entry `@mark1russell7/otel-ts/otlp` has the types of the OTLP JSON body of logs. The sink uses the same types.

### The usage of a site with no third party

The entry `@mark1russell7/otel-ts/page-usage` records which pages people open, how long they look at them, which actions they use, how fast the pages are, and where they fail. The records go to a collector of your own, for example `@mark1russell7/otel-sink` on the same computer. The entry needs no SDK, and it depends on `@opentelemetry/api` only.

```ts
import { toOtlpUsageLogs, watchPageUsage } from "@mark1russell7/otel-ts/page-usage";
import { onCLS, onINP, onLCP } from "web-vitals";

const usage = watchPageUsage({
  routes: ["/", "/orders/", "/orders/{id}/"], // the closed set of the routes
  route: () => location.pathname.replace(/^\/orders\/[^/]+\/$/, "/orders/{id}/"),
  roles: ["owner", "member", "guest"],
  role: () => document.documentElement.dataset.role,
  actions: ["order.open", "order.pay"],
  send: (records, { last }) =>
    fetch("/v1/logs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(toOtlpUsageLogs(records, { "service.name": "shop" })),
      keepalive: last,
    }),
});
for (const on of [onCLS, onINP, onLCP]) on((metric) => usage?.vital(metric));
usage?.action("order.open"); // or a click on <button data-usage-action="order.open">
```

| Event | When | Its attributes |
| --- | --- | --- |
| `otel_ts.usage.view` | A person sees the page for the first time | `otel_ts.usage.view.navigation` |
| `otel_ts.usage.view_time` | The page hides or ends, or the app starts a new view | `otel_ts.usage.view.visible_ms` |
| `otel_ts.usage.action` | An action by its name | `otel_ts.usage.action.name` |
| `otel_ts.usage.error` | An uncaught error or an unhandled rejection | `error.type` |
| `browser.web_vital` | `vital()` gets a metric | The attributes `browser.web_vital.*` of the conventions |

- Each record also has `url.template` (the route), `otel_ts.usage.view.id` (a random id of the view) and `otel_ts.usage.viewer.role`.
- **No person.** The route, the role and the action come only from your lists. A route or a role that is not in its list becomes `_OTHER`. An action that is not in its list makes no record. An error gives its kind or the name of its class, and no message. A property test holds this for the names of persons and of their folders.
- **The view time.** The sum of the `visible_ms` of a view is its view time. A hidden page adds no time.
- **A new view.** A return from the cache of the browser starts a new view. An app with its own router calls `usage.view()` after each change of its route.
- **The sends.** The records of one task go together, in the next task. When the page hides or ends, they go at once with `last: true`.
- **The limit.** A view makes at most 200 records of actions, errors and Web Vitals. `usage.dropped` counts the ones that made no record.
- The full record of an error, with its message and its trace, comes from `/page-health`. A page can use the two entries together.

With otel-sink, `GET /api/events?name=otel_ts.usage.*` gives the records. This LogQL query of `GET /api/logql` counts the views of each route for each day:

```text
sum by (url_template) (count_over_time({service="shop"} |= "otel_ts.usage.view " [1d]))
```
### The first script of a page

The entry `@mark1russell7/otel-ts/page` has the parts that a page needs before its modules, with no SDK. It imports no package. A server puts the two scripts into the head of a page.

```ts
import { pageContextScript, startWatchScript } from "@mark1russell7/otel-ts/page";

const head = `<script>
${pageContextScript({
  name: "pageContext",
  stored: { team: { storageKey: "app-team", source: "the team switcher" } },
  inspector: "/shared/inspector.js",
})}
window.sendReport = (report) => navigator.sendBeacon("/reports", JSON.stringify(report));
${startWatchScript({ name: "startWatch", report: "sendReport", prefix: "ui", sources: ["device", "server"] })}
</script>`;
```

- `window.pageContext.attributes()` gives the attributes for each span of the page: `session.id`, `page.id` and each stored choice. The session is the session of the SDK, with the same storage key and the same idle time.
- `window.pageContext.keys()` gives each key with its source, for an inspector. The keys Alt+Shift+C load the module `inspector` and call its `toggleInspector()`.
- The page calls `window.startWatch.useful("device")` after it drew its first useful content. The report `ui.start` has the times, the requests, the bytes and the long tasks until then. The report `ui.vitals` has the largest paint, the layout shift and the slowest input of the visit.
- `startVitals(report)` gives the Web Vitals of a report: `ttfb` and `fcp` of `ui.start`, and `lcp`, `cls` and `inp` of `ui.vitals`, each with its rating. Give each one to `vital()` of the entry `./page-usage`. It makes the event `browser.web_vital` of the semantic conventions.
- A visit that ends before the content gives a report with the source `none`. A page in a hidden tab gives no report.
- `createPageContext()` and `createStartWatch()` are the same functions for a page with modules.
- `pageTracer(span)` gives a component the function `startSpan()` of a tracer, on the span function of a page. The error of a failed span is its `error.type`, and the message of the status stays on the page.

Load the entry from its files in the server. A build that renames functions breaks the source of the scripts.

## Semantic conventions

The folder `semconv/model` is the registry of the telemetry of otel-ts and otel-sink, over the semantic conventions of OpenTelemetry 1.45.0. It defines our own attributes, events and metrics. CI checks the registry with OpenTelemetry Weaver (`weaver registry check`). CI also compares the samples of `semconv/samples` with the registry (`weaver registry live-check`), and a violation stops the check.

- The tests make the samples from the real record builders, from `init()` in a page and from the Node entries, and pin them. `UPDATE_SEMCONV_SAMPLES=1` writes them again after a change of the telemetry.
- `semconv/model/lag.yaml` has the names of the monitors of lag. A test makes it from the catalog of lag.
- `semconv/model/service.yaml` has the metrics of the service runner `@mark1russell7/service`: the loops, the worker pools and the restarts of the parts. A test of otel-sink makes it, and compares it with the instruments of the installed runner.
- `semconv/model/netdiag.yaml` has the estimates of a network path of `@mark1russell7/netdiag`: the delay, the jitter, the loss, the time-out and the bandwidth, with their units. A test of otel-sink makes it from the catalog of the installed package.
- `semconv/model/sqlite.yaml` has the duration and the attributes of the requests to the worker of checkpoints of `@mark1russell7/sqlite`. A test of otel-sink makes it, and compares it with the telemetry of the installed package.
- A test fails on a captured name that the registry does not have, before CI starts Weaver.
- `semconv/exceptions.json` lists each name that is outside the namespaces `otel_ts.`, `otel_sink.` and `lag.`. Each exception has the rule that it breaks, the reason and the roadmap item that ends it. A test refuses a name with no exception, and it refuses a new exception.
- The service runner owns the namespaces `loop.`, `pool.` and `service.part.`. Only `service.yaml` can define a name in them. In the same way, only `netdiag.yaml` can define a name in `netdiag.`, and only `sqlite.yaml` can define a name in `sqlite.`.
- The entry `@mark1russell7/otel-ts/weaver` gives the samples of Weaver from OTLP JSON bodies of logs, traces and metrics. Thus an app can check its own telemetry in the same way:

```ts
import { weaverSamples } from "@mark1russell7/otel-ts/weaver";

writeFileSync("samples.json", JSON.stringify(weaverSamples([logsBody, tracesBody, metricsBody])));
// weaver registry live-check -r <registry> --input-source samples.json --input-format json
```

## Writer identity

Prometheus and Mimir make the `instance` label from the `service.instance.id` resource attribute. Each SDK instance writes its own metric series. Two SDK instances with the same identity write to the same series. Then Mimir rejects samples, and `rate()` gives incorrect values.

For this reason, `init()` sets a new random UUID v4 for each call. The metrics, logs and traces resources get the same value. The library does not store the value. It does not make the value from the session ID. Each page load and each Web Worker gets a different value.

To set your own value, use the `serviceInstanceId` option. Give each `init()` call a different value. The library replaces an empty string with a random value.

To know the value before `init()` runs, call `createInstanceId()`:

```ts
import { createInstanceId, init } from "@mark1russell7/otel-ts";

const serviceInstanceId = createInstanceId();
const otel = init({ serviceInstanceId });
```

`createInstanceId()` returns a random UUID v4. It uses `crypto.randomUUID()` when that function exists. Browsers supply `crypto.randomUUID()` only in secure contexts: HTTPS pages and `http://localhost`. On other `http://` pages, `createInstanceId()` uses `crypto.getRandomValues()`. Without Web Crypto, it uses `Math.random()`. The session IDs use the same method.

## Sessions

The library adds the `session.id` attribute to each log record and to each span. It reads the current session ID when the log record or the span starts. Thus, the next record shows a new session immediately.

The resources do not get `session.id`. A resource does not change, so it keeps an old session ID after the session changes. On the metrics resource, `session.id` also adds one `target_info` series for each session.

The library keeps the session ID and the time of the last activity in `sessionStorage`. A session ends after 30 minutes without activity. Activity is a log record, a span, a `getSessionId()` call or an `init()` call. The next activity then starts a new session with a new ID.

Some contexts have no usable `sessionStorage`. Examples are Web Workers, sandboxed iframes and a full storage quota. In these contexts, the library keeps the session in memory, with the same 30-minute limit.

If you set `session.id` on a log record or a span, the library keeps your value. Use this for a `session.end` event of the previous session.

When `sessionTracking` is `false`, each `init()` call gets one new random session ID. The library does not store this ID, and the ID does not change.

In Loki, find the attribute as the `session_id` structured metadata. In TraceQL, use `span.session.id` instead of `resource.session.id`.

## Histograms

By default, histogram instruments use explicit-bucket histograms. All OTLP backends can store them. The bucket boundaries come from the `advice` of the instrument, or from the SDK defaults.

To use base-2 exponential histograms, set `histogramAggregation` to `"exponential"`:

```ts
const otel = init({ histogramAggregation: "exponential" });
```

This setting applies to all histogram instruments. The library then ignores `advice.explicitBucketBoundaries`. Counters and gauges do not change. The library sets the aggregation through the `aggregationPreference` option of the OTLP metric exporter.

Mimir stores each exponential histogram as one native-histogram series. An explicit-bucket histogram uses one series for each bucket, and one series each for `_sum` and `_count`.

Mimir must accept native histograms. Make sure that the limits of the tenant set `native_histograms_ingestion_enabled` to `true`:

```yaml
limits:
  native_histograms_ingestion_enabled: true
```

Without this setting, you lose the histogram data. If your backend cannot store native histograms, keep the default `"explicit"`.

To query a native histogram, use the series name without the `_bucket` suffix:

```promql
histogram_quantile(0.95, sum(rate(checkout_duration[5m])))
```

The Mimir OTLP settings can add a unit suffix to the series name.

## Metric export

The library exports metrics every 15 seconds. To change the interval, set `metricsExportIntervalMs`. The default was `60000` before this version.

The library also flushes all telemetry each time the page becomes hidden. Thus, you do not lose the data of the last interval of a page.

A shorter interval sends more samples. Each series then costs more in Mimir and in Grafana Cloud. Use an interval of 15 to 30 seconds.

By default, the exporter requests cumulative temporality. In its default configuration, Mimir rejects delta sums and delta histograms. Keep `metricsTemporality` at `"cumulative"` for Mimir and Prometheus.

## Read metrics when you ask

The entry `/pull` reads the metrics of a process at the times that the program chooses. A lab run, for example, reads them after the start and after each pass. The entry starts no SDK and sends nothing.

```ts
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";

const reader = new PullMetricReader();
const provider = new MeterProvider({ readers: [reader] });
provider.getMeter("app").createCounter("requests").add(1, { route: "/a" });

const { readings, errors } = await collectReadings(reader, Date.now());
// readings: [{ series: 'requests{route="/a"}', at: "2026-11-24T12:00:00.000Z", value: 1 }]
```

- `PullMetricReader` has no timer and no export. Give it to a `MeterProvider`, or to the SDK as a metric reader.
- The option `temporality` is `"cumulative"` (the default) or `"delta"`. With `"delta"`, counters and histograms give the change after the last collection.
- With the option `dropGoneGauges: true`, an observable gauge has only the sets of attributes that its callbacks gave after the last collection. By default, the reader repeats the last value of a thing that is gone.
- Each set of attributes is a series. With `{ attributes: "sum" }`, each metric is one series, the sum over its attributes.
- A histogram gives the series `<name>.count` and `<name>.sum`.
- `errors` is the count of the callbacks that failed in the collection.

## Page lifecycle

The library follows the state of the page with [`page-lifecycle-tracker`](https://github.com/mark1russell7/page-lifecycle-tracker). It uses the tracker that the page shares (`getPageLifecycle()`), and it subscribes in the `export` phase:

- To `hidden`: The library flushes all telemetry. This transition occurs at each tab switch. The providers continue to run.
- To `frozen`: The browser freezes the page, or the page goes into the back/forward cache (`pagehide` with `persisted`). The library flushes all telemetry.
- To `terminated`: The browser discards the page (`pagehide` without `persisted`). The library stops all providers.

The tracker does not listen to `beforeunload` or `unload`. These events can prevent the back/forward cache.

### Record values before a flush

Some monitors record their values at the end of the page. An example is the final Web Vitals of a page. The order of `pagehide` listeners is not the same in all browsers. Chromium calls `window` listeners in registration order. Thus, a library that stops in its own `pagehide` listener can stop before a monitor records its values.

This library flushes in the `export` phase of the shared lifecycle tracker. A monitor that subscribes to the same tracker in the `observe` phase records its values first, whatever the order of the scripts. [`@mark1russell7/lag`](https://www.npmjs.com/package/@mark1russell7/lag) does this by default.

Values that a monitor keeps until a checkpoint can go out in each flush. Record them in an `onBeforeFlush()` listener:

```ts
import { init } from "@mark1russell7/otel-ts";
import { createBrowserDeps, setupAllMonitors } from "@mark1russell7/lag";

const otel = init({ serviceName: "checkout-web", lagMonitors: false });
const monitors = setupAllMonitors(createBrowserDeps(window, { /* options */ }));
otel.onBeforeFlush(() => monitors.flush());
```

### The monitors of lag

In a page, `init()` starts the browser monitors of [`@mark1russell7/lag`](https://www.npmjs.com/package/@mark1russell7/lag). They record the lag of the main thread, the long animation frames, the Web Vitals (INP, LCP, CLS and others) and the changes of the page lifecycle. Their metrics go to the meter provider of the instance, so the OTLP export sends them with the other metrics. Their events and their spans go to the logger and the tracer of the instance.

The code of lag loads with `import()` after `init()` returns. Thus the entry chunk of an app does not have it, and the start of the page does not wait for it. When the code does not load, otel-ts emits a diagnostic record of severity ERROR.

Each series of the monitors has the route of the page in the attribute `url.template`. Its values are a closed set, so the number of series stays small:

```ts
import { init } from "@mark1russell7/otel-ts";

init({
  serviceName: "checkout-web",
  lagMonitors: {
    // The closed set of the values of url.template
    routes: ["/", "/cart", "/checkout", "/users/:id"],
    // The route template of the router of the app. Default: location.pathname
    route: () => currentRouteTemplate(),
  },
});
```

- A route that is not in `routes` becomes `_OTHER`. With no `routes`, each series has `_OTHER`.
- The value comes from `route()` at the time of the value.
- A series has no id attribute, because an id makes a new series for each session or page view.
- The events and the spans of the monitors have the id of the page view (`lag.page_view.id`). The log records of the instance have `session.id`.
- The OpenTelemetry SDK for JavaScript does not record exemplars yet. Thus a metric value has no link to these ids.

Give `lagMonitors: false` to start no monitor, for example when the app starts the monitors itself.

#### The profile of a phone

The full monitor runs a callback in each animation frame and in each idle period, and a heartbeat each second. A phone pays for them with its battery. The option `profile` selects the monitors:

```ts
init({ serviceName: "checkout-web", lagMonitors: { routes: ["/", "/cart"], profile: "auto" } });
```

| Profile | Monitors |
| --- | --- |
| `full` (default) | Each monitor that the browser supports. |
| `phone` | The lag of the main thread, the long animation frames, the Web Vitals, the lifecycle and one read of the memory each minute. The monitors of the frames, of the idle time, of the queues, of the CPU pressure and of the other tabs do not start. |
| `auto` | `phone` on a phone, and `full` on each other device. |

- The counter `otel_ts.page.lag.starts` has the profile of each start in `otel_ts.page.lag.profile`. Thus a dashboard knows how many pages send the smaller set of series.
- `LAG_PROFILE_PARTS` of the entry `/lag` has the rule of each part, with its cost and its reason.
- The entry `/lag-profile` has the functions of the profile alone. It loads no package at run time, so a page with no SDK can use it. Its types come from `@mark1russell7/lag`.
- An app that starts the monitors itself gives its dependencies to `withLagProfile()`, with the profile of `lagProfileOf(window)`.
- `lagCostGate()` compares a count of the callbacks and the writes of a page with limits. A test of an app can thus fail when the monitors cost more. The default limits are the limits of a phone.

```ts
import { lagCostGate, lagDeps, lagProfileOf, withLagProfile } from "@mark1russell7/otel-ts/lag";

const monitors = setupAllMonitors(withLagProfile(createBrowserDeps(window, lagDeps(otel)), lagProfileOf(window)));

// 20 seconds of a quiet page, with the counts of the test
lagCostGate({ seconds: 20, animationFrames: 1200, idleCallbacks: 0, messages: 0, timers: 4040, peerCalls: 0, storageWrites: 0 });
// { pass: false, failures: ["animationFrames"] }
```

#### Start the monitors yourself

The entry `@mark1russell7/otel-ts/lag` connects the monitors of `@mark1russell7/lag` to an instance in one call. `lagDeps()` gives the meter, the logger, the event sink and the span sink of the instance, with the name `lag`. `connect()` adds the `onBeforeFlush()` listener of the example above.

```ts
import { init } from "@mark1russell7/otel-ts";
import { lagDeps } from "@mark1russell7/otel-ts/lag";
import { createBrowserDeps, setupAllMonitors } from "@mark1russell7/lag";

const otel = init({ serviceName: "checkout-web", lagMonitors: false });
const lag = lagDeps(otel, { attributes: () => ({ "url.template": currentRouteTemplate() }) });
const monitors = setupAllMonitors(createBrowserDeps(window, lag));
lag.connect(monitors);
```

The spans go to the global tracer, which is the tracer of the instance when tracing is on. The option `tracer` gives another tracer, and the option `name` gives another name. The option `attributes` adds its attributes to each value of the meter. Give only attributes with a closed set of values. `@mark1russell7/lag` 0.4.2 or later is an optional peer dependency. An app that imports this entry or a main entry needs it.

The listener gets the cause of the flush. For a page hide, `cause.transition` is the transition of the lifecycle state. For a call of `forceFlush()` or `shutdown()`, `cause.transition` is undefined.

The library calls each listener synchronously before each flush. These flushes include each page hide and the stop at `pagehide`. They also include each `forceFlush()` call and the first `shutdown()` call.

- The listeners run in registration order.
- An error in one listener does not stop the other listeners or the flush.
- The library writes only the first listener error to the console.
- The library does not wait for a promise that a listener returns.
- The listeners do not run after the providers stop.

`onBeforeFlush()` returns a function. Call this function to remove the listener.

## Grafana Faro

Faro starts only if `faro` is `true`, you set `faroCollectorUrl`, and a DOM exists. Without a collector URL, Faro has no destination for its data. Faro then also writes an error to the console. For this reason, the library does not start Faro without `faroCollectorUrl`.

To use Faro, set the collector URL:

```ts
const otel = init({ faroCollectorUrl: "https://faro.example.com/collect" });
```

Faro sends the errors, the logs, the Web Vitals and the views to its collector. otel-ts keeps the traces:

- Faro has no tracer provider and no fetch or XHR instrumentation of its own. Each request has one span, and the traces go only through the OTLP exporter.
- Faro reads the context of otel-ts. An error or a log of Faro has the trace ID and the span ID of the active span.
- The requests of Faro to its collector make no span.

## Web Workers

You can call `init()` in a Web Worker. The library does not use `window` or `document` there. It does not start Faro, document-load spans or user-interaction spans. It does not add page listeners. Call `forceFlush()` or `shutdown()` yourself before the worker stops.

The context managers also operate in a worker. In `@mark1russell7/otel-ts`, the runtime of async-browser-context patches the timers and the promises of the worker.

## Node.js services

The entry `@mark1russell7/otel-ts/node` starts OpenTelemetry in a Node.js service. It is separate from the browser entries and imports no browser library.

Install the SDK, the packages of the entry and the instrumentations in the service. Each OpenTelemetry package is a peer dependency, so the service keeps one version line of them. [The packages of each entry](#the-packages-of-each-entry) gives the full list:

```bash
pnpm add @opentelemetry/sdk-node @opentelemetry/context-async-hooks @opentelemetry/core @opentelemetry/exporter-logs-otlp-http @opentelemetry/exporter-logs-otlp-proto @opentelemetry/exporter-trace-otlp-http @opentelemetry/exporter-trace-otlp-proto @opentelemetry/resources @opentelemetry/sdk-logs @opentelemetry/sdk-metrics @opentelemetry/sdk-trace @opentelemetry/semantic-conventions @opentelemetry/instrumentation @opentelemetry/instrumentation-http
```

Put the start in its own module:

```ts
// instrumentation.ts
import { startNodeTelemetry } from "@mark1russell7/otel-ts/node";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";

export const telemetry = startNodeTelemetry({
  serviceName: "my-service",
  importMetaUrl: import.meta.url,
  instrumentations: [new HttpInstrumentation()],
});
```

Start the service with this module first:

```bash
node --import ./dist/instrumentation.js dist/server.js
```

The instrumentations patch a module when it loads, so this module must load before the modules of the service. In an ES module service, the CommonJS hook does not see a package that an ES module imports. When you give `importMetaUrl`, `startNodeTelemetry()` registers the loader hook of OpenTelemetry (`@opentelemetry/instrumentation/hook.mjs`) before the SDK starts. The hook then patches those imports too.

`startNodeTelemetry()` exports nothing when `OTEL_EXPORTER_OTLP_ENDPOINT` has no value. Set `enabled` to change this. With export on or off, it registers the [context ids](#context-ids):

- AsyncLocalStorage as the context manager, so a value of `withContext()` stays after `await`.
- The propagator of otel-ts: `traceparent` and `tracestate` go on each call, and the context keys go in `baggage` only on an internal call (`withInternalCall()`).
- A metric view that sets the attributes of each point. A point gets the `service.version` of the resource, and the value of each context key with `cardinality: "low"`. The view removes each key with `cardinality: "high"`, and each name of `HIGH_CARDINALITY_ATTRIBUTES` of the entry `/metric-keys` (for example `client.address` and `url.full`).
- A processor that adds the value of each context key to each span and each log record. An attribute that the caller sets stays. The option `contextAttributes: false` installs no such processor, and the metric points then get no context key.

Only one part of a program registers the context. A second `startNodeTelemetry()` before the `shutdown()` of the first is an error. `shutdown()` removes the registration.

With export on, the exporters come from `OTEL_TRACES_EXPORTER` and `OTEL_LOGS_EXPORTER`: `otlp` (the default), `console` or `none`. The OTLP protocol comes from `OTEL_EXPORTER_OTLP_TRACES_PROTOCOL` and `OTEL_EXPORTER_OTLP_LOGS_PROTOCOL`, else `OTEL_EXPORTER_OTLP_PROTOCOL`: `http/protobuf` (the default) or `http/json`. Another name is an error. For grpc, give `traceExporter` and `logExporter`. The metric readers are those of the SDK. The sampler is the one that `OTEL_TRACES_SAMPLER` names, with the rule for a caller that is not trusted. The metric views take the histogram aggregation from `OTEL_EXPORTER_OTLP_METRICS_DEFAULT_HISTOGRAM_AGGREGATION`: `explicit_bucket_histogram` (the default) or `base2_exponential_bucket_histogram`. A view decides the aggregation, so this variable also sets the aggregation of a reader in `metricReaders`.

By default, it stops the SDK and sends the last spans at `SIGTERM` and `SIGINT`. Then, when the service has no listener of its own for the signal, the process ends with the signal, as it does without `startNodeTelemetry()`. When the service has a listener, that listener ends the process. Set `stopOnSignals: false` to add no listener.

The option `resourceAttributes` gives the attributes of the resource of the service, for example `service.version` and `service.instance.id` (the copy of the service). They win over the detected attributes and over `OTEL_RESOURCE_ATTRIBUTES`. `service.name` comes from `serviceName`. The detectors are those of the SDK, from `OTEL_NODE_RESOURCE_DETECTORS`.

### A service that exports nothing

The entry `/node` loads the SDK of `@opentelemetry/sdk-node` and each exporter, also with export off. In a small service, that is a large part of its memory. The entry `@mark1russell7/otel-ts/node/context` registers the same context with no SDK of `sdk-node`, no exporter and no instrumentation:

```ts
import { startNodeContext } from "@mark1russell7/otel-ts/node/context";

export const telemetry = startNodeContext({
  serviceName: "my-service",
  resourceAttributes: { "service.version": "1.2.3", "service.instance.id": "copy-1" },
});
```

- Each span gets a trace id, and a value of `withContext()` stays after `await`.
- The propagator is the propagator of `/node`: `traceparent` on each call, the context keys in `baggage` only on an internal call.
- No span leaves the process. A test gives `spanProcessors` with the exporter of its capture.
- The context keys go on each span and on each log record of `loggerProvider`. The context processor goes first in the span processors, unless the list has one. The option `contextAttributes: false` adds nothing.
- It adds no listener for a signal. Call `telemetry.shutdown()` in the last stage of the service.

`startNodeContext()` and `startNodeTelemetry()` refuse each other: only one part of a program registers the context. Each of them also refuses to start over an SDK outside otel-ts.

To export the spans, the metrics and the logs with no SDK of `sdk-node`, give the processors and the providers of the entry `@mark1russell7/otel-ts/node/export`. Import it only when the program exports:

```ts
import { startNodeContext } from "@mark1russell7/otel-ts/node/context";

const exporting = process.env["OTEL_EXPORTER_OTLP_ENDPOINT"] ? await import("@mark1russell7/otel-ts/node/export") : undefined;
await exporting?.preloadOtlpExporters(process.env);
const meterProvider = exporting?.exportMeterProvider();
const loggerProvider = exporting?.exportLoggerProvider();
export const telemetry = startNodeContext({
  serviceName: "my-tool",
  spanProcessors: exporting?.exportSpanProcessors() ?? [],
  ...(meterProvider ? { meterProvider } : {}),
  ...(loggerProvider ? { loggerProvider } : {}),
});
```

- `preloadOtlpExporters()` loads the OTLP exporters that the variables name with `import()`. Without it, the synchronous functions load each exporter with `require()`. In an ES module program, that load adds a CommonJS copy of the exporter and of its OpenTelemetry dependencies.
- The processors are those of `/node`: the context processor, then one processor for each exporter of `OTEL_TRACES_EXPORTER` (`otlp`, `console` or `none`), with the protocol of `OTEL_EXPORTER_OTLP_PROTOCOL`.
- Each batch processor of `/node`, `/node/export` and the browser entries counts the records that it loses, on the meter provider of the program. In a browser that is the meter provider of `init()`. The counters are `otel.sdk.processor.span.processed` and `otel.sdk.processor.log.processed`. A record that a full queue drops has `error.type` `queue_full`, and a record of a failed export has the name of the error. Thus an alert on `error.type` finds telemetry that is lost. A program that loses no record gets no point from them.
- With no value in `OTEL_EXPORTER_OTLP_ENDPOINT`, `exportSpanProcessors()` gives no processor. The option `exporter` exports to an exporter of the program.
- The meter provider has the resource of the spans and the views of `/node`: a point gets `service.version` and the context keys with `cardinality: "low"`, and no key with `cardinality: "high"`. It has one periodic reader for each exporter of `OTEL_METRICS_EXPORTER`, each `OTEL_METRIC_EXPORT_INTERVAL` ms (default 60000).
- With no value in `OTEL_EXPORTER_OTLP_ENDPOINT`, `exportMeterProvider()` gives `undefined`, and the meters of the API record nothing. The option `exporter` exports to a metric exporter of the program.
- By default, the SDK repeats the last value of an observable gauge for a thing that is gone, for example a removed drive. With `exportMeterProvider({ dropGoneGauges: true })`, an export has only the sets of attributes that the callbacks gave after the last export. Thus the gauge of a gone thing stops. The other instruments do not change.
- A callback that fails or gives no value then leaves a gap in its series. With two metric exporters, a gone thing can stay in one more export.
- The meter provider takes the metrics of an instrumentation, for example the event loop and garbage collector metrics of `@opentelemetry/instrumentation-runtime-node`.
- The logger provider has the resource of the spans and the log processors of `/node`: the context processor, then one processor for each exporter of `OTEL_LOGS_EXPORTER`. A log record of the API gets the trace context and the context values of its call.
- With no value in `OTEL_EXPORTER_OTLP_ENDPOINT`, `exportLoggerProvider()` gives `undefined`, and the loggers of the API record nothing. The option `exporter` exports to a log record exporter of the program.
- A library that logs with the package `@opentelemetry/api-logs` writes to the same logger provider. Each start (`init()`, `startNodeTelemetry()` and `startNodeContext()`) gives its logger provider to the two logs APIs. A logger that a module took from `@opentelemetry/api-logs` before the start stays a no-op logger, so take that logger at the call.
- `telemetry.shutdown()` flushes the spans, the metrics and the log records. A command line calls it before it ends.
- For the instrumentations of calls, import `startNodeTelemetry()` from `/node` in place of `startNodeContext()`.

A service can keep its export settings in a file in its own folder, in the format of `node --env-file`. The entry `@mark1russell7/otel-ts/node/env` reads that file and loads the exporters only when the file names an endpoint:

```ts
import { join } from "node:path";
import { startNodeContext } from "@mark1russell7/otel-ts/node/context";
import { loadOtelEnv, loggerProviderFromEnv, meterProviderFromEnv, spanProcessorsFromEnv, withRuntimeMetrics } from "@mark1russell7/otel-ts/node/env";

loadOtelEnv(join(serviceHome, "otel.env"));
const meterProvider = await meterProviderFromEnv();
const loggerProvider = await loggerProviderFromEnv();
const context = startNodeContext({
  serviceName: "my-service",
  spanProcessors: await spanProcessorsFromEnv(),
  ...(meterProvider === undefined ? {} : { meterProvider }),
  ...(loggerProvider === undefined ? {} : { loggerProvider }),
});
// The delay of the event loop, the other metrics of the Node runtime and, with lag, the blocks of the event loop
export const telemetry = meterProvider === undefined ? context : withRuntimeMetrics(context);
```

- `loadOtelEnv(file)` sets only the `OTEL_*` variables of the file that the environment does not have. It gives the names that it set, kept and ignored. A missing file sets nothing.
- `spanProcessorsFromEnv()` gives no processor with no value in `OTEL_EXPORTER_OTLP_ENDPOINT`, and then it does not load `/node/export`. With an endpoint, install the packages of `./node/export`. Of the exporters, install only the exporter of each signal and protocol that the variables name.
- `meterProviderFromEnv()` gives the meter provider of `exportMeterProvider()` in the same way: `undefined` with no endpoint or with `OTEL_METRICS_EXPORTER=none`. For the gauges of things that can go, call `meterProviderFromEnv(process.env, { dropGoneGauges: true })`.
- `loggerProviderFromEnv()` gives the logger provider of `exportLoggerProvider()` in the same way: `undefined` with no endpoint or with `OTEL_LOGS_EXPORTER=none`. Each record of `logs.getLogger(name).emit()` then goes to the endpoint with its severity and the ids of the trace of its call.
- `startRuntimeMetrics()` records the metrics of the Node runtime on the global meter provider, with the optional peer `@opentelemetry/instrumentation-runtime-node`. The metrics are the delay and the use of the event loop (`nodejs.eventloop.delay.p99`, `nodejs.eventloop.utilization`), the collections of the heap (`v8js.gc.duration`) and the memory of the heap.
- When the optional peer `@mark1russell7/lag` is installed, `startRuntimeMetrics()` also starts `recordEventLoop()` of its entry `/node`, on the meter `lag`. A block is a gap of more than 50 ms between two ticks of a timer: the long task of a service. `lag.event_loop.blocks` counts the blocks, and `lag.event_loop.block.duration` gets the duration of each block in seconds. An older lag with no `recordEventLoop()` records no block.
- With neither package, `startRuntimeMetrics()` gives `undefined`. Call `runtime.stop()` before `telemetry.shutdown()`.
- `withRuntimeMetrics(context)` starts these metrics for a started context, and gives a context. Its `shutdown()` stops `context`, then the metrics. Thus the last export of `context` has the last reading of the metrics. It is for a host that takes its context synchronously. When the start of the metrics fails, the service goes on, and `shutdown()` gives that error after it stops `context`.
- A file in the folder of the service keeps the endpoint in that service. A global variable also reaches the other programs of the computer, for example a local collector at that endpoint.
- These functions are not in `/node/context`, because that entry has a memory gate for a small service.

### A service of `@mark1russell7/service`

A service of [`@mark1russell7/service`](https://github.com/metrograph-labs/systems/tree/main/packages/service) has a staged shutdown of its own: after the signal, it drains its requests. The stop of telemetry must come after the drain. With `stopOnSignals: true`, the stop removes the context at the signal: the log lines of the drain lose their trace ids, and the spans of the drained requests go. So:

1. Start telemetry with `stopOnSignals: false`, in the module that the service loads first.
2. Give `telemetry.shutdown` to the last stage of the shutdown, `flush the output`.
3. Give `traceIds` to the logger and `callContext` to the transports and the clients, from `@mark1russell7/service/otel`.

```ts
// telemetry.ts: node --import ./src/telemetry.ts src/main.ts
import { startNodeTelemetry } from "@mark1russell7/otel-ts/node";

export const telemetry = startNodeTelemetry({
  serviceName: "my-service",
  resourceAttributes: { "service.version": "1.2.3", "service.instance.id": "copy-1" },
  importMetaUrl: import.meta.url,
  stopOnSignals: false,
});

// main.ts: the same module, thus the same telemetry
import { consoleLogger } from "@mark1russell7/service";
import { httpTransport } from "@mark1russell7/service/http";
import { callContext, traceIds } from "@mark1russell7/service/otel";
import { telemetry } from "./telemetry.ts";

svc.phase("flush the output", s(2));
svc.onPhase("flush the output", () => telemetry.shutdown());
const logger = consoleLogger({ traceIds });
const http = httpTransport(server, knobs, { listen, callContext });
```

The option `env` sets `enabled`, the service name, the exporter names and the protocols. An OTLP exporter and the sampler read their other settings (the endpoint, the headers, `OTEL_TRACES_SAMPLER`) from `process.env`. To send to another endpoint, give `traceExporter` and `logExporter`.

### The trace of a write, in its echo

A change stream or a queue reports a write after its request ends, without the trace of the request. `createTraceEcho()` keeps the trace of each write for some seconds, and the handler of the echo takes it:

```ts
import { createTraceEcho, outgoingTraceparent } from "@mark1russell7/otel-ts/node";

const echoes = createTraceEcho();

// in the write handler
echoes.remember("orders", order.id, outgoingTraceparent(req.headers.traceparent));

// in the change-stream handler
const traceparent = echoes.take("orders", change.documentKey._id);
```

`outgoingTraceparent()` gives the context of the active span when the SDK operates. Otherwise it gives the `traceparent` header of the request.

### Apply a remote change in its trace

A client gets the change with the `traceparent` of the write. `runInRemoteTrace()` runs the apply in a consumer span whose parent is that trace. Thus one trace shows the click, the write, the server and each client that applies the change:

```ts
import { runInRemoteTrace } from "@mark1russell7/otel-ts";

socket.onChange((msg) =>
  runInRemoteTrace(msg.traceparent, () => store.apply(msg), {
    name: "realtime.echo",
    attributes: { "app.collection": msg.collection },
  }),
);
```

- Without a valid `traceparent`, it only runs the function.
- The span ends when the function returns, or when its promise settles. An error sets the status `ERROR` and passes through.
- Each entry exports it: the browser entries and `@mark1russell7/otel-ts/node`.

### CPU and heap profiles

The entry `@mark1russell7/otel-ts/node/profile` captures CPU profiles of a Node program with the Profiler of `node:inspector`. It installs no package. By default it captures 10 s in each minute, with a sample each 10 ms. With the option `heap`, the HeapProfiler also samples the allocations of the same windows. It sends each capture as OTLP profiles JSON to `/v1development/profiles` of `OTEL_EXPORTER_OTLP_ENDPOINT`:

```ts no-run
import { startNodeProfiles } from "@mark1russell7/otel-ts/node/profile";

const profiles = startNodeProfiles({ serviceName: "my-service", heap: true });
// The work of the program, then:
await profiles?.stop();
```

- With no endpoint, or with `OTEL_PROFILES_EXPORTER=none`, it starts nothing and gives `undefined`.
- `OTEL_EXPORTER_OTLP_PROFILES_ENDPOINT` and `OTEL_EXPORTER_OTLP_PROFILES_HEADERS` replace the general variables for this signal.
- The timers of the collector let the process exit. `stop()` ends a capture in progress and sends its samples.
- `captureCpuProfile()` gives one capture, and `cpuProfileToOtlp()` converts a CPU profile of V8 to OTLP profiles.
- A heap profile has the type `alloc_space` in `bytes`: the bytes that the code allocated in the window, also the objects that the garbage collector freed. `heap: { kind: "inuse" }` gives `inuse_space`: the bytes that are alive at the end of the window. The default is one sample for each 512 KiB.
- `cpu: false` with `heap: true` captures only heap profiles. An error of one kind of capture does not stop the other.
- `spans: true` gives each CPU sample the id of the span that it ran in. The collector records the active span only during a capture, and it needs a context manager on `AsyncLocalStorage` (`@mark1russell7/otel-ts/node` has one). The record costs time for each callback and each continuation of a promise, so the default is `false`. A sample outside a span, or in a span that is not sampled, has no id.
- `captureHeapProfile()` gives one heap capture, and `heapProfileToOtlp()` converts a sampling heap profile of V8 to OTLP profiles.

The profiles signal of OpenTelemetry is in development, so a later version of the format can change. The format here is that of opentelemetry-proto 1.12.0. Without the option `spans`, the collector links no sample to a span. The sink then links the samples to the spans of the service by time. A heap sample has no time, so the sink links it by the window of its profile.

### Make sure that the spans arrive

A change of the load order breaks the instrumentations without an error: the service operates, and some spans are not there. The entry `@mark1russell7/otel-ts/node/testing` has a stand-in collector for a CI check:

```ts
import { startStubCollector } from "@mark1russell7/otel-ts/node/testing";

const collector = await startStubCollector();
// start the service with OTEL_EXPORTER_OTLP_ENDPOINT=collector.endpoint, then:
const missing = await collector.waitFor(
  ["@opentelemetry/instrumentation-http", "@opentelemetry/instrumentation-express"],
  { poke: () => fetch("http://127.0.0.1:8080/health") },
);
await collector.close();
if (missing.length > 0) throw new Error(`no spans from ${missing.join(", ")}`);
```

The collector reads OTLP/HTTP JSON, the format of `@opentelemetry/exporter-trace-otlp-http`.

## Development

```bash
pnpm install
pnpm run build
pnpm run typecheck
pnpm test
```

`pnpm test` starts two Vitest projects:

- `browser runtime`: The tests in happy-dom. The project gives async-browser-context the browser runtime, as a browser does.
- `node`: The tests in `test/node/`. Node.js gives async-browser-context the native `AsyncLocalStorage`.

`pnpm run build` writes `dist/`. Git ignores `dist/`: the release workflow builds it from `src/` for each npm version (`RELEASING.md`).

The build has two steps for the root package. `tsc -b` writes the declarations with their doc comments. `tsc -p tsconfig.js.json` then writes the JavaScript with no comments, because Node.js keeps the source text of each loaded module on the heap.
