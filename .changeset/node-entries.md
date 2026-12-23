---
"@mark1russell7/otel-sink-ui": patch
---

The root entry loads in Node.js again. Version 0.1.13 failed there with `ERR_MODULE_NOT_FOUND`, because `exemplarText` imported `@grafana/data`, which is not a dependency. `exemplarText` has the new optional parameter `unitText`, and the default writes the value and its unit with no Grafana format. A test holds that each entry with no bundle imports only the dependencies of the manifest.
