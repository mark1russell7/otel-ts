---
"@mark1russell7/otel-sink": patch
"@mark1russell7/otel-sink-ui": patch
---

The README of each package has one metric table with the kind, the unit and the attributes of each metric. A test compares the table of the sink with its readings. It found a wrong name: a hold of a prune ends with `fault`, not `rounds`. The count `otel_sink_ui.view.renders` has the unit `{render}`.
