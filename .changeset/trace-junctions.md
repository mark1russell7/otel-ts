---
"@mark1russell7/otel-ts": patch
---

The entry `/spans` has trace junctions, a third shape beside a parent and a link. `runInJunction()` starts a stub span in the trace of the caller and plans the ids of a new root trace. `continueJunction()` starts that root in the callee. The stub has a forward link to the root, and the root has a back link to the stub. The root takes the planned ids in the tracer providers of `init()`, `/node` and `/node/context`. `plannedIdGenerator()` gives them in a tracer provider that a program makes itself. The constants `ATTR_JUNCTION_ROLE` and `ATTR_JUNCTION_LINK` name the attributes of a junction. The sampler of `/node` decides on a new random id for the root of a caller that is not trusted. PATCH: a new feature before 1.0.0.
