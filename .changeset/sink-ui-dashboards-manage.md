---
"@mark1russell7/otel-sink-ui": patch
---

The entry `./dashboards` adds `mountManager`, the manager of many dashboards on a store adapter. It has a search, folders, tags and stars. It imports and exports the Grafana dashboard JSON model, with a report. It has the versions with a diff and a restore, library panels, snapshots with a link, a kiosk mode and playlists. Each call of the store has its own `traceparent`, and a failed call shows as a record with its trace. The dashboard view has the new option `kiosk`, and a panel has the new optional field `libraryPanel`. The root entry adds the model, for example `searchCards`, `fromGrafana`, `toGrafana`, `dashboardAlgebra`, `resolveLibrary`, `playlistOrder` and `makeSnapshot`. PATCH: a new feature before 1.0.0.
