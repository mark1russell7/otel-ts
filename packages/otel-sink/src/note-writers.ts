/**
 * The writers of the notes as data: the file of `SINK_NOTES`. The module `./token-writers.ts` has the format of the
 * file and the check of the token.
 */
import type { NoteAction, NoteWriter } from "./api.ts";
import { tokenWriter, tokenWritersOf, tokenWritersProblems, type TokenWriterEntry, type TokenWritersConfig, type WriterKind } from "./token-writers.ts";

/** The actions of the writes of notes */
export const NOTE_WRITE_ACTIONS: readonly NoteAction[] = ["add", "change", "delete"];

/** One principal that writes notes. Its id is the login of each note that it adds. */
export type NoteWriterEntry = TokenWriterEntry<NoteAction>;

/** The writers of the notes as data, for example the file of `SINK_NOTES` */
export type NoteWritersConfig = TokenWritersConfig<NoteAction>;

/** The span attribute that tells why the sink refused a write of a note: `no_token`, `unknown_token` or `action` */
export const NOTE_REFUSAL_ATTRIBUTE = "otel_sink.annotation.refusal";

const KIND: WriterKind<NoteAction> = { records: "notes", actions: NOTE_WRITE_ACTIONS, refusal: NOTE_REFUSAL_ATTRIBUTE };

/** This function gives the problems of the writers of the notes. An empty list has no problem. */
export const noteWritersProblems = (config: unknown): string[] => tokenWritersProblems(KIND, config);

/** This function gives the writers of a JSON text, for example the file of `SINK_NOTES`. It throws a `RangeError` with each problem. */
export const noteWritersOf = (json: string): NoteWritersConfig => tokenWritersOf(KIND, json);

/** This function gives the request hook of the notes for a list of writers (`tokenWriter`). */
export const tokenNoteWriter = (config: NoteWritersConfig): NoteWriter => tokenWriter(KIND, config);
