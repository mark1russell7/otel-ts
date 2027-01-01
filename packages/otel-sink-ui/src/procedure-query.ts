/**
 * The query function of the views for a host that gives the sink as procedures. A procedure is a named function with
 * one JSON input and one JSON answer, at the address `<base>sink/<name>`. This module is the entry `./procedure-query`.
 *
 * - `procedureQuery` gives the `SinkQuery` of `mount`. It sends each route to its procedure: `chart-events` goes to
 *   `chartEvents`, and a route of `PAGE_PROCEDURES` goes to its own name.
 * - `procedureNoteWrite` gives the `NoteWrite` of `mount`, and `procedureCall` gives the call of each other procedure.
 * - A failed call rejects with a `ProcedureProblem`: its problems, its code, its trace and the position of the fault of a
 *   refused query. The views show the problems and mark the position.
 * - `refusalText` and `withErrorRecord` are for the host. The wire of a procedure has only a code and a message, so the host
 *   puts the position and the error record in the message. This module takes them out again.
 *
 * Each call has a CLIENT span with the HTTP names (`tracedFetch` of `@mark1russell7/otel-ts/spans`) and a `traceparent`.
 * With no SDK, the call has a new trace. Thus the span of the host and the error of the page have the same trace id.
 */
import { context, isSpanContextValid, trace as traces, type Context, type Tracer } from "@opentelemetry/api";
import { isRecord, textOf } from "@mark1russell7/optional/read";
import { callTrace } from "@mark1russell7/otel-ts/call-trace";
import { tracedFetch } from "@mark1russell7/otel-ts/spans";
import type { NoteRequest, NoteWrite } from "./chart-events.ts";
import type { SinkParams, SinkQuery, SinkRoute } from "./model.ts";

/** The scope of the spans of the calls. It is the scope of the views (`TELEMETRY_SCOPE`). A test holds the two equal. */
const SCOPE = "@mark1russell7/otel-sink-ui";

/** A route with a slash. Its procedure has a name of its own, because the name of a procedure has only letters. */
type SlashRoute = Extract<SinkRoute, `${string}/${string}`>;

/** The procedure of each route with a slash */
export const PAGE_PROCEDURES: Readonly<Record<SlashRoute, string>> = {
  "logs/page": "logsPage",
  "traces/page": "tracesPage",
  "trace/stitched": "stitchedTrace",
  "flame/spans": "flameSpans",
  "trace-shape/ratchet": "traceShapeRatchet",
  "coverage/floors": "coverageFloors",
};

/** The field of the list in the answer of each procedure whose sink body is a list. Each other procedure gives the body as it is. */
export const LIST_FIELDS: Readonly<Partial<Record<SinkRoute, string>>> = {
  slowest: "spans",
  services: "services",
  events: "events",
  points: "points",
  slo: "budgets",
  logs: "logs",
  links: "links",
  profiles: "profiles",
};

/** The parameters that are a list in one text, with the input field of the list: `name=a,b` of `chart-events` becomes `names: ["a", "b"]`. */
const LIST_PARAMS: Readonly<Partial<Record<SinkRoute, Readonly<Record<string, string>>>>> = { "chart-events": { name: "names" } };

/** The parameters that the procedures take as numbers */
const NUMBER_PARAMS: ReadonlySet<string> = new Set(["since", "until", "limit", "severity", "timeoutMs", "step", "spans"]);

/** The parameters that the procedures take as true or false */
const FLAG_PARAMS: ReadonlySet<string> = new Set(["pages"]);

/** This function gives the own value of a key, and no value of the prototype. */
const own = <T>(table: Readonly<Record<string, T>>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

/**
 * This function gives the name of the procedure of a route, or undefined for a text that is not a route. The name has
 * only letters, so a call cannot reach another address of the host.
 */
export const procedureName = (route: string): string | undefined => {
  const named = own(PAGE_PROCEDURES, route);
  if (named !== undefined) return named;
  return /^[a-z]+(?:-[a-z]+)*$/.test(route) ? route.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()) : undefined;
};

/** One value of the input of a procedure */
export type ProcedureValue = string | number | boolean | readonly string[];

/**
 * This function gives the input of the procedure of a route. A query string has only texts, and a procedure checks its
 * types. Thus a whole number in a number parameter becomes a number, and `true` or `false` in a flag becomes a boolean.
 */
export const procedureInput = (route: string, params: SinkParams): Record<string, ProcedureValue> => {
  const lists = own(LIST_PARAMS, route) ?? {};
  const input: Record<string, ProcedureValue> = {};
  for (const [key, value] of Object.entries(params)) {
    const field = own(lists, key);
    const text = String(value).trim();
    if (field !== undefined) {
      const items = text.split(",").map((item) => item.trim()).filter((item) => item !== "");
      if (items.length > 0) input[field] = items;
    } else if (FLAG_PARAMS.has(key) && (text === "true" || text === "false")) input[key] = text === "true";
    else input[key] = NUMBER_PARAMS.has(key) && /^-?\d+$/.test(text) ? Number(text) : value;
  }
  return input;
};

/** This function gives the body of the sink for the answer of a procedure: the list of `LIST_FIELDS`, else the answer. */
export const procedureBody = (route: string, answer: unknown): unknown => {
  const field = own(LIST_FIELDS, route);
  const list = field !== undefined && isRecord(answer) ? answer[field] : undefined;
  return Array.isArray(list) ? list : answer;
};

const REFUSED = "The sink refused the query: ";
const POSITION = / \[position (\d{1,15})\]$/;

/** This function gives the message of a query that the sink refused, for a host: its problems, then the position of the fault. */
export const refusalText = (problems: readonly string[], position?: number): string => {
  const mark = position !== undefined && Number.isSafeInteger(position) && position >= 0 ? ` [position ${String(position)}]` : "";
  return `${REFUSED}${problems.join("; ")}${mark}`;
};

/** The problem of a refused query, and the index of the character with the fault */
export interface QueryRefusal {
  readonly problem: string;
  readonly position: number | undefined;
}

/** This function reads a message of `refusalText`. Each other message gives undefined. */
export const readRefusal = (message: string): QueryRefusal | undefined => {
  if (!message.startsWith(REFUSED)) return undefined;
  const mark = POSITION.exec(message);
  return mark === null ? { problem: message, position: undefined } : { problem: message.slice(0, mark.index), position: Number(mark[1]) };
};

/** An error record as a JSON object, for example from `errorRecord` of `@mark1russell7/otel-ts/error` */
export type ErrorRecordFacts = Readonly<Record<string, unknown>>;

/** The mark between the message for a person and the error record of the host */
export const ERROR_RECORD_MARK = "\n[error-record] ";

/** This function puts an error record after a message, for a host. A message that has a record stays as it is. */
export const withErrorRecord = (message: string, record: ErrorRecordFacts): string =>
  message.includes(ERROR_RECORD_MARK) ? message : `${message}${ERROR_RECORD_MARK}${JSON.stringify(record)}`;

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

/** This function takes the error record out of a message of `withErrorRecord`. A text that is not a record gives no record. */
export const splitErrorRecord = (message: string): { readonly message: string; readonly record?: ErrorRecordFacts } => {
  const at = message.indexOf(ERROR_RECORD_MARK);
  if (at < 0) return { message };
  const record = parse(message.slice(at + ERROR_RECORD_MARK.length));
  return { message: message.slice(0, at), ...(isRecord(record) ? { record } : {}) };
};

/** The trace of one call */
export interface CallIds {
  readonly traceId: string;
  readonly spanId: string;
  readonly traceparent: string;
}

/** The facts of a failed call */
export interface ProcedureFacts {
  /** The code of the host, for example `SINK_TOO_OLD`, or `TIMEOUT_CODE` */
  readonly code?: string;
  /** The procedure of the call, for example `sink.flame` */
  readonly procedure?: string;
  /** The trace of the call. A call that sent no request has none. */
  readonly trace?: CallIds;
  /** The index of the character with the fault, in a refused query */
  readonly position?: number;
  /** The error record of the host. A record with no trace id has the trace id of the call. */
  readonly record?: ErrorRecordFacts;
}

/** The error of a failed call. `problemOf` and `positionOf` of the root entry read it. */
export class ProcedureProblem extends Error implements ProcedureFacts {
  override readonly name = "ProcedureProblem";
  readonly problems: readonly string[];
  declare readonly code?: string;
  declare readonly procedure?: string;
  declare readonly trace?: CallIds;
  declare readonly position?: number;
  declare readonly record?: ErrorRecordFacts;

  constructor(problem: string, facts: ProcedureFacts = {}) {
    super(problem);
    this.problems = [problem];
    Object.assign(this, facts);
  }
}

/** The code of a call with no whole answer in its time limit */
export const TIMEOUT_CODE = "TIMEOUT";

/** The settings of the calls to a host */
export interface ProcedureOptions {
  /** The address before the name of each procedure, with its last slash: `/api/` gives `/api/sink/traces` */
  readonly base: string;
  /** The headers of each call, for example `authorization`. Each call reads a function again. */
  readonly headers?: Readonly<Record<string, string>> | (() => Readonly<Record<string, string>>) | undefined;
  /** The fetch of the calls. Default: the global fetch at the time of the call. */
  readonly fetch?: ((input: string | URL | Request, init?: RequestInit) => Promise<Response>) | undefined;
  /** The time limit of a call with its whole answer, in milliseconds. Default: no limit. */
  readonly timeoutMs?: number | undefined;
  /** The name of the host in a problem, at the start of a sentence. Default: "The host". */
  readonly host?: string | undefined;
}

/** The message of the body of a refusal: the first text `message` in it, at most 4 levels deep. A code is for a program, so it is no message. */
const messageOf = (value: unknown, depth = 0): string | undefined => {
  if (typeof value === "string") return value;
  if (typeof value !== "object" || value === null || depth > 4) return undefined;
  const direct = textOf(value, "message");
  if (direct !== undefined) return direct;
  for (const [key, each] of Object.entries(value)) {
    const found = key === "code" ? undefined : messageOf(each, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
};

/** The words of a refusal with no message, for the statuses that a person can act on */
const statusProblem = (status: number, host: string, procedure: string): string =>
  status === 401 || status === 403
    ? `${host} did not accept the login of the page (HTTP ${String(status)}). Load the page again.`
    : status === 404
      ? `${host} does not give the procedure "${procedure}" to this reader.`
      : `${host} gave HTTP ${String(status)}.`;

/** This function gives the error of an answer with a status that is not 2xx. */
const refusalOf = (status: number, text: string, host: string, procedure: string, trace: CallIds): ProcedureProblem => {
  const body = parse(text);
  const facts = { procedure, trace };
  // The body of 401 and 404 tells nothing about the query, and the words of the status tell what to do. The body of 403 can
  // tell who has the right, for example "Only the owner writes a note".
  if (status === 401 || status === 404 || (status === 403 && messageOf(body) === undefined)) return new ProcedureProblem(statusProblem(status, host, procedure), { ...facts, code: textOf(body, "code") ?? String(status) });
  // A proxy can answer with a page. Its text is no message for a person.
  const plain = text.trim();
  const found = body === undefined ? (plain === "" || plain.startsWith("<") ? undefined : plain) : messageOf(body);
  const code = textOf(body, "code") ?? (status === 403 ? "403" : undefined);
  const { message, record } = splitErrorRecord(found ?? statusProblem(status, host, procedure));
  const refusal = readRefusal(message);
  return new ProcedureProblem(refusal?.problem ?? message, {
    ...facts,
    ...(code === undefined ? {} : { code }),
    ...(refusal?.position === undefined ? {} : { position: refusal.position }),
    ...(record === undefined ? {} : { record: typeof record["traceId"] === "string" ? record : { ...record, traceId: trace.traceId } }),
  });
};

/**
 * The call of one procedure of the host: its area, its name and its input give its JSON answer. `traceparent` is the
 * parent of the call when no span is active.
 */
export type ProcedureCall = (area: string, name: string, input: Readonly<Record<string, unknown>>, traceparent?: string) => Promise<unknown>;

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

/** This function gives the context of the parent of a call: the active one with a span in it, else the one of `traceparent`. */
const parentOf = (traceparent: string | undefined): Context => {
  const active = context.active();
  const match = TRACEPARENT.exec(traceparent ?? "");
  if (match === null || traces.getSpanContext(active) !== undefined) return active;
  const parent = { traceId: match[1] ?? "", spanId: match[2] ?? "", traceFlags: Number.parseInt(match[3] ?? "", 16), isRemote: true };
  return isSpanContextValid(parent) ? traces.setSpanContext(active, parent) : active;
};

/**
 * This function gives the tracer of a call. Its spans start in `parent`, also on a page with no context manager.
 * `onStart` gets the context of each span, because such a page has no active context.
 */
const tracerIn = (parent: Context, onStart: (started: Context) => void): Tracer => {
  const tracer = traces.getTracer(SCOPE);
  return {
    startSpan: (name, options) => {
      const span = tracer.startSpan(name, options, parent);
      onStart(traces.setSpan(parent, span));
      return span;
    },
    startActiveSpan: tracer.startActiveSpan.bind(tracer),
  };
};

/**
 * This function gives the call of the procedures of a host: a POST of the input to `<base><area>/<name>`. The area is one
 * word, for example `sink`, or more words with dots, for example `shop.orders`. The time limit
 * goes from the start of the call to the end of the body, so a body that stops also ends the call.
 */
export const procedureCall =
  (options: ProcedureOptions): ProcedureCall =>
  async (area, name, input, traceparent) => {
    const host = options.host ?? "The host";
    const parent = parentOf(traceparent);
    let started = parent;
    const procedure = `${area}.${name}`;
    // The parts have only letters, and an area can have dots between them. So a call cannot reach another address.
    if (!/^[a-zA-Z]+(?:\.[a-zA-Z]+)*$/.test(area) || !/^[a-zA-Z]+$/.test(name)) throw new ProcedureProblem(`${JSON.stringify(procedure)} is not the name of a procedure.`);
    const signal = options.timeoutMs === undefined ? undefined : AbortSignal.timeout(options.timeoutMs);
    let ids: CallIds | undefined;
    const broken = (words: string, error: unknown): ProcedureProblem => {
      const facts = { procedure, ...(ids === undefined ? {} : { trace: ids }) };
      if (signal?.aborted === true) return new ProcedureProblem(`${host} gave no answer in ${String(options.timeoutMs)} ms.`, { ...facts, code: TIMEOUT_CODE });
      return new ProcedureProblem(`${words}: ${error instanceof Error ? error.message : String(error)}`, facts);
    };
    // `tracedFetch` sends the trace of its span. With no SDK and no parent, that span has no trace, and the call gets a new one.
    const send = (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(init?.headers);
      const sent = TRACEPARENT.exec(headers.get("traceparent") ?? "");
      if (sent === null) {
        const made = callTrace({ from: started });
        ids = { traceId: made.traceId, spanId: made.spanId, traceparent: made.traceparent };
        headers.set("traceparent", made.traceparent);
      } else ids = { traceId: sent[1] ?? "", spanId: sent[2] ?? "", traceparent: sent[0] };
      return (options.fetch ?? globalThis.fetch)(url, { ...init, headers });
    };
    const given = typeof options.headers === "function" ? options.headers() : options.headers;
    let response: Response;
    try {
      response = await tracedFetch(
        `${options.base}${area}/${name}`,
        { method: "POST", headers: { "content-type": "application/json", ...given }, body: JSON.stringify(input), ...(signal === undefined ? {} : { signal }) },
        { fetch: send, propagateTo: () => true, tracer: tracerIn(parent, (at) => (started = at)) },
      );
    } catch (error) {
      throw broken(`${host} does not answer`, error);
    }
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw broken(`The answer of ${host.replace(/^The /, "the ")} broke off`, error);
    }
    const trace = ids ?? callTrace();
    if (!response.ok) throw refusalOf(response.status, text, host, procedure, trace);
    const answer = parse(text);
    if (answer === undefined) throw new ProcedureProblem(`The answer of ${host.replace(/^The /, "the ")} is not JSON.`, { procedure, trace });
    return answer;
  };

/** The settings of the query function of the views */
export interface ProcedureQueryOptions extends ProcedureOptions {
  /** The area of the procedures of the sink. Default: `sink`. */
  readonly area?: string | undefined;
  /** More input for a procedure, for example a filter of the host. The function gets the name of the procedure. */
  readonly more?: ((name: string) => Readonly<Record<string, ProcedureValue>>) | undefined;
  /** This function gets each answer of a procedure before the views get its body, for example to count its rows. */
  readonly onAnswer?: ((name: string, answer: unknown) => void) | undefined;
}

/**
 * This function gives the query function of the views for the procedures of a host.
 *
 * @example
 * ```ts
 * mount(element, { query: procedureQuery({ base: "/api/", headers: { authorization: `Bearer ${token}` } }) });
 * ```
 */
export const procedureQuery = (options: ProcedureQueryOptions): SinkQuery => {
  const call = procedureCall(options);
  return async (route, params) => {
    const name = procedureName(route);
    if (name === undefined) throw new ProcedureProblem(`${JSON.stringify(route)} is not a route of the sink.`);
    const answer = await call(options.area ?? "sink", name, { ...procedureInput(route, params), ...options.more?.(name) });
    options.onAnswer?.(name, answer);
    return procedureBody(route, answer);
  };
};

/** The procedure of a change of a note, with its input */
export interface NoteCall {
  readonly name: "addNote" | "changeNote" | "deleteNote";
  readonly input: Readonly<Record<string, unknown>>;
}

/** The path of the notes in the annotations API of Grafana, with the id of a note: a whole number from 1 */
const NOTE_PATH = /^\/api\/annotations(?:\/([1-9]\d{0,15}))?$/;

/** This function gives the procedure of a change of a note. A request that is not a change of a note throws a `ProcedureProblem`. */
export const noteCall = ({ method, path, body }: NoteRequest): NoteCall => {
  const match = NOTE_PATH.exec(path);
  const id = match?.[1] === undefined ? undefined : Number(match[1]);
  const fields = body === undefined ? undefined : { timeMs: body.time, timeEndMs: body.timeEnd, text: body.text, tags: [...body.tags] };
  if (match !== null && method === "POST" && id === undefined && fields !== undefined) return { name: "addNote", input: fields };
  if (match !== null && method === "PUT" && id !== undefined && fields !== undefined) return { name: "changeNote", input: { id, ...fields } };
  if (match !== null && method === "DELETE" && id !== undefined) return { name: "deleteNote", input: { id } };
  throw new ProcedureProblem(`The request ${method} ${JSON.stringify(path)} is not a change of a note.`);
};

/** This function gives the option `writeNote` of `mount` for the procedures `addNote`, `changeNote` and `deleteNote` of a host. */
export const procedureNoteWrite = (options: ProcedureOptions & Pick<ProcedureQueryOptions, "area">): NoteWrite => {
  const call = procedureCall(options);
  return async (request, trace) => {
    const { name, input } = noteCall(request);
    return call(options.area ?? "sink", name, input, trace?.traceparent);
  };
};
