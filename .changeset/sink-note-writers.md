---
"@mark1russell7/otel-sink": patch
---

The command `otel-sink` can take the writes of notes. Before, the command had no request hook for notes, so it refused each write with 403. The new variable `SINK_NOTES` gives the path of a JSON file with the writers: the id of each principal, the SHA-256 of its token and its actions. A request gives its token in the header `authorization: Bearer <token>`. The root entry has the new exports `noteWritersOf`, `noteWritersProblems`, `tokenNoteWriter`, `NOTE_WRITE_ACTIONS`, `NOTE_REFUSAL_ATTRIBUTE` and the types `NoteWriterEntry` and `NoteWritersConfig`. The span of a write has the action, the principal and the cause of a refusal. This is a new feature with no change to the old API, so before 1.0.0 it is a patch.
