---
"@mark1russell7/otel-sink-ui": patch
---

Add a LogQL mode to the logs view. The mode has one query box for the route `logql` of the sink, a run button and example queries. A log query shows in the log list. A metric query shows as lines on one chart, with the labels of each series. A refused query shows its problem in a live region, and the view marks its position in the query. The filter mode stays the default.

New in the root entry: the route `logql` of `SinkRoute`, the decoders `readLogql`, `readLogqlLogs` and `readLogqlSeries`, and `logqlParams`, `positionOf`, `seriesName`, `seriesTable` and `LOGQL_EXAMPLES`. New in `./mount`: the option `logql`, the query that the logs view runs first. The sample answers the route `logql` for a small part of LogQL. Its refusals say that the demo has no sink.
