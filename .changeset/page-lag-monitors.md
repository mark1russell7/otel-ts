---
"@mark1russell7/otel-ts": minor
---

In a page, `init()` starts the browser monitors of the optional peer `@mark1russell7/lag`. They record the lag of the main thread, the long animation frames, the Web Vitals (INP, LCP, CLS and others) and the changes of the page lifecycle. Their metrics go to the meter provider of the instance, so the OTLP export sends them. Their events and spans go to the logger and the tracer of the instance. `shutdown()` stops them.

- The code of the monitors loads with `import()` after `init()`, so the entry chunk of an app does not have it. The CI job `entry-size` measures the start chunks and the lazy chunks of each browser entry, and it fails when a start chunk has the code of lag.
- Each series of the monitors has the route of the page in `url.template` (the new constant `ATTR_URL_TEMPLATE`). The new option `lagMonitors.routes` is the closed set of its values. A route outside the set becomes `_OTHER`. The option `lagMonitors.route` reads the route; the default is `location.pathname`.
- A series has no id attribute. The id of the page view stays on the events and the spans of the monitors.
- `lagMonitors: false` starts no monitor, for an app that starts the monitors itself.
- The new option `attributes` of `lagDeps()` adds attributes to each value of the meter of lag.

SemVer: MINOR. Before 1.0.0, a breaking change raises MINOR. Two changes can break an app. First, the monitors start by default, so an app that starts them itself gets a second copy until it gives `lagMonitors: false`. Second, the bundler of an app of the main entries resolves the `import()` of lag, so the app must install `@mark1russell7/lag`.
