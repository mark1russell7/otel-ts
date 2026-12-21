---
"@mark1russell7/otel-sink-ui": patch
---

The metrics chart marks the exemplars of its query. Each mark is a diamond in the color of its series, at the time and the value of the exemplar. A click on a mark opens its trace and its span. The switch "Exemplars" shows or hides the marks, and the text next to it gives their count. A chart shows 500 marks at most. A sink with no route `exemplars` keeps its chart and tells it.

`MetricsView` has the new optional property `onTrace`, and the page passes it. The route `exemplars` of the sample data gives exemplars that open sample traces.

The root entry has the new exports of `exemplars.ts`: `readExemplars`, `exemplarParams`, `exemplarMarks`, `thinMarks`, `exemplarText`, `exemplarCountText` and `markPlace`. It also has the constants `EXEMPLAR_SERIES_LIMIT`, `MAX_MARKS` and `MARK_SIZE`, and their types. PATCH: a new feature before 1.0.0.
