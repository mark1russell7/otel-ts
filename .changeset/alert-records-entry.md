---
"@mark1russell7/otel-sink-ui": minor
---

The new entry `./alert-records` has the readers of the alert rules and of the coverage check, with no React: `readAlerts`, `readAlertChanges`, `alertCounts` and `readCoverageRecord`.

- `readAlerts` counts the rules and the instances that it cannot read, in the field `unread`. `readCoverageRecord` counts the rows of the check. The tab, the panel and the view show this count.
- A rule has the state `unknown` when the reader cannot read one of its instances and the others send no notice. It has the same state before its first evaluation. Before, the views showed "normal" for such a rule.
- An answer with no list of rules or of floors is a problem, and not an empty list.
- `procedureCall` accepts an area with dots, for example `shop.orders`.
- A failed call with the status 403 gives the words of the host, for example who has the right. Before, it told to load the page again.
- The code of a refusal is no longer its message when the body has the code first.
- `tooOldOf` also reads the version from the error record of a failed call.

The new entry `./transformations` has the frames, the calculations and the transformations of a panel, with no React. The new option `seriesName` gives the names of the series to a host whose stored options have other names.

MINOR before 1.0.0: the state of a rule in a `PanelAnswer` has the new value `unknown`, and a rule has the new field `unread`.
