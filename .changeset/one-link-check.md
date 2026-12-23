---
"@mark1russell7/otel-sink-ui": minor
---

The `text` panel of a dashboard checks its links with `safeUrl`, the one link check of the package. The second check, the export `safeHref`, is gone: use `safeUrl(address) !== undefined`. MINOR: a removed export is a breaking change, before 1.0.0.

The links of the panel change in three ways. An absolute address is written as `URL.href`, for example `https://x.org/` for `https://x.org`. A `mailto` address and a relative address, for example `?tab=logs`, are links. An `http` or `https` address that does not parse is text.
