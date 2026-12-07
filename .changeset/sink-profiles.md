---
"@mark1russell7/otel-sink": patch
---

The sink keeps OTLP profiles. `POST /v1development/profiles` takes a body of OTLP profiles JSON. The store keeps each profile with the samples of each stack, and each stack once. `GET /api/profiles` gives the profiles of a window, and `GET /api/flame` gives the flame graph of their samples. The path of each frame holds no home folder. The retention rules take an optional rule `profiles`. When a file does not give it, the profiles keep 7 days and 64 MiB at most, in the space that the other rules leave under the hard limit. A feature before 1.0.0 is a PATCH.
