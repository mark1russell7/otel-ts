---
"@mark1russell7/otel-sink": patch
---

The sink keeps the unit of each metric point, in the form of UCUM, from the field `unit` of the OTLP export. A new step of the schema adds the column `unit` to the table `points`. The rows from before the step have no unit. The route `GET /api/names?of=metrics` gives the `unit` of each metric that has one. `PointRow` and `NameView` have the new optional field `unit`. PATCH: a new feature before 1.0.0.
