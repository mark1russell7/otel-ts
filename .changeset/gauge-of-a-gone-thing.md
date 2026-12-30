---
"@mark1russell7/otel-ts": patch
---

The new option `dropGoneGauges` stops the gauge of a thing that is gone, for example a removed drive.

- By default, the OpenTelemetry SDK repeats the last value of each set of attributes of an observable gauge. It does so also when the callback gives no value. A store then shows an old value as current.
- With `dropGoneGauges: true`, an export has only the sets of attributes that the callbacks gave after the last export. Counters, histograms, up-down counters and synchronous gauges do not change.
- `exportMeterProvider()`, `meterProviderFromEnv()` (in its new second parameter) and `PullMetricReader` have the option.

PATCH before 1.0.0: a new option with a default that keeps the old behavior.
