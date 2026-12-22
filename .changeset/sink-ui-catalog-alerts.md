---
"@mark1russell7/otel-sink-ui": patch
---

The tab Alerts is a catalog component too. The entry `./catalog` has the record `sink.alerts` (`SINK_ALERTS_RECORD`). The entry `./catalog/mount` and the bundle have `mountSinkAlerts`. The prop `range` of each record takes each preset of the page, from `5m` to `30d`, and the prop `saved` of the traces takes `service-graph`. The data as text lists the alert rules and the edges of the service graph. A catalog view shows one pane, also when its link has a split view. A link to another view gives its trace or its range as the event `pick`, and the view stays. PATCH before 1.0.0: new exports, and no change to an old one.
