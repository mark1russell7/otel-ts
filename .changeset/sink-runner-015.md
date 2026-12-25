---
"@mark1russell7/otel-sink": patch
---

The sink moves to the runner `@mark1russell7/service` 0.15. Its version 0.13 took no newer otel-ts than 0.16.

- Each round of a worker (the prune, the alert rules, the check of the shape and the check of the coverage) is one span in a new trace, for example `retention round`. The deletes of a prune are child spans of their round. Before, each delete had a trace of its own.
- The loop metrics (`loop.rounds`, `loop.failures`, `loop.lateness` and `loop.round.duration`) name each worker.
- The check of the shape and the check of the coverage have a link to the span that started them.
- A request still has one SERVER span, and an export still has none.
- The README gives the measured time of the first start that writes the ids as bytes. For a store of 713 MB, it was 7.0 s to 8.8 s in CI.
