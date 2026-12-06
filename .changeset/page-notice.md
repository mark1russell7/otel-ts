---
"@mark1russell7/otel-ts": patch
---

page-health: a notice of the browser is not an error of the page. Chrome sends the ResizeObserver loop notice as an `error` event with no error object. Thus `capturePageErrors` gave it a `browser.page.error` record at `ERROR`.

With this change, such an event with a text of `BROWSER_NOTICES` gives a `browser.page.notice` record at `WARN`. The record has its count in the load (`page.notice.count`). A notice gets a record at the counts 1, 10, 100 and so on, so a loop shows as a count that grows. The notices do not use the limit of the errors.

New exports: `BROWSER_NOTICES`, `browserNotice` and the event `PAGE_HEALTH_EVENTS.notice`. PATCH: before 1.0.0, a new feature or a fix raises PATCH.
