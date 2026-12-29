---
"@mark1russell7/otel-sink-ui": minor
---

The new entry `./alert-records` has the readers of the alert rules and of the coverage check, with no React: `readAlerts`, `readAlertChanges`, `alertCounts` and `readCoverageRecord`.

- A reader counts the rows that it cannot read, in the field `unread`. The tab, the panel and the view show this count.
- A rule has the state `unknown` when the reader cannot read one of its instances and the others send no notice. It has the same state before its first evaluation. Before, the views showed "normal" for such a rule.
- An answer with no list of rules or of floors is a problem, and not an empty list.
- `procedureCall` accepts an area with dots, for example `shop.orders`.
- `tooOldOf` also reads the version from the error record of a failed call.

MINOR before 1.0.0: the state of a rule in a `PanelAnswer` has the new value `unknown`, and a rule has the new field `unread`.
