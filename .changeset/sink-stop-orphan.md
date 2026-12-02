---
"@mark1russell7/otel-sink": patch
---

`otel-sink service stop` and `uninstall` stop the process of the sink. Before, on Windows, the end of the task left the Node process running, and it kept the port and the old code. The sink writes a discovery file in the folder `.otel-sink` at its start, and `status` shows its process ID and its port.
