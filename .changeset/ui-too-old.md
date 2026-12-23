---
"@mark1russell7/otel-sink-ui": patch
---

Each tab shows a plain state when the sink is too old for it. The query function gives an error with the code `SINK_TOO_OLD`. The tab then shows its name, the version of the sink that it needs and the two commands of the upgrade. Each other problem keeps its alert. The spans of the refused query and draw have the `error.type` `SINK_TOO_OLD`.
