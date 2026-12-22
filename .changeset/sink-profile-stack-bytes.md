---
"@mark1russell7/otel-sink": patch
---

The size of the profiles counts each stack once. Before, each sample counted the frames of its stack again, so the default rule of the profiles held approximately one day, not seven. A trigger adds the bytes of a stack when it comes in. The delete of the last sample of a stack deletes the stack and takes its bytes off the size. A migration step counts the stored profiles again. A stack also counts its hash two times, for the unique index of the hashes, so the count stays at or above the bytes that the profile tables use on disk. PATCH: a fix before 1.0.0.
