---
"@mark1russell7/otel-sink-ui": patch
---

The views show the full record of otel-sink 0.4.10. The details of a span show its status message, its scope, its resource, its events and its links. The resource shows `service.version`, `host.name`, `process.pid` and `deployment.environment.name` first, and folds after 8 keys. A mark on the bar of a span shows each event, with its name and time on a pointer or on the focus.

A link opens the trace and the span that it names. A link to a trace that the sink does not have is plain text. The trace view lists the spans of other traces that link to it. The body of a log record opens its details: its trace id and span id (each opens the trace), its scope, its attributes and its resource. A record from a sink before 0.4.10 has none of these parts, and the views do not show them.

New types in the root entry: `Resource`, `Scope`, `SpanEvent`, `SpanLink`, `LinkedBy`, `LinkTarget` and `OpenTrace`. New functions: `readResource`, `readScope`, `resourceEntries`, `attributeEntries`, `attributeText`, `scopeText`, `eventPlace`, `linkedTraces`, `linkTarget` and `shortId`.

`LogRow` gets `resource` and `scope`. `SpanRow` gets `statusMessage`, `resource`, `scope`, `events` and `links`. `TraceDetail` gets `linkedBy`. The decoders fill each new field, also for an answer of an older sink. The sample data has resources, scopes, events and links.

Patch, not minor: before 1.0.0, a new feature raises the patch. The new fields are in the types of the decoded answers. Code that makes a `LogRow` or a `SpanRow` with no decoder must add them.
