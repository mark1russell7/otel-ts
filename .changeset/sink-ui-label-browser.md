---
"@mark1russell7/otel-sink-ui": patch
---

The LogQL mode of the logs view has a label browser. It shows the label `service` and the attribute keys of the log records with their counts, from the route `GET /api/names?of=labels` of the sink. Pick a key, then values: the browser writes the stream selector, and "Use the selector" puts it into the query. The sample answers the route `names` with `of=labels`, and its LogQL takes a stream selector of more labels. The root entry has the new exports `labelParams`, `readLabelRows`, `labelNameOf`, `labelSelector`, `withSelector`, `LABEL_LIMIT`, `SERVICE_LABEL` and the types `LabelRow` and `LabelPick`. `@mark1russell7/text` is now a dependency. PATCH: a new feature before 1.0.0.
