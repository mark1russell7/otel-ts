---
"@mark1russell7/otel-sink-ui": patch
---

The views show the full record of each span, log record and metric point.

- The metrics view lists the newest 20 points of each metric that the query reads. A point opens its value, its buckets, its scope, its attributes and its resource. The points come from the route `points` of the sink, so the query function of a page must answer that route. If it does not, the list shows the problem and the other parts of the view stay.
- A log record in the details of a span opens its full record.
- The context keys (`enduser.id`, `session.id`, `request.id`, `record.id`, `workspace`, `client.address`) show in a part of their own, before the other attributes.
- `service.instance.id` is in the first keys of a resource, so the fold does not hide it.

PATCH: new features and new exports with no break, before 1.0.0.
