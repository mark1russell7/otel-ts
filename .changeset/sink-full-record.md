---
"@mark1russell7/otel-sink": patch
---

The sink keeps the full OTLP record of each span, log record and metric point, not only the service name. Each read gives the attributes of the resource and the instrumentation scope of the record. A span also gives its status message, its events and its links. `GET /api/trace` also gives `linkedBy`, the spans of other traces with a link into the trace.

The store keeps each resource and each scope one time, in their own tables, and each row has their ids. The prune deletes the links of a span with the span, and the resources and the scopes with no rows. The rows from an earlier version give a null resource and a null scope.

Patch, not minor: before 1.0.0, a new feature with no break raises the patch. The change only adds fields, and the migration keeps each row.
