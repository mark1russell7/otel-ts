---
"@mark1russell7/otel-sink-ui": patch
---

The filter mode of the logs view has a live tail. The button Live polls the route `logs` of the sink each 2 s from the newest record, and new records show at the top. Pause holds the list still, and Resume polls again at once. The list keeps the newest 1000 records. A failed poll keeps the records and shows a warning. The root entry has the new exports `startTail`, `mergeTail`, `tailParams`, `tailKey`, `TAIL_POLL_MS`, `TAIL_CAP` and the types `Tail`, `TailState`, `TailFilter`, `TailMerge`, `TailOptions` and `TailTimers`. PATCH: a new feature before 1.0.0.
