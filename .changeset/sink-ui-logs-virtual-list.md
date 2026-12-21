---
"@mark1russell7/otel-sink-ui": patch
---

The logs view reads each record of a time range. A page of the route `logs/page` now has 1,000 records (`LOG_PAGE_SIZE`), not 500. The records are in a virtual list: the page has only the lines near the scroll place, so a range of 50,000 records stays fast. Near the end of the list, the view loads the next page by its cursor, with no click. After a failed load, only the button "Load older records" tries again. With "Oldest first", only the button loads older records, because they go to the top. Each line has `aria-posinset` and `aria-setsize`, because the page has only some of the lines. The root entry has the new export `LOG_PAGE_SIZE`. PATCH: a new feature before 1.0.0.
