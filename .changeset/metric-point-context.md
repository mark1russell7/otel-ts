---
"@mark1russell7/otel-ts": minor
---

Each metric point carries its context, as each span and each log record does.

- A point gets the value of each active context key with `cardinality: "low"`. The design had this rule, but only the caller could set the key before.
- A point gets the `service.version` of the resource. A page with the default version `0.0.0` gets none.
- A point gets no key with `cardinality: "high"`, as before. The views now also remove `client.address`.
- An attribute that the caller set stays. An observable instrument has no context, so its points get only the version.
- `contextAttributes: false` adds no context key to the points. `exportMeterProvider()` has this option too.

SemVer: MINOR. Before 1.0.0, a breaking change raises MINOR. The attributes of each point change, so a query that compares the full set of attributes must change.
