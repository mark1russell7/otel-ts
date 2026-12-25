import { createServer, type IncomingMessage } from "node:http";
import { gunzip } from "node:zlib";
import { promisify } from "node:util";
import { trace as tracing } from "@opentelemetry/api";
import type { Principal, ServiceBuilder } from "@mark1russell7/service";
import { handle, httpTransport, pathOf, type RequestHandler } from "@mark1russell7/service/http";
import { logRows, OtlpShapeError, pointRows, spanRows, type LogsExport, type MetricsExport, type TracesExport } from "./otlp.ts";
import { PROTOBUF_TYPE, protobufBody, takesProtobuf } from "./otlp-protobuf.ts";
import { createIntake, type Intake, type IntakeSignal } from "./intake.ts";
import { sinkMetrics } from "./metrics.ts";
import { cardinality } from "./cardinality.ts";
import { coverage, coverageWindowProblems, type CoverageWindow } from "./coverage.ts";
import type { CoverageGate } from "./coverage-check.ts";
import { exportLag } from "./export-lag.ts";
import {
  errors,
  errorWindowProblems,
  eventWindowProblems,
  events,
  logs,
  logWindowProblems,
  names,
  nameWindowProblems,
  points,
  pointWindowProblems,
  services,
  slowest,
  trace,
  TRACE_ID,
  traceSearch,
  traceWindowProblems,
  windowProblems,
  type ErrorWindow,
  type EventWindow,
  type LogWindow,
  type NameWindow,
  type PointWindow,
  type TraceWindow,
  type Window,
} from "./query.ts";
import { logPage, logPageWindowProblems, tracePage, tracePageWindowProblems, type LogPageWindow, type TracePageWindow } from "./pages.ts";
import { LINKS } from "./links.ts";
import { budget, type Slo } from "./slo.ts";
import type { AlertEngine } from "./alerting.ts";
import { logql, LogqlError, logqlWindowProblems, type LogqlWindow } from "./logql.ts";
import { promql, PromqlError, promqlExemplars, promqlWindowProblems, type PromqlWindow } from "./promql.ts";
import { traceql, TraceqlError, traceqlWindowProblems, type TraceqlWindow } from "./traceql.ts";
import { profileRows, type ProfilesExport } from "./profile-otlp.ts";
import { flame, flameSpans, flameSpansWindowProblems, flameWindowProblems, profiles, type FlameSpansWindow, type FlameWindow } from "./profiles.ts";
import { ANNOTATION_ROUTES, GRAFANA_ROUTES, QUERY_ROUTES, SILENCE_ROUTES, WRITE_ROUTES } from "./routes.ts";
import {
  addNote,
  annotations,
  annotationWindowProblems,
  changeNote,
  deleteNote,
  grafanaAnnotationOf,
  grafanaAnnotationWindow,
  NotesFullError,
  readNote,
  type AnnotationWindow,
  type NoteInput,
} from "./annotations.ts";
import { grafanaAnswer, grafanaRouteOf, type GrafanaReply } from "./grafana.ts";
import { addSilence, endSilence, readSilence, SilencesFullError } from "./silences.ts";
import { serviceGraph, serviceGraphWindowProblems } from "./service-graph.ts";
import { stitchedTrace, stitchWindowProblems, type StitchWindow } from "./junctions.ts";
import { traceShape } from "./shape.ts";
import { shapeRecord } from "./shape-check.ts";
import { retireShapeService, shapeRetirementProblems, shapeRetirements, type ShapeRetirementInput } from "./shape-retire.ts";
import { measured, served, type TrustBaggage } from "./served.ts";
import type { Rows, Store } from "./store.ts";

const unzip = promisify(gunzip);

/** These are the options of the API of the service. */
export interface ApiOptions {
  /** This number is the port of the API. */
  readonly port: number;
  /** This function gives the store. It throws before the store opens. */
  readonly store: () => Store;
  /** This function gives the time in milliseconds since the epoch. The default is `Date.now`. */
  readonly now?: (() => number) | undefined;
  /** These SLOs give the answer of `GET /api/slo`. The default is no SLO. */
  readonly slos?: readonly Slo[] | undefined;
  /** This engine gives the answer of `GET /api/alerts`: the rules, their instances and the silences. The default is no rule. */
  readonly alerts?: AlertEngine | undefined;
  /** This function gives the answer of `GET /api/coverage/floors`: the floors and their newest check. The default is no floor. */
  readonly coverage?: (() => CoverageGate) | undefined;
  /** This function gets the rows of each stored export and the time of its arrival. The check of the coverage reads the lags from it. */
  readonly onRows?: ((rows: Rows, nowMs: number) => void) | undefined;
  /** This record is the answer of `GET /api/health`. The default has no version, the process ID and the time of the attach. */
  readonly identity?: SinkIdentity | undefined;
  /** This hook gives the principal of a write of a note. With no hook, the sink refuses each write of a note with 403. */
  readonly noteWriter?: NoteWriter | undefined;
  /** This hook gives the principal of a write of a silence. With no hook, the sink refuses each write of a silence with 403. */
  readonly silenceWriter?: SilenceWriter | undefined;
  /** This function tells if the baggage of a request is trusted. The default trusts no request. */
  readonly trustBaggage?: TrustBaggage | undefined;
}

/** The change of a note that a write request asks for */
export type NoteAction = "add" | "change" | "delete";

/**
 * The request hook of the writes of notes. It authenticates the request and checks the right of its principal to do
 * the action. It gives the principal, or null to refuse the write with 403. The login of a new note is the id of the
 * principal, not a field of the body. The sink gives the hook no body, so the hook reads only the headers.
 */
export type NoteWriter = (req: IncomingMessage, action: NoteAction) => Principal | null | Promise<Principal | null>;

/** The change of a silence that a write request asks for */
export type SilenceAction = "add" | "end";

/**
 * The request hook of the writes of silences. It works as `NoteWriter` does: it reads only the headers, and it gives the
 * principal, or null to refuse the write with 403. The author of a silence is the id of the principal.
 */
export type SilenceWriter = (req: IncomingMessage, action: SilenceAction) => Principal | null | Promise<Principal | null>;

/**
 * The identity of the process of the sink: the answer of `GET /api/health`. The command `otel-sink service restart`
 * reads it before the stop and after the start, so it can tell that a new process with the installed version answers.
 */
export interface SinkIdentity {
  /** This text is the version of the package, or null when the entry does not know it. */
  readonly version: string | null;
  /** This number is the ID of the process of the sink. */
  readonly pid: number;
  /** This text is the start time of the process, as an ISO 8601 time. */
  readonly startedAt: string;
}

/** The most bytes of the body of one export, after gzip: 8 MiB */
export const MAX_BODY_BYTES: number = 8 * 1024 * 1024;

/** A receiver of one path has the signal of its counts and the rows of a body. */
interface Receiver {
  readonly signal: IntakeSignal;
  readonly rows: (body: unknown) => Rows;
}

/** The paths of the OTLP/HTTP receiver, each with its signal and the rows of a body */
const RECEIVERS: Readonly<Record<string, Receiver>> = {
  "/v1/traces": { signal: "spans", rows: (body) => ({ spans: spanRows(body as TracesExport) }) },
  "/v1/logs": { signal: "logs", rows: (body) => ({ logs: logRows(body as LogsExport) }) },
  "/v1/metrics": { signal: "points", rows: (body) => ({ points: pointRows(body as MetricsExport) }) },
  // The profiles signal of OTLP is in development: its path has the version of the format.
  "/v1development/profiles": { signal: "profiles", rows: (body) => ({ profiles: profileRows(body as ProfilesExport) }) },
};

/** The window of a query without `since`: the last hour */
export const DEFAULT_WINDOW_MS: number = 60 * 60 * 1000;
/** The most rows of a query without `limit` */
export const DEFAULT_LIMIT = 50;

export { ANNOTATION_ROUTES, GRAFANA_ROUTES, QUERY_ROUTES, SILENCE_ROUTES, WRITE_ROUTES };

const s = (value: number) => ({ value, unit: "s" });

/** A JSON reply is the status and the JSON body of one response. */
interface JsonReply {
  readonly status: number;
  readonly body: unknown;
  /** The reply is the empty response message of OTLP protobuf, and `body` is not in it. */
  readonly protobuf?: true;
}

/** These options of `handle` write a JSON reply with its status. A 4xx is a reply, not a failure of the work. */
const asJson = {
  done: (reply: JsonReply) =>
    reply.protobuf
      ? { status: reply.status, headers: { "content-type": PROTOBUF_TYPE }, body: "" }
      : { status: reply.status, headers: { "content-type": "application/json" }, body: JSON.stringify(reply.body) },
};

class TooLargeError extends Error {}

/** The most bytes that the receiver reads and drops after a refusal. Past it, the receiver closes the connection. */
export const MAX_DISCARD_BYTES: number = 8 * MAX_BODY_BYTES;

/**
 * This function reads the rest of a body and drops it, up to `MAX_DISCARD_BYTES`. Thus the client reads the refusal
 * before the connection closes, and it does not get a reset. Past that size, it destroys the connection.
 */
const discard = (req: IncomingMessage, already = 0): Promise<void> =>
  new Promise((resolve) => {
    // A closed request gives no more events
    if (req.readableEnded || req.destroyed) return resolve();
    let size = already;
    req.removeAllListeners("data");
    req.on("data", (part: Buffer) => {
      size += part.length;
      if (size > MAX_DISCARD_BYTES) {
        req.destroy();
        resolve();
      }
    });
    req.once("end", () => resolve());
    req.once("close", () => resolve());
    req.once("error", () => resolve());
  });

/**
 * This function reads a body up to `limit` bytes. Past that size, it drops the rest and rejects with a `TooLargeError`.
 * It also rejects for a request that closed before the read, for example in the wait for a request hook. Such a request
 * gives no more events, so a wait for them has no end.
 */
const readBody = (req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    if (req.destroyed) return reject(new Error("the client closed the request before its body arrived"));
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > MAX_DISCARD_BYTES) {
      req.destroy();
      return reject(new TooLargeError());
    }
    if (declared > limit) return void discard(req).then(() => reject(new TooLargeError()));
    const parts: Buffer[] = [];
    let size = 0;
    const onData = (part: Buffer): void => {
      size += part.length;
      if (size <= limit) return void parts.push(part);
      req.off("end", onEnd);
      void discard(req, size).then(() => reject(new TooLargeError()));
    };
    const onEnd = (): void => resolve(Buffer.concat(parts));
    req.on("data", onData);
    req.once("end", onEnd);
    req.once("error", reject);
  });

/** The routes of the OTLP/HTTP receiver. A retry of an export can add the same rows again, so no route is idempotent. */
export const RECEIVER_ROUTES = ["POST /v1/traces", "POST /v1/logs", "POST /v1/metrics", "POST /v1development/profiles"] as const;

const refusal = (status: number, error: string): JsonReply => ({ status, body: { error } });

/** This function gives the name of the receiver route of a request, or null for a request of another handler. */
const receiverRouteOf = (req: IncomingMessage): string | null => {
  const name = `${req.method ?? "GET"} ${pathOf(req.url)}`;
  return (RECEIVER_ROUTES as readonly string[]).includes(name) ? name : null;
};

/**
 * This function reads one export and stores its rows. A refusal is a reply with its status, not a failure of the
 * work. A 4xx is an error of the client, thus the request tracking records it as done. `stored` gets the bytes of the
 * body after the store has the rows.
 */
const receive = async (
  req: IncomingMessage,
  store: () => Store,
  path: string,
  toRows: Receiver["rows"],
  stored: (bytes: number) => void,
  onStored?: (rows: Rows) => void,
): Promise<JsonReply> => {
  const type = String(req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
  const protobuf = type === PROTOBUF_TYPE && takesProtobuf(path);
  if (type !== "application/json" && !protobuf) {
    await discard(req);
    return refusal(
      415,
      takesProtobuf(path)
        ? "the sink takes only OTLP JSON or OTLP protobuf. Set OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf or http/json in the sender."
        : "the sink takes only OTLP JSON on this path",
    );
  }
  const encoding = String(req.headers["content-encoding"] ?? "identity").toLowerCase();
  if (encoding !== "identity" && encoding !== "gzip") {
    await discard(req);
    return refusal(415, `the sink takes no content encoding ${encoding}: only gzip or none`);
  }
  let rows: Rows;
  let bytes: number;
  try {
    const raw = await readBody(req);
    bytes = raw.length;
    const data = encoding === "gzip" ? await unzip(raw, { maxOutputLength: MAX_BODY_BYTES }) : raw;
    rows = toRows(protobuf ? protobufBody(path, data) : (JSON.parse(data.toString("utf8")) as unknown));
  } catch (error) {
    if (error instanceof TooLargeError || (error as { code?: unknown }).code === "ERR_BUFFER_TOO_LARGE")
      return refusal(413, `the body is larger than ${MAX_BODY_BYTES} bytes`);
    if (error instanceof SyntaxError || error instanceof OtlpShapeError || (error as { code?: unknown }).code === "Z_DATA_ERROR")
      return refusal(400, error instanceof Error ? error.message : String(error));
    throw error;
  }
  // The insert is synchronous. Thus the export waits for the write lock here, and the event loop goes on.
  await store().writable();
  store().insert(rows);
  stored(bytes);
  onStored?.(rows);
  // The success of OTLP/HTTP: an empty response message in the format of the request, thus no partial success
  return { status: 200, body: {}, ...(protobuf ? { protobuf } : {}) };
};

/** This function receives one export, and it counts the export by its signal and its outcome. */
const counted = async (req: IncomingMessage, store: () => Store, intake: Intake, onStored?: (rows: Rows) => void): Promise<JsonReply> => {
  const path = pathOf(req.url);
  const to = RECEIVERS[path];
  if (to === undefined) throw new Error(`no receiver for ${path}`);
  try {
    const reply = await receive(req, store, path, to.rows, (bytes) => intake.stored(to.signal, bytes), onStored);
    if (reply.status >= 400) intake.lost(to.signal, "refused");
    return reply;
  } catch (error) {
    intake.lost(to.signal, "failed");
    throw error;
  }
};

/**
 * This function gives the handler of the OTLP/HTTP receiver: `POST /v1/traces`, `/v1/logs` and `/v1/metrics` with a
 * body of OTLP JSON or OTLP protobuf, with gzip or without it. `POST /v1development/profiles` takes only OTLP JSON.
 * The handler answers 415 to another type, 413 to a large body and 400 to a body that it cannot decode. Each export
 * goes through the service, as each query does. Thus the drain waits for it. The function `onStored` gets the rows of
 * each export that the store keeps. `intake` counts each export one time, by its signal and its outcome.
 */
export const receiver = (store: () => Store, onStored?: (rows: Rows) => void, intake: Intake = createIntake()): RequestHandler =>
  handle<JsonReply>("receiver", receiverRouteOf, (req) => measured(receiverRouteOf(req) ?? "receiver", req, () => counted(req, store, intake, onStored)), asJson);

/**
 * This function reads the input of one retire and stores its record with the time of the sink. It takes only the content
 * type `application/json`. A browser asks the sink before it sends that type from another origin, and the sink does not
 * permit it. Thus a web page of another origin cannot retire a service.
 */
const retire = async (req: IncomingMessage, store: () => Store, now: () => number): Promise<JsonReply> => {
  const type = String(req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") {
    await discard(req);
    return refusal(415, "a retire takes only JSON with the content type application/json");
  }
  let input: unknown;
  try {
    input = JSON.parse((await readBody(req)).toString("utf8")) as unknown;
  } catch (error) {
    if (error instanceof TooLargeError) return refusal(413, `the body is larger than ${MAX_BODY_BYTES} bytes`);
    if (error instanceof SyntaxError) return refusal(400, error.message);
    throw error;
  }
  const problems = shapeRetirementProblems(input);
  if (problems.length > 0) return { status: 400, body: { problems } };
  return { status: 200, body: retireShapeService(store().db, input as ShapeRetirementInput, now()) };
};

/** This function gives the handler of the write of one retire. It goes through the service, as each query does. */
const retirement = (store: () => Store, now: () => number, trust?: TrustBaggage): RequestHandler =>
  handle<JsonReply>("api", WRITE_ROUTES[0], (req) => served(WRITE_ROUTES[0], req, () => retire(req, store, now), trust), asJson);

/** This function gives the window of a query from the query string of its target. */
export const windowOf = (url: string | undefined, nowMs: number): Window => {
  const query = new URL(url ?? "/", "http://sink").searchParams;
  const since = query.get("since");
  const limit = query.get("limit");
  const service = query.get("service");
  const until = query.get("until");
  return {
    sinceMs: since === null ? nowMs - DEFAULT_WINDOW_MS : Number(since),
    limit: limit === null ? DEFAULT_LIMIT : Number(limit),
    ...(service === null || service === "" ? {} : { service }),
    ...(until === null ? {} : { untilMs: Number(until) }),
  };
};

/** This function gives the window of a query of events: the window, `name` and `distinct` of the query string. */
export const eventWindowOf = (url: string | undefined, nowMs: number): EventWindow => {
  const query = new URL(url ?? "/", "http://sink").searchParams;
  const distinct = query.get("distinct");
  const order = query.get("order");
  return { ...windowOf(url, nowMs), name: query.get("name") ?? "", ...(distinct === null ? {} : { distinct }), ...(order === null ? {} : { order }) };
};

/** This function gives the texts of a list parameter: each value of the key, with a comma between two texts. */
const listOf = (query: URLSearchParams, key: string): string[] => query.getAll(key).flatMap((list) => list.split(",")).filter((text) => text !== "");

/**
 * This function gives the window of a read of the events of the charts: the window, `name` (patterns of event names),
 * `notes` (`false` for no notes), `tags` and `matchAny` of the query string. `name` and `tags` are lists with a comma
 * between two texts. A query string can also give them more than one time.
 */
export const annotationWindowOf = (url: string | undefined, nowMs: number): AnnotationWindow => {
  const query = new URL(url ?? "/", "http://sink").searchParams;
  const names = listOf(query, "name");
  const tags = listOf(query, "tags");
  return {
    ...windowOf(url, nowMs),
    ...(names.length === 0 ? {} : { names }),
    ...(query.get("notes") === "false" ? { notes: false } : {}),
    ...(tags.length === 0 ? {} : { tags }),
    ...(query.get("matchAny") === "true" ? { matchAny: true } : {}),
  };
};

/** This function gives the window of a query of metric points: the window and `name` of the query string. */
export const pointWindowOf = (url: string | undefined, nowMs: number): PointWindow => ({
  ...windowOf(url, nowMs),
  name: new URL(url ?? "/", "http://sink").searchParams.get("name") ?? "",
});

/** This function gives the window of a query of logs: the window, `severity` and `text` of the query string. */
export const logWindowOf = (url: string | undefined, nowMs: number): LogWindow => {
  const query = new URL(url ?? "/", "http://sink").searchParams;
  const severity = query.get("severity");
  const text = query.get("text");
  return { ...windowOf(url, nowMs), ...(severity === null ? {} : { severity: Number(severity) }), ...(text === null ? {} : { text }) };
};

/** This function gives the cursor of a page: the parameter `cursor`. An empty text gives no cursor, so the first page. */
const cursorOf = (url: string | undefined): { readonly cursor?: string } => {
  const cursor = new URL(url ?? "/", "http://sink").searchParams.get("cursor");
  return cursor === null || cursor === "" ? {} : { cursor };
};

/** This function gives the window of a page of logs: the window of logs and the `cursor` of the query string. */
export const logPageWindowOf = (url: string | undefined, nowMs: number): LogPageWindow => ({ ...logWindowOf(url, nowMs), ...cursorOf(url) });

/** This function gives the person of a query string: the parameter `enduser`. An empty text gives no person. */
const enduserOf = (query: URLSearchParams): { readonly enduser?: string } => {
  const enduser = query.get("enduser");
  return enduser === null || enduser === "" ? {} : { enduser };
};

/** This function gives the window of a query of errors: the window and `enduser` (a person) of the query string. */
export const errorWindowOf = (url: string | undefined, nowMs: number): ErrorWindow => ({
  ...windowOf(url, nowMs),
  ...enduserOf(new URL(url ?? "/", "http://sink").searchParams),
});

/** This function gives the window of a trace search: the window, `name`, `minMs`, `status` and `enduser` of the query string. */
export const traceWindowOf = (url: string | undefined, nowMs: number): TraceWindow => {
  const query = new URL(url ?? "/", "http://sink").searchParams;
  const name = query.get("name");
  const minMs = query.get("minMs");
  const status = query.get("status");
  return {
    ...windowOf(url, nowMs),
    ...(name === null || name === "" ? {} : { name }),
    ...(minMs === null || minMs === "" ? {} : { minMs: Number(minMs) }),
    ...(status === null || status === "" ? {} : { status: Number(status) }),
    ...enduserOf(query),
  };
};

/** This function gives the window of a page of the trace search: the window of the search and the `cursor` of the query string. */
export const tracePageWindowOf = (url: string | undefined, nowMs: number): TracePageWindow => ({ ...traceWindowOf(url, nowMs), ...cursorOf(url) });

/** This function gives the window of a LogQL query: the window, `query`, `step` (in milliseconds), `pages` and `cursor` of the query string. */
export const logqlWindowOf = (url: string | undefined, nowMs: number): LogqlWindow => {
  const query = new URL(url ?? "/", "http://sink").searchParams;
  const step = query.get("step");
  return {
    ...windowOf(url, nowMs),
    ...cursorOf(url),
    query: query.get("query") ?? "",
    ...(step === null || step === "" ? {} : { stepMs: Number(step) }),
    ...(query.get("pages") === "true" ? { pages: true } : {}),
  };
};

/**
 * This function gives the window of a PromQL query: the window, `query`, `step` (in milliseconds) and `time` (an
 * instant query, in milliseconds since the epoch) of the query string.
 */
export const promqlWindowOf = (url: string | undefined, nowMs: number): PromqlWindow => {
  const query = new URL(url ?? "/", "http://sink").searchParams;
  const step = query.get("step");
  const time = query.get("time");
  return {
    ...windowOf(url, nowMs),
    query: query.get("query") ?? "",
    ...(step === null || step === "" ? {} : { stepMs: Number(step) }),
    ...(time === null || time === "" ? {} : { timeMs: Number(time) }),
  };
};

/** This function gives the list `hidden` of a query string: services with a comma between two services, one time or more. */
const hiddenOf = (query: URLSearchParams): string[] => query.getAll("hidden").flatMap((list) => list.split(","));

/**
 * This function gives the query of a stitched trace: `id` and `hidden` of the query string. `hidden` has the same form
 * as in `traceqlWindowOf`.
 */
export const stitchWindowOf = (url: string | undefined): StitchWindow => {
  const hidden = hiddenOf(new URL(url ?? "/", "http://sink").searchParams);
  return { traceId: traceIdOf(url), ...(hidden.length === 0 ? {} : { hidden }) };
};

/**
 * This function gives the window of a TraceQL query: the window, `query`, `spans` and `hidden` of the query string.
 * `hidden` is a list of services with a comma between two services. A query string can also give `hidden` more than one
 * time. The caller sets `hidden` from its access rule: a reader does not see the spans of these services.
 */
export const traceqlWindowOf = (url: string | undefined, nowMs: number): TraceqlWindow => {
  const query = new URL(url ?? "/", "http://sink").searchParams;
  const spans = query.get("spans");
  const hidden = hiddenOf(query);
  return {
    ...windowOf(url, nowMs),
    query: query.get("query") ?? "",
    ...(spans === null || spans === "" ? {} : { spans: Number(spans) }),
    ...(hidden.length === 0 ? {} : { hidden }),
  };
};

/** This function gives the window of a flame graph: the window, `type`, `unit`, `trace` and `span` of the query string. */
export const flameWindowOf = (url: string | undefined, nowMs: number): FlameWindow => {
  const query = new URL(url ?? "/", "http://sink").searchParams;
  const type = query.get("type");
  const unit = query.get("unit");
  const trace = query.get("trace");
  const span = query.get("span");
  return {
    ...windowOf(url, nowMs),
    ...(type === null ? {} : { type }),
    ...(unit === null ? {} : { unit }),
    ...(trace === null ? {} : { trace: trace.toLowerCase() }),
    ...(span === null ? {} : { span: span.toLowerCase() }),
  };
};

/** This function gives the window of the spans of a function: the window of a flame graph, `name` and `file` of the query string. */
export const flameSpansWindowOf = (url: string | undefined, nowMs: number): FlameSpansWindow => {
  const query = new URL(url ?? "/", "http://sink").searchParams;
  const file = query.get("file");
  return { ...flameWindowOf(url, nowMs), name: query.get("name") ?? "", ...(file === null ? {} : { file }) };
};

/** This function gives the window of a query of names: the window, `of` and `label` of the query string. */
export const nameWindowOf = (url: string | undefined, nowMs: number): NameWindow => {
  const query = new URL(url ?? "/", "http://sink").searchParams;
  const label = query.get("label");
  return { ...windowOf(url, nowMs), signal: query.get("of") ?? "", ...(label === null ? {} : { label }) };
};

/**
 * This function gives the window of a coverage query: the window and `keys` of the query string. `keys` is a list of
 * keys with a comma between two keys. A query string can also give `keys` more than one time.
 */
export const coverageWindowOf = (url: string | undefined, nowMs: number): CoverageWindow => {
  const keys = new URL(url ?? "/", "http://sink").searchParams.getAll("keys");
  return { ...windowOf(url, nowMs), ...(keys.length === 0 ? {} : { keys: keys.flatMap((list) => list.split(",")) }) };
};

/** This function gives the problems of the parameters of a query route. */
const problemsOf = (route: (typeof QUERY_ROUTES)[number], url: string | undefined, window: Window, nowMs: number): string[] => {
  if (route === "GET /api/trace") return TRACE_ID.test(traceIdOf(url)) ? [] : ["id must be a trace id of 32 hex digits"];
  if (route === "GET /api/trace/stitched") return stitchWindowProblems(stitchWindowOf(url));
  if (route === "GET /api/errors") return errorWindowProblems(errorWindowOf(url, nowMs));
  if (route === "GET /api/events") return eventWindowProblems(eventWindowOf(url, nowMs));
  if (route === "GET /api/points") return pointWindowProblems(pointWindowOf(url, nowMs));
  if (route === "GET /api/logs") return logWindowProblems(logWindowOf(url, nowMs));
  if (route === "GET /api/traces") return traceWindowProblems(traceWindowOf(url, nowMs));
  if (route === "GET /api/logs/page") return logPageWindowProblems(logPageWindowOf(url, nowMs));
  if (route === "GET /api/traces/page") return tracePageWindowProblems(tracePageWindowOf(url, nowMs));
  if (route === "GET /api/names") return nameWindowProblems(nameWindowOf(url, nowMs));
  if (route === "GET /api/coverage") return coverageWindowProblems(coverageWindowOf(url, nowMs));
  if (route === "GET /api/logql") return logqlWindowProblems(logqlWindowOf(url, nowMs), nowMs);
  if (route === "GET /api/promql" || route === "GET /api/exemplars") return promqlWindowProblems(promqlWindowOf(url, nowMs), nowMs);
  if (route === "GET /api/traceql") return traceqlWindowProblems(traceqlWindowOf(url, nowMs));
  if (route === "GET /api/flame") return flameWindowProblems(flameWindowOf(url, nowMs));
  if (route === "GET /api/flame/spans") return flameSpansWindowProblems(flameSpansWindowOf(url, nowMs));
  if (route === "GET /api/service-graph") return serviceGraphWindowProblems(window, nowMs);
  if (route === "GET /api/chart-events") return annotationWindowProblems(annotationWindowOf(url, nowMs));
  return windowProblems(window);
};

const traceIdOf = (url: string | undefined): string => new URL(url ?? "/", "http://sink").searchParams.get("id")?.toLowerCase() ?? "";

/**
 * This function gives the handler of one query route. It answers 400 with the problems of bad parameters, and else
 * 200 with the answer as JSON. The answer can be a promise. Each query goes through the service. Thus the drain waits for it, and the shutdown can
 * cut it. A LogQL, PromQL or TraceQL query that the sink cannot run also gets 400, with the position of the problem in the query.
 */
const query = (
  route: (typeof QUERY_ROUTES)[number],
  answer: (window: Window, req: IncomingMessage, nowMs: number) => unknown,
  now: () => number,
  trust?: TrustBaggage,
): RequestHandler => {
  const reply = async (req: IncomingMessage): Promise<JsonReply> => {
    const nowMs = now();
    const window = windowOf(req.url, nowMs);
    const problems = problemsOf(route, req.url, window, nowMs);
    if (problems.length > 0) return { status: 400, body: { problems } };
    try {
      return { status: 200, body: await answer(window, req, nowMs) };
    } catch (error) {
      if (error instanceof LogqlError || error instanceof PromqlError || error instanceof TraceqlError) return { status: 400, body: { problems: [error.message], position: error.position } };
      throw error;
    }
  };
  return handle<JsonReply>("api", route, (req) => served(route, req, () => reply(req), trust), asJson);
};

/** The most bytes of the form body of a `POST` of the Prometheus API: 64 KiB */
const MAX_FORM_BYTES = 64 * 1024;

/** This function reads the form body of a `POST` up to `MAX_FORM_BYTES`. A body of another type gives no parameters. */
const formOf = async (req: IncomingMessage): Promise<URLSearchParams> => {
  if (req.method !== "POST") return new URLSearchParams();
  const type = String(req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
  if (type !== "application/x-www-form-urlencoded") {
    await discard(req);
    return new URLSearchParams();
  }
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MAX_FORM_BYTES) throw new TooLargeError();
    parts.push(part);
  }
  return new URLSearchParams(Buffer.concat(parts).toString("utf8"));
};

/** This function gives the name of the Grafana route of a request, or null for a request of another handler. */
const grafanaRouteName = (req: IncomingMessage): string | null => grafanaRouteOf(req.method ?? "GET", pathOf(req.url))?.route ?? null;

/**
 * This function gives the handler of the query APIs of Loki, Prometheus and Tempo (`./grafana.ts`). A `POST` of the
 * Prometheus API can give its parameters in a form body, as Grafana sends them. Each query goes through the service.
 */
export const grafana = (store: () => Store, now: () => number, trust?: TrustBaggage): RequestHandler => {
  const answer = async (req: IncomingMessage): Promise<GrafanaReply> => {
    const match = grafanaRouteOf(req.method ?? "GET", pathOf(req.url));
    if (match === null) throw new Error(`no Grafana route for ${req.method ?? "GET"} ${pathOf(req.url)}`);
    const params = new URL(req.url ?? "/", "http://sink").searchParams;
    try {
      for (const [key, value] of await formOf(req)) params.append(key, value);
    } catch (error) {
      if (error instanceof TooLargeError) return { status: 413, contentType: "text/plain; charset=utf-8", body: `the form is larger than ${MAX_FORM_BYTES} bytes` };
      throw error;
    }
    return grafanaAnswer(store().db, match.route, { params, path: match.param, accept: String(req.headers["accept"] ?? "") }, now());
  };
  return handle<GrafanaReply>("grafana", grafanaRouteName, (req) => served(grafanaRouteName(req) ?? "grafana", req, () => answer(req), trust), {
    done: (reply) => ({ status: reply.status, headers: { "content-type": reply.contentType }, body: reply.body }),
  });
};

/** The most bytes of the JSON body of a note or of a silence: 64 KiB */
const MAX_WRITE_BODY_BYTES = 64 * 1024;

/** The route of the annotations API of a method and a path, and the id of its path, or null for a request of another handler */
export const annotationRouteOf = (method: string, path: string): { readonly route: (typeof ANNOTATION_ROUTES)[number]; readonly id: string } | null => {
  if (path === "/api/annotations") return method === "GET" ? { route: "GET /api/annotations", id: "" } : method === "POST" ? { route: "POST /api/annotations", id: "" } : null;
  const match = /^\/api\/annotations\/([^/]+)$/.exec(path);
  if (match === null) return null;
  const route = `${method} /api/annotations/{id}`;
  return (ANNOTATION_ROUTES as readonly string[]).includes(route) ? { route: route as (typeof ANNOTATION_ROUTES)[number], id: match[1] ?? "" } : null;
};

/**
 * This function reads the JSON body of a write of a person, up to `MAX_WRITE_BODY_BYTES`. A body of another type gets 415.
 * Thus a page of another origin cannot write a record without the preflight of CORS, and the sink answers no preflight.
 */
const writeBodyOf = async (req: IncomingMessage, record: string): Promise<{ readonly json: unknown } | JsonReply> => {
  const type = String(req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") {
    await discard(req);
    return refusal(415, `${record} must be a JSON body with the type application/json`);
  }
  try {
    return { json: JSON.parse((await readBody(req, MAX_WRITE_BODY_BYTES)).toString("utf8")) as unknown };
  } catch (error) {
    if (error instanceof TooLargeError) return refusal(413, `the body is larger than ${MAX_WRITE_BODY_BYTES} bytes`);
    return refusal(400, error instanceof Error ? error.message : String(error));
  }
};

/** The action of each write route of the annotations API */
const NOTE_ACTIONS: Readonly<Record<Exclude<(typeof ANNOTATION_ROUTES)[number], "GET /api/annotations">, NoteAction>> = {
  "POST /api/annotations": "add",
  "PUT /api/annotations/{id}": "change",
  "PATCH /api/annotations/{id}": "change",
  "DELETE /api/annotations/{id}": "delete",
};

/** This function answers one request of the annotations API of Grafana. */
const annotate = async (req: IncomingMessage, store: () => Store, nowMs: number, writer: NoteWriter | undefined): Promise<JsonReply> => {
  const match = annotationRouteOf(req.method ?? "GET", pathOf(req.url));
  if (match === null) throw new Error(`no annotation route for ${req.method ?? "GET"} ${pathOf(req.url)}`);
  const db = store().db;
  if (match.route === "GET /api/annotations") {
    const window = grafanaAnnotationWindow(new URL(req.url ?? "/", "http://sink").searchParams, nowMs);
    const problems = annotationWindowProblems(window);
    if (problems.length > 0) return { status: 400, body: { message: problems.join("; ") } };
    return { status: 200, body: annotations(db, window).annotations.map(grafanaAnnotationOf) };
  }
  const id = Number(match.id);
  if (match.route !== "POST /api/annotations" && !(Number.isSafeInteger(id) && id > 0)) {
    await discard(req);
    return { status: 404, body: { message: "Annotation not found: only a note has an id" } };
  }
  // The hook decides before the sink reads the body. The login of a note is the id of its principal.
  const action = NOTE_ACTIONS[match.route];
  const principal = writer === undefined ? null : await writer(req, action);
  tracing.getActiveSpan()?.setAttributes({ "otel_sink.annotation.action": action, ...(principal === null ? {} : { "enduser.id": principal.id }) });
  if (principal === null) {
    await discard(req);
    return { status: 403, body: { message: writer === undefined ? "This sink takes no write of a note: it has no request hook for notes. The command otel-sink reads its writers from the file of SINK_NOTES" : "The request has no right to this change of a note" } };
  }
  if (match.route === "DELETE /api/annotations/{id}") return deleteNote(db, id) ? { status: 200, body: { message: "Annotation deleted" } } : { status: 404, body: { message: "Annotation not found" } };
  const read = await writeBodyOf(req, "a note");
  if (!("json" in read)) return read;
  const note = readNote(read.json, match.route === "PATCH /api/annotations/{id}");
  if ("problems" in note) return { status: 400, body: { message: note.problems.join("; ") } };
  if (match.route === "POST /api/annotations") {
    try {
      return { status: 200, body: { message: "Annotation added", id: addNote(db, { ...(note.note as NoteInput), login: principal.id }, nowMs) } };
    } catch (error) {
      if (error instanceof NotesFullError) return { status: 409, body: { message: error.message } };
      throw error;
    }
  }
  const changed = changeNote(db, id, note.note, nowMs);
  if (!changed) return { status: 404, body: { message: "Annotation not found" } };
  return { status: 200, body: { message: match.route === "PATCH /api/annotations/{id}" ? "Annotation patched" : "Annotation updated" } };
};

/**
 * This function gives the handler of the annotations API of Grafana: the read of the events of the charts, and the
 * add, the change and the delete of a note. Each request goes through the service. A refusal is a reply with its status.
 * Each write goes through `writer` first. With no `writer`, the handler refuses each write with 403.
 */
export const annotationApi = (store: () => Store, now: () => number, writer?: NoteWriter, trust?: TrustBaggage): RequestHandler => {
  const routeOf = (req: IncomingMessage): string | null => annotationRouteOf(req.method ?? "GET", pathOf(req.url))?.route ?? null;
  return handle<JsonReply>("annotations", routeOf, (req) => served(routeOf(req) ?? "annotations", req, () => annotate(req, store, now(), writer), trust), asJson);
};

/** The route of a write of a silence for a method and a path, and the id of its path, or null for a request of another handler */
export const silenceRouteOf = (method: string, path: string): { readonly route: (typeof SILENCE_ROUTES)[number]; readonly id: string } | null => {
  if (path === "/api/alerts/silences") return method === "POST" ? { route: "POST /api/alerts/silences", id: "" } : null;
  const id = /^\/api\/alerts\/silences\/([^/]+)$/.exec(path)?.[1];
  return id === undefined || method !== "DELETE" ? null : { route: "DELETE /api/alerts/silences/{id}", id };
};

/** This function answers one write of a silence. */
const silence = async (req: IncomingMessage, store: () => Store, now: () => number, alerts: AlertEngine | undefined, writer: SilenceWriter | undefined): Promise<JsonReply> => {
  const match = silenceRouteOf(req.method ?? "GET", pathOf(req.url));
  if (match === null) throw new Error(`no route of a silence for ${req.method ?? "GET"} ${pathOf(req.url)}`);
  // The hook decides before the sink reads the body.
  const action: SilenceAction = match.route === "POST /api/alerts/silences" ? "add" : "end";
  const principal = writer === undefined ? null : await writer(req, action);
  tracing.getActiveSpan()?.setAttributes({ "otel_sink.silence.action": action, ...(principal === null ? {} : { "enduser.id": principal.id }) });
  if (principal === null) {
    await discard(req);
    return refusal(403, writer === undefined ? "this sink takes no write of a silence: it has no request hook for silences. The command otel-sink reads its writers from the file of SINK_SILENCES" : "the request has no right to this change of a silence");
  }
  if (action === "end")
    return endSilence(store().db, match.id, now()) ? { status: 200, body: { id: match.id } } : refusal(404, "the store has no silence with this id. A silence of the config ends by a change of the config");
  if (alerts === undefined) {
    await discard(req);
    return refusal(409, "this sink has no alert rule, so a silence has no effect");
  }
  const read = await writeBodyOf(req, "a silence");
  if (!("json" in read)) return read;
  const nowMs = now();
  const input = readSilence(read.json, nowMs);
  if ("problems" in input) return { status: 400, body: { problems: input.problems } };
  try {
    return { status: 200, body: addSilence(store().db, input.silence, principal.id, nowMs) };
  } catch (error) {
    if (error instanceof SilencesFullError) return refusal(409, error.message);
    throw error;
  }
};

/**
 * This function gives the handler of the writes of the silences: the add and the end. Each request goes through the
 * service. Each write goes through `writer` first. With no `writer`, the handler refuses each write with 403.
 */
export const silenceApi = (store: () => Store, now: () => number, alerts?: AlertEngine, writer?: SilenceWriter, trust?: TrustBaggage): RequestHandler => {
  const routeOf = (req: IncomingMessage): string | null => silenceRouteOf(req.method ?? "GET", pathOf(req.url))?.route ?? null;
  return handle<JsonReply>("silences", routeOf, (req) => served(routeOf(req) ?? "silences", req, () => silence(req, store, now, alerts, writer), trust), asJson);
};

/**
 * This function gives the API to the service of the entry: an HTTP server with the OTLP/HTTP receiver and the
 * queries. The API is a component. It does not start the server, and it does not use `run()`.
 */
export const attachApi = (svc: ServiceBuilder, options: ApiOptions): ServiceBuilder => {
  const now = options.now ?? Date.now;
  const store = options.store;
  // The transport has no defaults: the idle close, the sweep of idle connections and the Retry-After of each 503.
  const http = httpTransport(
    createServer(),
    { server_idle_close: s(65), server_idle_sweep_interval: s(1), server_retry_after: s(1) },
    // `served` makes the span of each query, and the receiver has none: a span for each export has no end. Thus the runner makes none.
    { listen: { port: options.port }, callContext: false },
  );
  // Each export and each query goes through the service, with its own status. No handler writes a raw response.
  const trust = options.trustBaggage;
  const lag = exportLag();
  const intake = createIntake();
  const arrived = (rows: Rows): void => {
    const nowMs = now();
    lag.note(rows, nowMs);
    options.onRows?.(rows, nowMs);
  };
  http.mount(receiver(store, arrived, intake));
  http.mount(query("GET /api/slowest", (window) => slowest(store().db, window), now, trust));
  http.mount(query("GET /api/errors", (window, req) => errors(store().db, { ...errorWindowOf(req.url, 0), ...window }), now, trust));
  http.mount(query("GET /api/services", (window) => services(store().db, window), now, trust));
  http.mount(query("GET /api/trace", (_window, req) => trace(store().db, traceIdOf(req.url)), now, trust));
  // A trace with each trace that continues its work: the stubs, the roots and the links between them
  http.mount(query("GET /api/trace/stitched", (_window, req) => stitchedTrace(store().db, stitchWindowOf(req.url)), now, trust));
  http.mount(query("GET /api/events", (window, req) => events(store().db, { ...eventWindowOf(req.url, 0), ...window }), now, trust));
  http.mount(query("GET /api/points", (window, req) => points(store().db, { ...pointWindowOf(req.url, 0), ...window }), now, trust));
  http.mount(
    query(
      "GET /api/stats",
      () => {
        const opened = store();
        return { sizes: opened.sizes(), fileBytes: opened.fileBytes(), rules: opened.rules };
      },
      now,
      trust,
    ),
  );
  // The metrics of the sink: a pull reader collects them at each request, with no timer and no export.
  const gate = options.coverage;
  const metrics = sinkMetrics(store, now, options.alerts === undefined ? undefined : () => options.alerts!.counts(), gate === undefined ? undefined : () => gate().last, lag.readings, () => intake.counts());
  http.mount(query("GET /api/metrics", () => metrics.readings(now()), now, trust));
  // The error budget of each SLO at the time of the request
  const slos = options.slos ?? [];
  http.mount(query("GET /api/slo", () => slos.map((slo) => budget(store().db, slo, now())), now, trust));
  // The alert rules with the state of each instance, the silences, the contact points and the policy tree
  const alerts = options.alerts;
  http.mount(query("GET /api/alerts", (_window, _req, nowMs) => alerts?.view(nowMs) ?? { rules: [], silences: [], contactPoints: [], policy: null }, now, trust));
  // The add and the end of a silence at run time
  http.mount(silenceApi(store, now, alerts, options.silenceWriter, trust));
  http.mount(query("GET /api/logs", (window, req) => logs(store().db, { ...logWindowOf(req.url, 0), ...window }), now, trust));
  // The search of traces by their spans, and the names of each signal for the pickers of a page
  http.mount(query("GET /api/traces", (window, req) => traceSearch(store().db, { ...traceWindowOf(req.url, 0), ...window }), now, trust));
  // A page of the logs and of the trace search, with the count of all the matches and the cursor of the next page
  http.mount(query("GET /api/logs/page", (window, req) => logPage(store().db, { ...logPageWindowOf(req.url, 0), ...window }), now, trust));
  http.mount(query("GET /api/traces/page", (window, req) => tracePage(store().db, { ...tracePageWindowOf(req.url, 0), ...window }), now, trust));
  http.mount(query("GET /api/names", (window, req) => names(store().db, { ...nameWindowOf(req.url, 0), ...window }), now, trust));
  // The coverage of the context keys: the share of the records of each service and each signal that carry each key
  http.mount(query("GET /api/coverage", (window, req) => coverage(store().db, { ...coverageWindowOf(req.url, 0), ...window }), now, trust));
  // The floors of the coverage and their newest check. The route reads no record: the worker did the check.
  http.mount(query("GET /api/coverage/floors", (): CoverageGate => gate?.() ?? { floors: [], last: null }, now, trust));
  // The cardinality of the metrics: the count of the series of each metric of each service, the most series first
  http.mount(query("GET /api/cardinality", (window) => cardinality(store().db, window), now, trust));
  // The shape of the traces of each service: their depth, the orphans, the traces across services, the conventions and the secrets
  http.mount(query("GET /api/trace-shape", (window) => traceShape(store().db, window), now, trust));
  // The ratchet of each measure of the shape over the record of the daily checks, and its losses
  http.mount(query("GET /api/trace-shape/ratchet", () => shapeRecord(store().db), now, trust));
  // The service graph: the calls between the services, with the rate, the errors and the p95 of each edge
  http.mount(query("GET /api/service-graph", (window, _req, nowMs) => serviceGraph(store().db, window, nowMs), now, trust));
  // The retired services: each record, and the write of a new one. The ratchet skips the series of a retired service.
  http.mount(query("GET /api/trace-shape/retired", () => shapeRetirements(store().db), now, trust));
  http.mount(retirement(store, now, trust));
  // A LogQL query: log records, or series on a step. Each query compiles to one SQLite query.
  http.mount(query("GET /api/logql", (window, req, nowMs) => logql(store().db, { ...logqlWindowOf(req.url, 0), ...window }, nowMs), now, trust));
  // A PromQL query: series on a step, or one point of each series at a time. Each query compiles to one SQLite query.
  http.mount(query("GET /api/promql", (window, req, nowMs) => promql(store().db, { ...promqlWindowOf(req.url, 0), ...window }, nowMs), now, trust));
  // The exemplars of the series of a PromQL query: each one names the trace of a sample measurement, for a mark on a chart.
  http.mount(query("GET /api/exemplars", (window, req, nowMs) => promqlExemplars(store().db, { ...promqlWindowOf(req.url, 0), ...window }, nowMs), now, trust));
  http.mount(query("GET /api/traceql", (window, req) => traceql(store().db, { ...traceqlWindowOf(req.url, 0), ...window }), now, trust));
  // The profiles of a window, and the flame graph of their samples
  http.mount(query("GET /api/profiles", (window) => profiles(store().db, window), now, trust));
  http.mount(query("GET /api/flame", (window, req) => flame(store().db, { ...flameWindowOf(req.url, 0), ...window }), now, trust));
  // The spans of a function of the flame graph: by the span ids of the samples, else by time window
  http.mount(query("GET /api/flame/spans", (window, req) => flameSpans(store().db, { ...flameSpansWindowOf(req.url, 0), ...window }), now, trust));
  // The 12 links between the signals, with the state of each one
  http.mount(query("GET /api/links", () => LINKS, now, trust));
  // The identity of the process: its version, its ID and its start time
  const identity: SinkIdentity = options.identity ?? { version: null, pid: process.pid, startedAt: new Date(now()).toISOString() };
  http.mount(query("GET /api/health", () => identity, now, trust));
  // The events of the charts: the event records of the logs and the notes of persons, as marks and regions
  http.mount(query("GET /api/chart-events", (window, req) => annotations(store().db, { ...annotationWindowOf(req.url, 0), ...window }), now, trust));
  // The annotations API of Grafana: the same events, and the add, the change and the delete of a note
  http.mount(annotationApi(store, now, options.noteWriter, trust));
  // The query APIs of Loki, Prometheus and Tempo: a Grafana server reads the sink as three data sources.
  http.mount(grafana(store, now, trust));
  const received = svc.controller("receiver").requires("store");
  for (const route of RECEIVER_ROUTES) received.route(route, { idempotent: false });
  const api = svc.controller("api").requires("store");
  for (const route of QUERY_ROUTES) api.route(route, { idempotent: true });
  const grafanaApis = svc.controller("grafana").requires("store");
  for (const route of GRAFANA_ROUTES) grafanaApis.route(route, { idempotent: true });
  // A new note is not idempotent: a retry adds a second note.
  const annotationApis = svc.controller("annotations").requires("store");
  for (const route of ANNOTATION_ROUTES) annotationApis.route(route, { idempotent: !route.startsWith("POST ") });
  // A second end changes nothing. A retry of an add adds a second silence.
  const silenceApis = svc.controller("silences").requires("store");
  for (const route of SILENCE_ROUTES) silenceApis.route(route, { idempotent: !route.startsWith("POST ") });
  for (const route of WRITE_ROUTES) api.route(route, { idempotent: false });
  return svc.server("http", http.knobs, http);
};
