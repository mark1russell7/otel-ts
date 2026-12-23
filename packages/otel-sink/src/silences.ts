/**
 * The silences of the alert engine. A silence stops the notices of the alert instances that its matchers select, for
 * its time. It does not stop the state history.
 *
 * A silence comes from the alerting config, or from a person who adds it at run time. The table `silences` keeps the
 * second kind. A silence of the table does not go when a person ends it: its end moves to that time, so the rules page
 * shows who stopped which notices. The next add removes each silence that ended more than `SILENCE_KEEP_MS` ago.
 * Each time is in milliseconds since the epoch.
 */
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isRecord } from "@mark1russell7/optional/read";
import { matcherProblems, matchesAll, type LabelMatcher } from "./matchers.ts";
import { inSpan } from "./table-span.ts";

/** A silence: no notice for the instances that all its matchers select, from `startsMs` to `endsMs` */
export interface Silence {
  readonly id: string;
  readonly matchers: readonly LabelMatcher[];
  readonly startsMs: number;
  readonly endsMs: number;
  /** Why the silence is there, for the rules page */
  readonly comment?: string | undefined;
}

/** This function gives the ids of the silences that stop the notices of a set of labels at a time. */
export const silencesOf = (labels: { readonly [name: string]: string }, silences: readonly Silence[] | undefined, nowMs: number): string[] =>
  (silences ?? []).filter((s) => s.startsMs <= nowMs && nowMs < s.endsMs && matchesAll(labels, s.matchers)).map((s) => s.id);

/** A silence that a person added at run time */
export interface StoredSilence extends Silence {
  /** The id of the principal of the write, from the request hook of the sink */
  readonly createdBy: string;
  readonly createdMs: number;
}

/** What a person gives to add a silence. The sink sets the id, the author and the time of the write. */
export type SilenceInput = Omit<Silence, "id">;

/** The time that the store keeps a silence after its end: 30 days */
export const SILENCE_KEEP_MS: number = 30 * 24 * 60 * 60 * 1000;
/** The longest silence of a write: 366 days. A rule that must be quiet for longer needs a change of its config. */
export const MAX_SILENCE_MS: number = 366 * 24 * 60 * 60 * 1000;
/** The most silences of the table that did not end. A silence past it gets a refusal. */
export const MAX_SILENCES = 1000;
/** The most matchers of one silence of a write */
export const MAX_SILENCE_MATCHERS = 32;
/** The most characters of a label, a value and a comment of a silence of a write */
export const MAX_SILENCE_TEXT = 1000;

const OPERATORS: readonly string[] = ["=", "!=", "=~", "!~"] satisfies readonly LabelMatcher["op"][];

const shortText = (value: unknown): value is string => typeof value === "string" && value.length <= MAX_SILENCE_TEXT;

const isMatcher = (value: unknown): value is LabelMatcher =>
  isRecord(value) && shortText(value["label"]) && value["label"] !== "" && shortText(value["value"]) && typeof value["op"] === "string" && OPERATORS.includes(value["op"]);

const isTime = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/**
 * This function reads a silence from the JSON body of a write: `matchers`, `startsMs`, `endsMs` and `comment`. With no
 * `startsMs`, the silence starts at `nowMs`. The end must be after `nowMs`. The function gives the silence, or the
 * problems of the body. A field that a write does not have is a problem, so a wrong name does not get lost.
 */
export const readSilence = (body: unknown, nowMs: number): { readonly silence: SilenceInput } | { readonly problems: string[] } => {
  if (!isRecord(body)) return { problems: ["the body must be a JSON object"] };
  const problems = Object.keys(body)
    .filter((key) => !["matchers", "startsMs", "endsMs", "comment"].includes(key))
    .map((key) => `${key} is not a field of a silence`);
  const { matchers, startsMs = nowMs, endsMs, comment } = body;
  const list: readonly unknown[] = Array.isArray(matchers) ? matchers : [];
  if (list.length === 0 || list.length > MAX_SILENCE_MATCHERS || !list.every(isMatcher))
    problems.push(`matchers must be a list of 1 to ${MAX_SILENCE_MATCHERS} objects with label, op (${OPERATORS.join(" ")}) and value, each text of ${MAX_SILENCE_TEXT} characters at most`);
  else problems.push(...matcherProblems("matchers", list));
  if (!isTime(startsMs)) problems.push("startsMs must be a time in milliseconds from 0");
  if (!isTime(endsMs)) problems.push("endsMs must be a time in milliseconds from 0");
  else if (endsMs <= nowMs) problems.push("endsMs must be after the time of the write");
  if (isTime(startsMs) && isTime(endsMs)) {
    if (endsMs <= startsMs) problems.push("endsMs must be after startsMs");
    else if (endsMs - startsMs > MAX_SILENCE_MS) problems.push(`a silence is ${MAX_SILENCE_MS} ms at most (366 days)`);
  }
  if (comment !== undefined && !shortText(comment)) problems.push(`comment must be a text of ${MAX_SILENCE_TEXT} characters at most`);
  if (problems.length > 0) return { problems };
  return {
    silence: {
      matchers: (list as readonly LabelMatcher[]).map(({ label, op, value }) => ({ label, op, value })),
      startsMs: startsMs as number,
      endsMs: endsMs as number,
      ...(typeof comment === "string" && comment.trim() !== "" ? { comment: comment.trim() } : {}),
    },
  };
};

/** The refusal of a write of a silence: the sink has `MAX_SILENCES` silences that did not end */
export class SilencesFullError extends Error {
  override readonly name = "SilencesFullError";
}

const silenceOf = (row: Readonly<Record<string, unknown>>): StoredSilence => ({
  id: String(row["id"]),
  matchers: JSON.parse(String(row["matchers"])) as LabelMatcher[],
  startsMs: Number(row["starts_ms"]),
  endsMs: Number(row["ends_ms"]),
  ...(row["comment"] === null ? {} : { comment: String(row["comment"]) }),
  createdBy: String(row["created_by"]),
  createdMs: Number(row["created_ms"]),
});

/**
 * This function gives the silences of the table that did not end before `fromMs`, in the order of their ends, the last
 * end first. The engine reads them at each tick with the time of the tick, so a silence of an old end costs nothing.
 */
export const storedSilences = (db: DatabaseSync, fromMs: number): StoredSilence[] =>
  db.prepare("SELECT * FROM silences WHERE ends_ms > ? ORDER BY ends_ms DESC, id").all(fromMs).map(silenceOf);

/**
 * This function adds a silence of the principal `createdBy` at `nowMs`, and gives it with its id. It also removes the
 * silences that ended more than `SILENCE_KEEP_MS` ago. It throws a `SilencesFullError` when `MAX_SILENCES` silences did not end.
 */
export const addSilence = (db: DatabaseSync, input: SilenceInput, createdBy: string, nowMs: number): StoredSilence =>
  inSpan("INSERT", "silences", (span) => {
    db.prepare("DELETE FROM silences WHERE ends_ms <= ?").run(nowMs - SILENCE_KEEP_MS);
    const open = Number(db.prepare("SELECT COUNT(*) AS count FROM silences WHERE ends_ms > ?").get(nowMs)?.["count"] ?? 0);
    if (open >= MAX_SILENCES) throw new SilencesFullError(`the sink has ${MAX_SILENCES} silences that did not end: end a silence first`);
    const silence: StoredSilence = { id: randomUUID(), ...input, createdBy, createdMs: nowMs };
    db.prepare("INSERT INTO silences (id, matchers, starts_ms, ends_ms, comment, created_by, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      silence.id,
      JSON.stringify(silence.matchers),
      silence.startsMs,
      silence.endsMs,
      silence.comment ?? null,
      createdBy,
      nowMs,
    );
    span.setAttribute("otel_sink.silence.id", silence.id);
    return silence;
  });

/**
 * This function ends a silence of the table at `nowMs`. A silence that did not start gets no time at all. A silence that
 * ended before keeps its end, so a second call changes nothing. It gives false when the table has no silence with the id.
 */
export const endSilence = (db: DatabaseSync, id: string, nowMs: number): boolean =>
  inSpan("UPDATE", "silences", (span) => {
    span.setAttribute("otel_sink.silence.id", id);
    return Number(db.prepare("UPDATE silences SET starts_ms = min(starts_ms, ?1), ends_ms = min(ends_ms, ?1) WHERE id = ?2").run(nowMs, id).changes) > 0;
  });
