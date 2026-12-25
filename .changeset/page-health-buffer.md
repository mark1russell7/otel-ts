---
"@mark1russell7/otel-ts": patch
---

`watchPageHealth()` has the option `buffer`. With `true`, the records of one task of the page go to `send` together, in the next task. They go at once when the page hides or ends, and at `stop()`. Thus 20 errors in one task make one request, not 20. The second argument of `send` has `last: true` for a call at the end of the page. The default is `false`, so a page with no option sends as before.
