/**
 * The writers of the silences as data: the file of `SINK_SILENCES`. The module `./token-writers.ts` has the format of
 * the file and the check of the token.
 */
import type { SilenceAction, SilenceWriter } from "./api.ts";
import { tokenWriter, tokenWritersOf, tokenWritersProblems, type TokenWriterEntry, type TokenWritersConfig, type WriterKind } from "./token-writers.ts";

/** The actions of the writes of silences */
export const SILENCE_WRITE_ACTIONS: readonly SilenceAction[] = ["add", "end"];

/** One principal that writes silences. Its id is the author of each silence that it adds. */
export type SilenceWriterEntry = TokenWriterEntry<SilenceAction>;

/** The writers of the silences as data, for example the file of `SINK_SILENCES` */
export type SilenceWritersConfig = TokenWritersConfig<SilenceAction>;

/** The span attribute that tells why the sink refused a write of a silence: `no_token`, `unknown_token` or `action` */
export const SILENCE_REFUSAL_ATTRIBUTE = "otel_sink.silence.refusal";

const KIND: WriterKind<SilenceAction> = { records: "silences", actions: SILENCE_WRITE_ACTIONS, refusal: SILENCE_REFUSAL_ATTRIBUTE };

/** This function gives the problems of the writers of the silences. An empty list has no problem. */
export const silenceWritersProblems = (config: unknown): string[] => tokenWritersProblems(KIND, config);

/** This function gives the writers of a JSON text, for example the file of `SINK_SILENCES`. It throws a `RangeError` with each problem. */
export const silenceWritersOf = (json: string): SilenceWritersConfig => tokenWritersOf(KIND, json);

/** This function gives the request hook of the silences for a list of writers (`tokenWriter`). */
export const tokenSilenceWriter = (config: SilenceWritersConfig): SilenceWriter => tokenWriter(KIND, config);
