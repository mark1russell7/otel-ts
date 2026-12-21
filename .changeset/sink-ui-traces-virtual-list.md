---
"@mark1russell7/otel-sink-ui": patch
---

The trace search shows its traces in a virtual list, as the logs view does: the page has only the lines near the scroll place, so many pages of traces stay fast. Near the end of the list, the view loads the next page by its cursor, with no click. After a failed load, only the button "Load older traces" tries again. Each line has `aria-posinset` and `aria-setsize`. New tests give the page boundary a group of records or traces with the same time, and they check that no record or trace has a gap or a repeat. PATCH: a new feature before 1.0.0.
