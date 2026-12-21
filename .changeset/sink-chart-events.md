---
"@mark1russell7/otel-sink": patch
---

The sink gives the events of the charts (annotations). The new route `GET /api/chart-events` gives the event records and the notes of a window as marks and regions, with the count of each kind. A producer gives the end of a region, the tags and the link of an event with the attributes `annotation.time_end`, `annotation.tags` and `annotation.url`. The sink also answers the annotations API of Grafana: `GET /api/annotations` reads the events, and `POST`, `PUT`, `PATCH` and `DELETE` add, change and delete a note. The new table `notes` keeps the notes. The root entry has the new exports of `annotations.ts`, `annotationApi`, `annotationRouteOf`, `annotationWindowOf` and `ANNOTATION_ROUTES`. PATCH: a new feature before 1.0.0.
