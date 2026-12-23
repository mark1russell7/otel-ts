---
"@mark1russell7/otel-sink-ui": patch
---

A dashboard has a live mode. The button Live of its title bar and the option `live` start it. The view polls the route `stats` of the sink each 2 s. A panel reads its data again only when the signal that it reads has new records, and its range then ends at that time. The panel keeps its draw while the next answer loads. The option `onLive` gets the mode, the option `clock` gives the clock, and a snapshot of the manager takes the range of the live panels. The root entry has `startLivePanels`, `panelSignals`, `liveRange`, `readLiveSizes`, `changedSignals` and `sampleStats`. PATCH: new options, before 1.0.0.
