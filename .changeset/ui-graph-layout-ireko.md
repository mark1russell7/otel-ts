---
"@mark1russell7/otel-sink-ui": patch
---

The service graph takes the places of its boxes from the strategy `layers` of ireko, a new dependency. The boxes in a column now have an order with few crossings of the calls. The text of a call takes a free place on its line, so it is on no box when the call passes one. The new function `edgeLabels` gives these places.
