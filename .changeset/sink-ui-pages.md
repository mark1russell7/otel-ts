---
"@mark1russell7/otel-sink-ui": patch
---

The logs view and the trace search show the count of all the matches, for example "500 of 2,000 records", and a button "Load older records" (or "Load older traces") under the list. The button reads the next page from the new routes `logs/page` and `traces/page` of otel-sink, by the cursor of the page before. A query function that does not answer the page routes gets the old routes `logs` and `traces`, as before. The sample answers the page routes. The root entry has the new exports `Page`, `PageRead`, `readPage`, `readLogPage`, `readTracePage`, `queryPage`, `queryLogPage`, `queryTracePage`, `withCursor` and `countText`. `SinkRoute` has the new routes `logs/page` and `traces/page`. PATCH: a new feature before 1.0.0.
