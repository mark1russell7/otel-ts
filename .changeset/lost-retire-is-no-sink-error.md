---
"@mark1russell7/otel-sink": patch
---

`POST /api/trace-shape/retired` records the status 400 when the client closes the connection before its body arrived. Before, the span and the duration had the status 500, so a fault of the client counted as an error of the sink. The route now reads its body as the routes of the notes and the silences do. Thus its body has a limit of 64 KiB, not 8 MiB, which is larger than each valid input.
