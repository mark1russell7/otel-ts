---
"@mark1russell7/otel-sink-ui": patch
---

The legend of the series chart shows the smallest, the largest and the last value of each series. In the metrics view, the query of a picked metric shows the unit of the metric on the axis and on each value, with the unit formats of Grafana. The picker shows the unit of each metric. The unit comes from the route `names` of an otel-sink later than 0.4.17. `MetricName` has the new optional field `unit`. The root entry has the new exports `unitOfQuery`, `seriesStats` and `SeriesStats`. PATCH: a new feature before 1.0.0.
