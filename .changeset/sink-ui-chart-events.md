---
"@mark1russell7/otel-sink-ui": patch
---

The log volume and each series chart show the events of their range (annotations) from the new route `chart-events` of otel-sink: deploys, restarts, CI runs, releases, alerts and notes, as marks and regions. A click on a mark opens its card with the text, the tags, the link and the trace. A bar above each chart filters the kinds of that chart. With the new option `writeNote` of `mount`, a person adds a note with Ctrl+click on a chart or with "Add note", and changes or deletes it from its card. `fetchNoteWrite` gives that option for a sink on this computer. The note form shows and reads its times in the time zone of the page. The option `eventNames` selects the event names. The root entry has the new exports of `chart-events.ts` and `sampleChartEvents`. `SinkRoute` has the new route `chart-events`. PATCH: a new feature before 1.0.0.
