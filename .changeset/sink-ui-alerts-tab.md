---
"@mark1russell7/otel-sink-ui": patch
---

The page has the tab Alerts. It shows the alert rules of the sink (`GET /api/alerts`), the firing rules first, with the state of each instance, the silences, the contact points and the state history (the events `otel_sink.alert.state`). The type `TabId` gets `alerts`, and the type `SinkRoute` gets `alerts`. This is a new feature with no change to the old API, so before 1.0.0 it is a patch.
