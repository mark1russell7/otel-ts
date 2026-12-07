---
"@mark1russell7/otel-ts": patch
---

Two new entries for the spans of the shared libraries.

- `/spans` has three helpers. `captureLink()` gives the active span as a W3C `traceparent`, to store with a queued job. `runInLinkedSpan()` runs work in a new trace with a link to each cause: a queue, a batch, a detached job or a tick of a loop. `tracedFetch()` runs a fetch in a CLIENT span with the HTTP names of the conventions. It sends `traceparent` only to the permitted hosts, and keeps secrets out of `url.full`.
- `/semconv` has the names of the semantic conventions 1.45 for HTTP, RPC, databases and messaging, with no import. A test compares each value with `@opentelemetry/semantic-conventions`.

The rule for a parent or a link is in section 9 of the context design. A patch: new exports only, before 1.0.
