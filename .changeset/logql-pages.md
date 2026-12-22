---
"@mark1russell7/otel-sink": patch
"@mark1russell7/otel-sink-ui": patch
---

A LogQL log query has pages. `GET /api/logql` takes `pages=true` and `cursor`, and its answer then has the count of all the matches (`total`) and the cursor of the next page (`next`). The LogQL mode of the logs view shows that count and loads the older records, as its filter mode does. With an older sink, it shows the newest records as before. These are new features with no change to the old answer, so before 1.0.0 they are patches.
