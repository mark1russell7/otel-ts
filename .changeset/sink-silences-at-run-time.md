---
"@mark1russell7/otel-sink": patch
---

A person adds and ends a silence at run time: `POST /api/alerts/silences` and `DELETE /api/alerts/silences/<id>`. The request hook `silenceWriter` gives the principal of each write, and the command reads its writers from the file of `SINK_SILENCES`. The context of a delivery has the contact point with its settings. The command loads the delivery function from the module of `SINK_ALERT_DELIVERY`. A notice of a sink with no delivery function has the result `none`, not `sent`.
