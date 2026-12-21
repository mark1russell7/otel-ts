/**
 * The events of the charts (annotations). An event of a chart is an event record of the logs (a log record with an
 * event name, for example a deploy, a restart, a CI run or an alert) or a note of a person. A chart shows each one as a
 * mark at its time, or as a region from its time to its end.
 *
 * The sink gives them in two shapes: its own read (`GET /api/chart-events`), and the annotations API of Grafana
 * (`/api/annotations`). A note goes into the table `notes` through the write routes of the annotations API. The
 * retention rules do not apply to the notes: a person deletes a note.
 *
 * A producer of an event record can give these attributes:
 *
 * - `annotation.time_end`: the end of a region, in milliseconds since the epoch. With no end, the event is a mark.
 * - `annotation.tags`: the tags of the event, as a list of texts or as one text with a comma between two tags.
 * - `annotation.url`, `url.full` or `cicd.pipeline.run.url.full`: the link of the event. Only an `http` or `https` URL is a link.
 */
import type { DatabaseSync } from "node:sqlite";
import { readTransaction } from "@mark1russell7/sqlite";
import { SpanKind, SpanStatusCode, trace, type Span } from "@opentelemetry/api";
import { ATTR_DB_COLLECTION_NAME, ATTR_DB_OPERATION_NAME, ATTR_DB_QUERY_SUMMARY, ATTR_DB_SYSTEM_NAME, ATTR_ERROR_TYPE, DB_SYSTEM_NAME_VALUE_SQLITE } from "@mark1russell7/otel-ts/semconv";
import type { Value } from "./otlp.ts";
import { MAX_LIMIT, windowProblems, type Window } from "./query.ts";
import { ALL_LOGS, globOf, patternProblems, serviceParam, sinceNs } from "./tables.ts";

/** The kind of a note of a person. The kind of an event record is its event name. */
export const NOTE_KIND = "note";

/** The attribute of an event record with the end of its region, in milliseconds since the epoch */
export const ATTR_ANNOTATION_TIME_END = "annotation.time_end";

/** The attribute of an event record with its tags: a list of texts, or one text with a comma between two tags */
export const ATTR_ANNOTATION_TAGS = "annotation.tags";

/** The attributes of an event record that can hold its link, in the order of the read. The first `http` or `https` URL is the link. */
export const LINK_ATTRIBUTES: readonly string[] = ["annotation.url", "url.full", "cicd.pipeline.run.url.full"];

/** One event of a chart: an event record or a note */
export interface AnnotationView {
  /** The id of a note, or null for an event record */
  readonly id: number | null;
  /** The event name of an event record, or `note` */
  readonly kind: string;
  /** The time of the mark or the start of the region, in milliseconds since the epoch */
  readonly timeMs: number;
  /** The end of the region, or null for a mark */
  readonly timeEndMs: number | null;
  /** The body of the event record, or its event name when it has no body. The text of a note. */
  readonly text: string;
  /** The kind first, then the other tags */
  readonly tags: readonly string[];
  /** The service of the event record, or null for a note */
  readonly service: string | null;
  /** The link of the event: an `http` or `https` URL, or null */
  readonly url: string | null;
  readonly traceId: string | null;
  readonly spanId: string | null;
  /** The person who wrote the note, or null */
  readonly login: string | null;
  /** The attributes of the event record. A note has none. */
  readonly attributes: { readonly [key: string]: Value };
  /** The time when the note was written, in milliseconds since the epoch. For an event record, it is its time. */
  readonly createdMs: number;
  /** The last change of a note, in milliseconds since the epoch. For an event record, it is its time. */
  readonly updatedMs: number;
}

/** The count of the events of one kind in the window, for the filter of the kinds */
export interface KindCount {
  readonly kind: string;
  readonly count: number;
}

/** The answer of `GET /api/chart-events` */
export interface AnnotationAnswer {
  /** The events of the window, the newest first */
  readonly annotations: readonly AnnotationView[];
  /**
   * The count of each kind in the window, also of the kinds past the limit, the largest count first. It has at most
   * `MAX_KINDS` kinds of event records, and the notes.
   */
  readonly kinds: readonly KindCount[];
  /** True when the window has more events than `limit` */
  readonly truncated: boolean;
}

/** The window of a read of the events of a chart */
export interface AnnotationWindow extends Window {
  /** The patterns of the event names: one name, or a prefix with a last `*`. The default is each event name (`*`). */
  readonly names?: readonly string[] | undefined;
  /** False for no notes. The default is true. A note has no service, so the filter of the service does not remove it. */
  readonly notes?: boolean | undefined;
  /** Only the events with each of these tags. With `matchAny`, only the events with one of them or more. */
  readonly tags?: readonly string[] | undefined;
  readonly matchAny?: boolean | undefined;
}

/**
 * The event names of the alert rules of the sink: a change of the state of an alert instance, and a notice of an alert.
 * The type `alert` of the annotations API of Grafana gives the event records with these names.
 */
export const ALERT_EVENT_NAMES: readonly string[] = ["otel_sink.alert.state", "otel_sink.alert.notification"];

/** The attribute of an alert record with the new state of the alert instance */
export const ATTR_ALERT_STATE = "otel_sink.alert.state";

/** The attribute of an alert record with the previous state of the alert instance */
export const ATTR_ALERT_PREVIOUS = "otel_sink.alert.previous";

/** The most kinds of event records in the counts of one read. The kinds with the largest counts come first. */
export const MAX_KINDS = 100;

/** The most patterns of event names in one read */
export const MAX_NAMES = 32;

/** This function gives the problems of a window of the events of a chart. The receiver answers a window with problems with 400. */
export const annotationWindowProblems = (window: AnnotationWindow): string[] => [
  ...windowProblems(window),
  ...((window.names?.length ?? 0) > MAX_NAMES ? [`name must have at most ${MAX_NAMES} patterns`] : []),
  ...(window.names ?? []).flatMap((name) => patternProblems(name, "an event name")),
  ...((window.tags?.length ?? 0) > MAX_TAGS ? [`tags must have at most ${MAX_TAGS} tags`] : []),
];

type Row = Record<string, unknown>;

const tracer = () => trace.getTracer("@mark1russell7/otel-sink");

/**
 * This function runs `work` in a span of a database operation, with the names of the semantic conventions of
 * databases. An error gets its type and its status on the span.
 */
const inSpan = <T>(operation: string, collection: string, work: (span: Span) => T): T =>
  tracer().startActiveSpan(
    `${operation} ${collection}`,
    {
      kind: SpanKind.CLIENT,
      attributes: {
        [ATTR_DB_SYSTEM_NAME]: DB_SYSTEM_NAME_VALUE_SQLITE,
        [ATTR_DB_OPERATION_NAME]: operation,
        [ATTR_DB_COLLECTION_NAME]: collection,
        [ATTR_DB_QUERY_SUMMARY]: `${operation} ${collection}`,
      },
    },
    (span) => {
      try {
        return work(span);
      } catch (error) {
        span.setAttribute(ATTR_ERROR_TYPE, error instanceof Error ? error.name : "Error");
        span.recordException(error instanceof Error ? error : String(error));
        span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) });
        throw error;
      } finally {
        span.end();
      }
    },
  );

/** This function gives a time in milliseconds from a number or a text of a number, or null. */
const msOf = (value: unknown): number | null => {
  const ms = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
};

/** This function gives the tags of an attribute: a list of texts, or one text with a comma between two tags. */
const tagsOf = (value: unknown): string[] => {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  return list.filter((tag): tag is string => typeof tag === "string").map((tag) => tag.trim()).filter((tag) => tag !== "");
};

/** This function gives an `http` or `https` URL of a value, or null. A link of another scheme, for example `javascript:`, is no link. */
export const safeUrl = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
};

/** This function gives the kind first and then the other tags, with each tag one time. */
const withKind = (kind: string, tags: readonly string[]): string[] => [...new Set([kind, ...tags])];

/** This function gives the event of a chart for an event record. An end before the start gives a mark. */
export const annotationOfEvent = (record: {
  readonly timeMs: number;
  readonly service: string;
  readonly body: string | null;
  readonly traceId: string | null;
  readonly spanId: string | null;
  readonly eventName: string;
  readonly attributes: { readonly [key: string]: Value };
}): AnnotationView => {
  const end = msOf(record.attributes[ATTR_ANNOTATION_TIME_END]);
  return {
    id: null,
    kind: record.eventName,
    timeMs: record.timeMs,
    timeEndMs: end !== null && end > record.timeMs ? end : null,
    text: record.body === null || record.body === "" ? record.eventName : record.body,
    tags: withKind(record.eventName, tagsOf(record.attributes[ATTR_ANNOTATION_TAGS])),
    service: record.service,
    url: LINK_ATTRIBUTES.map((key) => safeUrl(record.attributes[key])).find((url) => url !== null) ?? null,
    traceId: record.traceId,
    spanId: record.spanId,
    login: null,
    attributes: record.attributes,
    createdMs: record.timeMs,
    updatedMs: record.timeMs,
  };
};

const noteOf = (row: Row): AnnotationView => ({
  id: Number(row["id"]),
  kind: NOTE_KIND,
  timeMs: Number(row["time_ms"]),
  timeEndMs: row["time_end_ms"] === null ? null : Number(row["time_end_ms"]),
  text: String(row["text"]),
  tags: withKind(NOTE_KIND, JSON.parse(String(row["tags"])) as string[]),
  service: null,
  url: null,
  traceId: null,
  spanId: null,
  login: row["login"] === null ? null : String(row["login"]),
  attributes: {},
  createdMs: Number(row["created_ms"]),
  updatedMs: Number(row["updated_ms"]),
});

/** This function tells if the tags of an event pass the tag filter of a window. */
const tagsPass = (window: AnnotationWindow, tags: readonly string[]): boolean => {
  const wanted = window.tags ?? [];
  if (wanted.length === 0) return true;
  return window.matchAny === true ? wanted.some((tag) => tags.includes(tag)) : wanted.every((tag) => tags.includes(tag));
};

/** The filter of the event names: one GLOB for each pattern, and the parameters */
const namesFilter = (window: AnnotationWindow): { readonly sql: string; readonly params: string[] } => {
  const names = window.names === undefined || window.names.length === 0 ? ["*"] : window.names;
  return { sql: `(${names.map(() => "event_name GLOB ?").join(" OR ")})`, params: names.map(globOf) };
};

/** The filter of a window over the event records: the names, the start, the service and the end */
const eventFilter = (window: AnnotationWindow): { readonly sql: string; readonly params: (string | bigint)[] } => {
  const names = namesFilter(window);
  return {
    sql: `event_name IS NOT NULL AND ${names.sql} AND time_ns >= ?${window.service === undefined ? "" : " AND service = ?"}${window.untilMs === undefined ? "" : " AND time_ns < ?"}`,
    params: [...names.params, sinceNs(window), ...serviceParam(window)],
  };
};

/** The filter of a window over the notes: a note is in the window when its mark or a part of its region is in it */
const noteFilter = (window: Window): { readonly sql: string; readonly params: number[] } => ({
  sql: `COALESCE(time_end_ms, time_ms) >= ?${window.untilMs === undefined ? "" : " AND time_ms < ?"}`,
  params: [window.sinceMs, ...(window.untilMs === undefined ? [] : [window.untilMs])],
});

/**
 * This function reads the events of a chart in the window, the newest first: the event records whose event name
 * matches a pattern, and the notes. A region of an event record is in the window when its start is in it. A note is in
 * the window when its mark or a part of its region is in it. The read is one span `SELECT annotations`.
 *
 * The tag filter reads at most `MAX_LIMIT` rows of each source, and then it keeps the rows with the tags.
 */
export const annotations = (db: DatabaseSync, window: AnnotationWindow): AnnotationAnswer =>
  inSpan("SELECT", "annotations", (span) => {
    const read = (window.tags?.length ?? 0) > 0 ? MAX_LIMIT : window.limit + 1;
    const events = eventFilter(window);
    const notes = noteFilter(window);
    const withNotes = window.notes !== false;
    const answer = readTransaction(db, () => {
      const eventRows = db
        .prepare(`SELECT time_ns / 1000000 AS timeMs, service, body, trace_id AS traceId, span_id AS spanId, attributes, event_name AS eventName FROM ${ALL_LOGS} WHERE ${events.sql} ORDER BY time_ns DESC LIMIT ?`)
        .all(...events.params, read);
      const noteRows = withNotes ? db.prepare(`SELECT * FROM notes WHERE ${notes.sql} ORDER BY time_ms DESC LIMIT ?`).all(...notes.params, read) : [];
      const kindRows = db
        .prepare(`SELECT event_name AS kind, COUNT(*) AS count FROM ${ALL_LOGS} WHERE ${events.sql} GROUP BY event_name ORDER BY count DESC, event_name LIMIT ?`)
        .all(...events.params, MAX_KINDS);
      const noteCount = withNotes ? Number(db.prepare(`SELECT COUNT(*) AS count FROM notes WHERE ${notes.sql}`).get(...notes.params)?.["count"] ?? 0) : 0;
      return { eventRows, noteRows, kindRows, noteCount };
    });
    const all = [
      ...answer.eventRows.map((row) =>
        annotationOfEvent({
          timeMs: Number(row["timeMs"]),
          service: String(row["service"]),
          body: row["body"] === null ? null : String(row["body"]),
          traceId: row["traceId"] === null ? null : String(row["traceId"]),
          spanId: row["spanId"] === null ? null : String(row["spanId"]),
          eventName: String(row["eventName"]),
          attributes: JSON.parse(String(row["attributes"])) as AnnotationView["attributes"],
        }),
      ),
      ...answer.noteRows.map(noteOf),
    ]
      .filter((event) => tagsPass(window, event.tags))
      .sort((a, b) => b.timeMs - a.timeMs);
    const kinds = [
      ...answer.kindRows.map((row) => ({ kind: String(row["kind"]), count: Number(row["count"]) })),
      ...(answer.noteCount > 0 ? [{ kind: NOTE_KIND, count: answer.noteCount }] : []),
    ].sort((a, b) => b.count - a.count || (a.kind < b.kind ? -1 : 1));
    const shown = all.slice(0, window.limit);
    span.setAttributes({ "otel_sink.annotations.count": shown.length, "otel_sink.annotations.kinds": kinds.length, "otel_sink.annotations.truncated": all.length > window.limit });
    return { annotations: shown, kinds, truncated: all.length > window.limit };
  });

/** The most characters of the text of a note */
export const MAX_NOTE_TEXT = 4000;
/** The most tags of a note, and of a tag filter */
export const MAX_TAGS = 16;
/** The most characters of one tag, and of the login of a note */
export const MAX_TAG = 100;
/** The most notes of a sink. A note past it gets a refusal. */
export const MAX_NOTES = 100_000;

/** The input of a new note, or of a full change of a note */
export interface NoteInput {
  /** The time of the mark or the start of the region, in milliseconds since the epoch */
  readonly timeMs: number;
  /** The end of the region, or null (or no end) for a mark */
  readonly timeEndMs?: number | null | undefined;
  readonly text: string;
  readonly tags?: readonly string[] | undefined;
  /** The person who wrote the note: the id of the principal of the request, from the request hook of the sink */
  readonly login?: string | undefined;
}

/** The fields of a note that a patch changes. A field that is not in it stays. A change keeps the author of the note. */
export type NotePatch = Partial<Omit<NoteInput, "login">>;

/**
 * This function reads a note from a body of the annotations API of Grafana: `time`, `timeEnd`, `text` and `tags`.
 * With `partial`, each field is optional (a `PATCH`). It gives the note, or the problems of the body. The function
 * ignores a `login` of the body: the login of a note comes from the request hook of the sink.
 */
export const readNote = (body: unknown, partial: boolean): { readonly note: NotePatch } | { readonly problems: string[] } => {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { problems: ["the body must be a JSON object"] };
  const record = body as Record<string, unknown>;
  const problems: string[] = [];
  const note: { -readonly [K in keyof NotePatch]?: NotePatch[K] } = {};
  const time = record["time"];
  if (time !== undefined || !partial) {
    if (typeof time === "number" && Number.isSafeInteger(time) && time >= 0) note.timeMs = time;
    else problems.push("time must be a time in milliseconds from 0");
  }
  const end = record["timeEnd"];
  if (end !== undefined) {
    if (end === null || end === 0) note.timeEndMs = null;
    else if (typeof end === "number" && Number.isSafeInteger(end) && end >= 0) note.timeEndMs = end;
    else problems.push("timeEnd must be a time in milliseconds from 0, or null");
  }
  const text = record["text"];
  if (text !== undefined || !partial) {
    if (typeof text === "string" && text.trim() !== "" && text.length <= MAX_NOTE_TEXT) note.text = text;
    else problems.push(`text must have from 1 to ${MAX_NOTE_TEXT} characters`);
  }
  const tags = record["tags"];
  if (tags !== undefined && tags !== null) {
    if (Array.isArray(tags) && tags.length <= MAX_TAGS && tags.every((tag) => typeof tag === "string" && tag.trim() !== "" && tag.length <= MAX_TAG))
      note.tags = [...new Set((tags as string[]).map((tag) => tag.trim()))];
    else problems.push(`tags must be a list of at most ${MAX_TAGS} texts of 1 to ${MAX_TAG} characters`);
  }
  if (note.timeMs !== undefined && typeof note.timeEndMs === "number" && note.timeEndMs < note.timeMs) problems.push("timeEnd must not be before time");
  return problems.length > 0 ? { problems } : { note };
};

/** The refusal of a write of a note: the sink has `MAX_NOTES` notes */
export class NotesFullError extends Error {
  override readonly name = "NotesFullError";
}

/** This function adds a note at `nowMs`, and gives its id. It throws a `NotesFullError` when the sink has `MAX_NOTES` notes. */
export const addNote = (db: DatabaseSync, note: NoteInput, nowMs: number): number =>
  inSpan("INSERT", "notes", (span) => {
    const count = Number(db.prepare("SELECT COUNT(*) AS count FROM notes").get()?.["count"] ?? 0);
    if (count >= MAX_NOTES) throw new NotesFullError(`the sink has ${MAX_NOTES} notes: delete a note first`);
    const end = note.timeEndMs ?? null;
    const row = db
      .prepare("INSERT INTO notes (time_ms, time_end_ms, text, tags, login, created_ms, updated_ms) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id")
      .get(note.timeMs, end !== null && end > note.timeMs ? end : null, note.text, JSON.stringify(note.tags ?? []), note.login ?? null, nowMs, nowMs);
    const id = Number(row?.["id"]);
    span.setAttribute("otel_sink.annotation.id", id);
    return id;
  });

/**
 * This function changes the fields of a note that `patch` gives, at `nowMs`. It gives false when the sink has no note
 * with the id. A change that puts the end before the start gives a mark. The login of the note does not change.
 */
export const changeNote = (db: DatabaseSync, id: number, patch: NotePatch, nowMs: number): boolean =>
  inSpan("UPDATE", "notes", (span) => {
    span.setAttribute("otel_sink.annotation.id", id);
    const old = db.prepare("SELECT * FROM notes WHERE id = ?").get(id);
    if (old === undefined) return false;
    const timeMs = patch.timeMs ?? Number(old["time_ms"]);
    const end = patch.timeEndMs === undefined ? (old["time_end_ms"] === null ? null : Number(old["time_end_ms"])) : patch.timeEndMs;
    db.prepare("UPDATE notes SET time_ms = ?, time_end_ms = ?, text = ?, tags = ?, updated_ms = ? WHERE id = ?").run(
      timeMs,
      end !== null && end > timeMs ? end : null,
      patch.text ?? String(old["text"]),
      patch.tags === undefined ? String(old["tags"]) : JSON.stringify(patch.tags),
      nowMs,
      id,
    );
    return true;
  });

/** This function deletes a note. It gives false when the sink has no note with the id. */
export const deleteNote = (db: DatabaseSync, id: number): boolean =>
  inSpan("DELETE", "notes", (span) => {
    span.setAttribute("otel_sink.annotation.id", id);
    return Number(db.prepare("DELETE FROM notes WHERE id = ?").run(id).changes) > 0;
  });

/** One annotation in the shape of the annotations API of Grafana (`GET /api/annotations`) */
export interface GrafanaAnnotation {
  /** The id of a note, or 0 for an event record. Only a note takes a change. */
  readonly id: number;
  readonly alertId: number;
  readonly dashboardId: number;
  readonly dashboardUID: string;
  readonly panelId: number;
  readonly userId: number;
  readonly newState: string;
  readonly prevState: string;
  readonly created: number;
  readonly updated: number;
  readonly time: number;
  /** The end of the region, or the time for a mark */
  readonly timeEnd: number;
  readonly text: string;
  readonly tags: readonly string[];
  readonly login: string;
  readonly email: string;
  readonly avatarUrl: string;
  /** The fields of the sink: the kind, the service, the link and the trace of the event */
  readonly data: { readonly kind: string; readonly service: string | null; readonly url: string | null; readonly traceId: string | null; readonly spanId: string | null };
}

/** This function gives a text attribute of an event, or an empty text. */
const textAttribute = (event: AnnotationView, key: string): string => {
  const value = event.attributes[key];
  return typeof value === "string" ? value : "";
};

/**
 * This function gives an event of a chart in the shape of the annotations API of Grafana. An alert record gives the
 * new state and the previous state of its alert instance in `newState` and `prevState`.
 */
export const grafanaAnnotationOf = (event: AnnotationView): GrafanaAnnotation => ({
  id: event.id ?? 0,
  alertId: 0,
  dashboardId: 0,
  dashboardUID: "",
  panelId: 0,
  userId: 0,
  newState: textAttribute(event, ATTR_ALERT_STATE),
  prevState: textAttribute(event, ATTR_ALERT_PREVIOUS),
  created: event.createdMs,
  updated: event.updatedMs,
  time: event.timeMs,
  timeEnd: event.timeEndMs ?? event.timeMs,
  text: event.text,
  tags: event.tags,
  login: event.login ?? "",
  email: "",
  avatarUrl: "",
  data: { kind: event.kind, service: event.service, url: event.url, traceId: event.traceId, spanId: event.spanId },
});

/** The most annotations of a Grafana read without `limit` */
export const GRAFANA_ANNOTATION_LIMIT = 100;

/**
 * This function gives the window of a read of the annotations API of Grafana: `from` and `to` in milliseconds,
 * `limit`, each `tags`, `matchAny` and `type`. The default range is the last hour. The type `alert` gives only the
 * records of the alert rules (`ALERT_EVENT_NAMES`) and no notes. The type `annotation` gives each kind.
 */
export const grafanaAnnotationWindow = (params: URLSearchParams, nowMs: number): AnnotationWindow => {
  const from = params.get("from");
  const to = params.get("to");
  const limit = params.get("limit");
  const tags = params.getAll("tags").filter((tag) => tag !== "");
  return {
    sinceMs: from === null || from === "" ? nowMs - 60 * 60 * 1000 : Number(from),
    ...(to === null || to === "" ? {} : { untilMs: Number(to) }),
    // Grafana asks for 100 by default and for more in a large dashboard: the sink gives at most `MAX_LIMIT`.
    limit: limit === null || limit === "" ? GRAFANA_ANNOTATION_LIMIT : Math.min(Number(limit), MAX_LIMIT),
    ...(tags.length === 0 ? {} : { tags }),
    ...(params.get("matchAny") === "true" ? { matchAny: true } : {}),
    ...(params.get("type") === "alert" ? { names: [...ALERT_EVENT_NAMES], notes: false } : {}),
  };
};
