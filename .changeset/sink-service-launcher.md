---
"@mark1russell7/otel-sink": patch
---

The user service survives a switch of the Node version. The task and the unit start a launcher in `~/.otel-sink`, not the entry in the folder of one Node version. When the installed entry is gone, the launcher starts the entry of the global folder of the Node program. `otel-sink service status` shows the entry, and it gives the exit code 1 with the missing files when the service cannot start. Do `otel-sink service install` one time to get the launcher.
