---
"@mark1russell7/otel-sink": patch
"@mark1russell7/otel-sink-ui": patch
---

A click on a function of the flame graph lists the spans that ran during the profiles of that function.

- `GET /api/flame/spans?name=<function>&file=<path>` gives the spans of the same service that overlap a profile with the function, the longest overlap first. The function `flameSpans(db, window)` gives the same answer.
- The precision is a window: a sample has no span id. `windowMs` gives the length of the longest profile, and the view shows it above the list.
- A click on a span opens its trace with that span.
