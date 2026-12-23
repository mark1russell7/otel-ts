---
"@mark1russell7/otel-ts": patch
---

The built JavaScript has no comments. Node.js keeps the source text of each loaded module on the heap, so each service that loads `/node/context` uses about 15 KB less. The declarations keep their doc comments, and the source maps still name `src`.
