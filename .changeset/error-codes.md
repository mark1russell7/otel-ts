---
"@mark1russell7/otel-ts": patch
---

`errorKind()` knows seven more codes of Node.js and of its fetch: `EADDRINUSE` is `conflict`, `EADDRNOTAVAIL`, `UND_ERR_CLOSED` and `UND_ERR_DESTROYED` are `unavailable`, and `EDQUOT`, `ENFILE` and `ERR_WORKER_OUT_OF_MEMORY` are `exhausted`.
