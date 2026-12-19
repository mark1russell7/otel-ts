---
"@mark1russell7/otel-sink-ui": patch
---

The views have a shareable link: the tab, the service, the time range, the saved view, the query texts and the open trace are in the URL. `mount` has the new options `link`, `onLink`, `service` and `range`. With `link: true`, the views open the view of the URL and write each change into the URL. The logs view keeps its last LogQL query when the tab changes. The demo keeps its URL current. The root entry has the new exports `readLink`, `linkSearch`, `withLink`, `LINK_KEYS` and `ViewLink`. PATCH: a new feature before 1.0.0.
