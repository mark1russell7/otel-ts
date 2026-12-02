---
"@mark1russell7/otel-sink": patch
---

The sink keeps its discovery file until it stops. Before, the file was removed when the startup ended, so `service stop` found no process to stop. The file is the first dependency of the service: the shutdown removes it before the process exits. `declare` takes the new option `discovery`.
