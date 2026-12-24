---
"@mark1russell7/otel-sink": patch
---

An export at the time of the log start of a prune no longer stops the event loop. The thread of the log start holds the write lock for the sync of the log header, up to 217 ms in CI. An insert at that time waited for the lock on the main thread. Now the receiver waits for the new method `writable` of the store first, and the event loop goes on.
