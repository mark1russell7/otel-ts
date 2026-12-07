---
"@mark1russell7/otel-ts": patch
---

Each start gives its logger provider to the two logs APIs of OpenTelemetry JS: the logs API of `@opentelemetry/api` and the package `@opentelemetry/api-logs`. The starts are `init()`, `startNodeTelemetry()` with export on, and `startNodeContext()` with a logger provider.

Before, a start registered its provider in `@opentelemetry/api` only. A library that logs with `@opentelemetry/api-logs` got the no-op logger, and its log records went nowhere. After this change, a log record of each API gets the same processors. It has the trace id and the span id of the active span, and the context keys of `withContext`.

- The two APIs get the same provider object, so a record is there one time.
- The global of `@opentelemetry/api-logs` has a `Symbol.for` key. One write serves each copy of the package in a program, and otel-ts imports no new package.
- A provider that the program set first in `@opentelemetry/api-logs` stays. The stop of a start removes only its own provider.
- A limit: a logger that a module took from `@opentelemetry/api-logs` before the start stays a no-op logger. Take that logger at the call or after the start.

A change of behaviour: a library that logs with `@opentelemetry/api-logs` wrote nothing before. After this change, its records go to the logger provider of the start and to its exporters.

The tests use `@opentelemetry/api-logs` as a development dependency. A patch: a fix with no change of the exports, before 1.0.0.
