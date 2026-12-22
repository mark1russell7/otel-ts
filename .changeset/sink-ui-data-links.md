---
"@mark1russell7/otel-sink-ui": patch
---

The views get links. The option `links` of `mount` gives data links on the values of the details, panel links of each view and page links in the header. Each link is a template with the value, the row, the time range and the variables of the option `variables`. An internal link opens another view with a query and the same time range, in the pane that has the link. The function `linkText` also fills a template of one value. The function `safeUrl` gives the `URL.href` of an `http` or `https` URL and refuses a URL that does not parse, as the sink does. PATCH: a new feature before 1.0.0.
