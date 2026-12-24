---
"@mark1russell7/otel-sink-ui": patch
---

The templates of the links are filled by `fillTemplate` of `@mark1russell7/text`, and the rates of the service graph are written by `formatOnScale` of `@mark1russell7/quantity`. A rate under one call per second now shows as a rate per minute: `3/min` in place of `0.05/s`. A rate of 1000 or more has a comma.
