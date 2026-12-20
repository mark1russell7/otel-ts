---
"@mark1russell7/otel-sink-ui": patch
---

The time range of the views has more controls next to the presets. "Earlier range" and "Later range" move the range by half its width, and a move forward stops at now. "Zoom out" gives two times the range with the same center. "From / to" opens a form of an absolute range: type the local time `YYYY-MM-DD HH:mm:ss` or an ISO time with a zone. A drag over the log volume or a series chart sets the range to the dragged times, and a double click on a chart zooms out. The link and the options of `mount` have the new fields `from` and `to` for an absolute range. The root entry has the new exports `zoomOut`, `shiftRange`, `dragRange`, `notAfter`, `absoluteRange`, `parseInstant`, `instantText`, `rangeText`, `MIN_RANGE_MS` and the type `RangeProblem`. PATCH: a new feature before 1.0.0.
