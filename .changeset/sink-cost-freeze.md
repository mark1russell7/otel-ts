---
"@mark1russell7/otel-sink": patch
---

A prune with a time budget corrects a cost of a row that is too high. Before, a small first delete set the cost of a part, and its time is mostly the fixed cost of the commit. When 80% of the budget held fewer than 16 rows at that cost, no later delete changed it. Then the part deleted at most 13 rows in each prune until a restart, and an intake above that rate grew the store with no bound. Now the first delete of each prune has 16 rows at least. The first delete of 16 rows or more replaces a cost that only a small delete measured.

PATCH: a fix with no change of the API, before 1.0.0.
