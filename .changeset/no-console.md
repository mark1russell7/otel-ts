---
"@mark1russell7/otel-ts": minor
---

`init()` writes nothing to the console. With `debug: true`, it emits the configuration as a debug log record of the scope `@mark1russell7/otel-ts`. The first error of an `onBeforeFlush` listener is an error log record of the same scope, and it goes out in the flush that follows. These records go to the logger provider of the instance. The `/log` entry has the new option `provider` of `diagnostics()`: a program that holds its own provider gives it there. The output of `debug` and of the listener error goes to a new place, and a caller can see this change. Thus before 1.0.0 it is a minor change.
