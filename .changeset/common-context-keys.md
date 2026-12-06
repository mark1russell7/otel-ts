---
"@mark1russell7/otel-ts": patch
---

The entry `/context` has one shared set of context keys: `COMMON_CONTEXT_KEYS`, with `enduser.id`, `session.id`, `request.id` and `record.id`. Each key has high cardinality and goes in the baggage of internal calls only. The keys are always defined, so `withContext` takes them with no call of `defineContextKeys`. `extendContextKeys` adds the keys of a program part to the set, and it refuses a name that the set has already.

The starts copy the context keys to each span and each log record by default: `init()`, `startNodeTelemetry()` with export on or off, and `startNodeContext()`. The option `contextAttributes: false` installs no processor of the context keys. `exportSpanProcessors()` and `exportLoggerProvider()` have the same option. In the browser, one processor writes `session.id` and the context keys, and a `session.id` of `withContext` wins over the session of the page. A metric gets no common key: the existing metric view removes each key of high cardinality.

A change of behaviour: before, `startNodeContext()` and `startNodeTelemetry()` with export off added no context key to a span or a log record. After this change, a span or a log record made in `withContext` gets them. Give `contextAttributes: false` to keep the old behaviour.

Patch, not minor: before 1.0.0, a new feature raises the patch. The change adds exports and optional options. The change of the default is also a patch before 1.0.0.
