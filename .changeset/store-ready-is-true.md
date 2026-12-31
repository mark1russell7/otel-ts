---
"@mark1russell7/otel-sink": patch
---

The supervisor of the sink says that the sink is ready only after the API of its child answers with the process ID of the child. Before, it said so at each start, also when the sink stopped at once. After 5 failed starts in sequence, the supervisor ends with the cause and the exit code 1, so the user service shows the failure. PATCH: a bug fix.
