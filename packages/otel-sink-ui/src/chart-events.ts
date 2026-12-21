/**
 * The model of the events of the charts (annotations): the parameters of the route `chart-events` of the sink, the
 * decoder of its answer, the places of the marks and regions on a chart, the filter of the kinds, and the requests of
 * the notes in the shape of the annotations API of Grafana. It has no React and no browser API, so the tests run it in
 * Node.js.
 */
import { arrayOf, isRecord, numberOf, readText, textOf } from "@mark1russell7/optional/read";
import type { SinkParams, TimeRange } from "./model.ts";

/** The most events that a chart asks for. The sink answers at most 1000 rows. */
export const CHART_EVENT_LIMIT = 500;

/** The kind of a note of a person. The kind of an event record is its event name. */
export const NOTE_KIND = "note";

/** One event of a chart: an event record of the logs, or a note */
export interface ChartEvent {
  /** The id of a note, or null for an event record. Only a note takes a change. */
  readonly id: number | null;
  /** The event name, or `note` */
  readonly kind: string;
  readonly timeMs: number;
  /** The end of a region, or null for a mark */
  readonly timeEndMs: number | null;
  readonly text: string;
  readonly tags: readonly string[];
  readonly service: string | null;
  /** The link of the event: an `http` or `https` URL, or null */
  readonly url: string | null;
  readonly traceId: string | null;
  /** The person who wrote the note, or null */
  readonly login: string | null;
}

/** The count of the events of one kind in the range */
export interface KindCount {
  readonly kind: string;
  readonly count: number;
}

/** The events of the range of a chart */
export interface ChartEvents {
  /** The events, the newest first */
  readonly events: readonly ChartEvent[];
  /** The count of each kind in the range, also of the kinds past the limit */
  readonly kinds: readonly KindCount[];
  /** True when the range has more events than the chart asked for */
  readonly truncated: boolean;
}

/** The filter of the events of a chart */
export interface ChartEventFilter {
  readonly range: TimeRange;
  /** Only the event records of this service, when it is given. The notes stay. */
  readonly service?: string | undefined;
  /** The patterns of the event names that the chart asks for: a name, or a prefix with a last `*`. The default is each name. */
  readonly names?: readonly string[] | undefined;
}

/** This function gives the parameters of the route `chart-events` for a filter. */
export const chartEventParams = (filter: ChartEventFilter): SinkParams => ({
  since: Math.floor(filter.range.fromMs),
  until: Math.ceil(filter.range.toMs),
  limit: CHART_EVENT_LIMIT,
  ...(filter.service === undefined || filter.service === "" ? {} : { service: filter.service }),
  ...(filter.names === undefined || filter.names.length === 0 ? {} : { name: filter.names.join(",") }),
});

/** This function gives an `http` or `https` URL, or null. A link of another scheme, for example `javascript:`, is no link. */
export const safeLink = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
};

const nullableText = (value: unknown, key: string): string | null => textOf(value, key) ?? null;

const readEvent = (value: unknown): ChartEvent | undefined => {
  const kind = textOf(value, "kind");
  const timeMs = numberOf(value, "timeMs");
  if (kind === undefined || timeMs === undefined) return undefined;
  const end = numberOf(value, "timeEndMs");
  const id = numberOf(value, "id");
  return {
    id: id !== undefined && Number.isSafeInteger(id) && id > 0 ? id : null,
    kind,
    timeMs,
    timeEndMs: end !== undefined && end > timeMs ? end : null,
    text: textOf(value, "text") ?? kind,
    tags: arrayOf(value, "tags", readText) ?? [],
    service: nullableText(value, "service"),
    // The page checks the link again: an answer of another server must not give a `javascript:` link.
    url: safeLink(isRecord(value) ? value["url"] : undefined),
    traceId: nullableText(value, "traceId"),
    login: nullableText(value, "login"),
  };
};

const readKind = (value: unknown): KindCount | undefined => {
  const kind = textOf(value, "kind");
  return kind === undefined ? undefined : { kind, count: numberOf(value, "count") ?? 0 };
};

/** This function decodes the answer of the route `chart-events`. It gives `undefined` for an answer of another shape. */
export const readChartEvents = (answer: unknown): ChartEvents | undefined => {
  const events = arrayOf(answer, "annotations", readEvent);
  if (events === undefined) return undefined;
  return { events, kinds: arrayOf(answer, "kinds", readKind) ?? [], truncated: isRecord(answer) && answer["truncated"] === true };
};

/** The place of one event on a chart, in pixels from the left edge of the plot */
export interface MarkPlace {
  readonly event: ChartEvent;
  readonly left: number;
  /** The width of a region, or 0 for a mark */
  readonly width: number;
}

/**
 * This function gives the place of each event of the range on a plot of `width` pixels. A region that starts before
 * the range or ends after it gets the part in the range. An event out of the range gets no place. The order is the
 * order of the events.
 */
export const markPlaces = (events: readonly ChartEvent[], range: TimeRange, width: number): MarkPlace[] => {
  const span = range.toMs - range.fromMs;
  if (!(span > 0) || !(width > 0)) return [];
  const x = (ms: number): number => ((Math.min(Math.max(ms, range.fromMs), range.toMs) - range.fromMs) / span) * width;
  return events.flatMap((event) => {
    const end = event.timeEndMs ?? event.timeMs;
    if (end < range.fromMs || event.timeMs > range.toMs) return [];
    const left = x(event.timeMs);
    return [{ event, left, width: event.timeEndMs === null ? 0 : Math.max(x(end) - left, 1) }];
  });
};

/** This function gives the time at a place on a plot of `width` pixels, as a whole millisecond in the range. */
export const timeAt = (range: TimeRange, width: number, x: number): number => {
  if (!(width > 0)) return Math.round(range.toMs);
  const share = Math.min(Math.max(x / width, 0), 1);
  return Math.round(range.fromMs + share * (range.toMs - range.fromMs));
};

/** This function gives the events whose kind is not hidden. */
export const shownEvents = (events: readonly ChartEvent[], hidden: ReadonlySet<string>): ChartEvent[] => events.filter((event) => !hidden.has(event.kind));

/** The colors of the kinds of events, from the palette of the Grafana theme. A note has the first color. */
const KIND_COLORS = ["#ff9830", "#8ab8ff", "#b877d9", "#73bf69", "#f2cc0c", "#ff7383", "#5794f2", "#96d98d"] as const;

/** This function gives the color of a kind: one color for each kind, the same at each load. */
export const kindColor = (kind: string): string => {
  if (kind === NOTE_KIND) return KIND_COLORS[0];
  let hash = 0;
  for (let i = 0; i < kind.length; i++) hash = (hash * 31 + kind.charCodeAt(i)) >>> 0;
  return KIND_COLORS[1 + (hash % (KIND_COLORS.length - 1))] ?? KIND_COLORS[1];
};

/** The text of a note that a person types, before the page sends it */
export interface NoteDraft {
  readonly timeMs: number;
  /** The end of a region, or undefined for a mark */
  readonly timeEndMs?: number | undefined;
  readonly text: string;
  /** The tags, with a comma between two tags */
  readonly tags: string;
}

/** The problems of a draft of a note. A draft with no problems can go to the sink. */
export const draftProblems = (draft: NoteDraft): string[] => [
  ...(draft.text.trim() === "" ? ["Type the text of the note."] : []),
  ...(Number.isFinite(draft.timeMs) ? [] : ["Give the time of the note."]),
  ...(draft.timeEndMs !== undefined && !(draft.timeEndMs > draft.timeMs) ? ["The end must be after the start."] : []),
];

/** The tags of a draft: the texts between the commas, with no spaces at the ends, each one time */
export const draftTags = (tags: string): string[] => [...new Set(tags.split(",").map((tag) => tag.trim()).filter((tag) => tag !== ""))];

/** A request of the annotations API of Grafana: the method, the path and the JSON body */
export interface NoteRequest {
  readonly method: "POST" | "PUT" | "DELETE";
  readonly path: string;
  readonly body?: { readonly time: number; readonly timeEnd: number | null; readonly text: string; readonly tags: readonly string[] } | undefined;
}

/**
 * This function gives the request of a change of a note: a new note with no id, a full change with an id and a
 * draft, or a delete with an id and no draft.
 */
export const noteRequest = (id: number | null, draft: NoteDraft | null): NoteRequest => {
  const body = draft === null ? undefined : { time: Math.round(draft.timeMs), timeEnd: draft.timeEndMs === undefined ? null : Math.round(draft.timeEndMs), text: draft.text.trim(), tags: draftTags(draft.tags) };
  if (id === null) {
    if (body === undefined) throw new Error("a new note needs a draft");
    return { method: "POST", path: "/api/annotations", body };
  }
  return draft === null ? { method: "DELETE", path: `/api/annotations/${String(id)}` } : { method: "PUT", path: `/api/annotations/${String(id)}`, body };
};

/**
 * The function that sends a change of a note. A page gives it: for example a fetch of `<sink><path>` with the method
 * and the JSON body, or a procedure call of the site. It rejects when the change fails. With no function, the charts
 * show the notes, and a person cannot change them.
 */
export type NoteWrite = (request: NoteRequest) => Promise<unknown>;

/**
 * This function gives a `NoteWrite` that sends each request with `fetch` to a sink at `base`, for example
 * `http://127.0.0.1:4318`. A status that is not 2xx rejects with the message of the answer.
 */
export const fetchNoteWrite =
  (base: string, send: typeof fetch = fetch): NoteWrite =>
  async (request) => {
    const response = await send(`${base.replace(/\/+$/, "")}${request.path}`, {
      method: request.method,
      ...(request.body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(request.body) }),
    });
    const answer: unknown = await response.json().catch(() => null);
    if (!response.ok) throw new Error(textOf(answer, "message") ?? `The sink answered ${String(response.status)}.`);
    return answer;
  };

/** This function gives the value of a `datetime-local` input for a time: the local date and time to the minute. */
export const localInputOf = (ms: number): string => {
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** This function gives the time of the value of a `datetime-local` input, or NaN for an empty or a bad value. */
export const msOfLocalInput = (value: string): number => {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (match === null) return Number.NaN;
  const [, y, mo, d, h, mi, s] = match.map(Number) as [number, number, number, number, number, number, number | undefined];
  return new Date(y, mo - 1, d, h, mi, Number.isNaN(s) || s === undefined ? 0 : s).getTime();
};

