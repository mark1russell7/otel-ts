---
"@mark1russell7/otel-sink": patch
---

The user service runs the new command `otel-sink supervise`, and the supervisor starts the sink as its child. On Windows, the end of the task stopped only the console host, and the old sink kept its port. The supervisor stops when its parent stops, and the sink stops when its IPC channel closes. The log of the sink goes to `logs/sink.log`.

The new action `otel-sink service restart --env-file <path>` stops the process tree and starts the service. It ends when `GET /api/health` gives a new process ID and the installed version. Its last line gives the old ID, the new ID and the version.

The new route `GET /api/health` gives the version, the process ID and the start time of the sink. This is a patch before 1.0.0, because the new options of `declare` and `attachApi` are optional.
