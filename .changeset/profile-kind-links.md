---
"@mark1russell7/otel-sink-ui": patch
---

The link of the page keeps the kind of profile: `?profile=alloc` and `?profile=inuse` open the profiles view with it. `mount`, the internal data links and the component `sink.profiles` take the option `profile`. The `flamegraph` panel of a dashboard has the option `profile`, and it writes bytes in binary units. The export to Grafana and the import keep the kind as the profile type of the query. These are new options with a default that keeps the CPU, so before 1.0.0 they are a patch.
