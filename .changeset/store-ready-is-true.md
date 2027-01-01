---
"@mark1russell7/otel-sink": minor
---

The supervisor of the sink says `ready` only after the API of its child answers with the process ID of the child. Before, it said so at each start, also when the sink stopped at once.

After 5 failed starts in sequence, the supervisor ends with the cause and the exit code 1. On Linux, systemd then shows the result `exit-code` and starts it again after 1 minute. The metric `otel_sink.supervisor.starts` counts the starts by their outcome.

A supervisor with `PORT=0` ends with a cause that names the port, because it cannot find its sink. Before, that sink operated on a port that no program knew. MINOR: before 1.0.0, a change that refuses a setting is a breaking change.
