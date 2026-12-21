/**
 * The entry `@mark1russell7/otel-ts/spans`: the span helpers of the shared libraries (docs/CONTEXT-DESIGN.md,
 * section 9).
 *
 * - `captureLink()` keeps the trace of the active span as a W3C `traceparent`, to store with a queued job.
 * - `runInLinkedSpan()` runs work in a new trace, with a link to each cause. The work is not a part of its cause:
 *   a job, a batch, a tick of a loop or a retry in a new trace.
 * - `runInJunction()` and `continueJunction()` split a call edge in two traces: a stub span in the trace of the
 *   caller, and a new root trace for the remote work, with links both ways.
 * - `plannedIdGenerator()` lets a junction root take the ids that its caller planned, in a tracer provider that a
 *   program makes itself.
 * - `tracedFetch()` runs a fetch in a CLIENT span with the HTTP names of the semantic conventions. It sends
 *   `traceparent` only to the hosts that it permits.
 * - `eventTrace()` gives the trace context of the producer of an event, for the Distributed Tracing extension of
 *   CloudEvents. `runInEventSpan()` runs the work of a consumer of the event in a new trace, with a link to the producer.
 *
 * This entry depends on `@opentelemetry/api` only. With no SDK, the spans do not record, and the functions only run
 * their work.
 *
 * @packageDocumentation
 */
import {
  context,
  createContextKey,
  createTraceState,
  isSpanContextValid,
  propagation,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type Context,
  type Link,
  type SpanContext,
  type Tracer,
} from "@opentelemetry/api";
import {
  ATTR_CLOUDEVENTS_EVENT_ID,
  ATTR_CLOUDEVENTS_EVENT_SOURCE,
  ATTR_CLOUDEVENTS_EVENT_SPEC_VERSION,
  ATTR_CLOUDEVENTS_EVENT_SUBJECT,
  ATTR_CLOUDEVENTS_EVENT_TYPE,
  ATTR_ERROR_TYPE,
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_REQUEST_METHOD_ORIGINAL,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
  ATTR_URL_FULL,
  ATTR_MESSAGING_OPERATION_TYPE,
  ERROR_TYPE_VALUE_OTHER,
  HTTP_REQUEST_METHOD_VALUE_OTHER,
  MESSAGING_OPERATION_TYPE_VALUE_PROCESS,
} from "./semconv.js";
import { runInSpan } from "./span-run.js";
import type { IncomingTrust } from "./incoming-context.js";

/** The name of the default tracer of this entry */
const TRACER_NAME = "@mark1russell7/otel-ts";

// Links

/**
 * A cause of a linked span: a W3C `traceparent`, a span context, or a link with attributes. An invalid value gives no
 * link.
 */
export type LinkSource = string | SpanContext | Link;

/** The form of version `00` of a W3C `traceparent`. A later version can add fields after the flags. */
const TRACEPARENT = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(-.*)?$/;

/**
 * The remote span context of a W3C `traceparent`, or undefined when the value is not valid. The version `ff` is not
 * valid, and the version `00` has no more fields. A trace id or a span id of only zeros is not valid.
 */
export function parseTraceparent(value: string): SpanContext | undefined {
  // Lower case only, as the W3C propagator of `@opentelemetry/core` reads it
  const match = TRACEPARENT.exec(value.trim());
  if (!match) return undefined;
  const [, version, traceId, spanId, flags, rest] = match;
  if (version === "ff" || (version === "00" && rest !== undefined)) return undefined;
  const spanContext: SpanContext = {
    traceId: traceId as string,
    spanId: spanId as string,
    traceFlags: Number.parseInt(flags as string, 16),
    isRemote: true,
  };
  return isSpanContextValid(spanContext) ? spanContext : undefined;
}

/** The W3C `traceparent` of version `00` of a span context */
function formatTraceparent(spanContext: SpanContext): string {
  const flags = (spanContext.traceFlags & 0xff).toString(16).padStart(2, "0");
  return `00-${spanContext.traceId}-${spanContext.spanId}-${flags}`;
}

/**
 * The trace of the active span as a W3C `traceparent`, or undefined when no valid span is active. A queue stores it
 * with each job, and the worker gives it to `runInLinkedSpan()`. It holds random ids only, so it can go into a file,
 * a database row or a message.
 */
export function captureLink(from: Context = context.active()): string | undefined {
  const spanContext = trace.getSpanContext(from);
  return spanContext && isSpanContextValid(spanContext) ? formatTraceparent(spanContext) : undefined;
}

/** The link of one cause, or undefined when the cause is not valid */
function linkOf(source: LinkSource | undefined | null): Link | undefined {
  if (source === undefined || source === null) return undefined;
  if (typeof source === "string") {
    const spanContext = parseTraceparent(source);
    return spanContext ? { context: spanContext } : undefined;
  }
  const link: Link = "context" in source ? source : { context: source };
  return isSpanContextValid(link.context) ? link : undefined;
}

/** The options of `runInLinkedSpan` */
export interface LinkedSpanOptions {
  /** The attributes of the span at its start, for example `messaging.operation.type` and `messaging.message.id`. */
  readonly attributes?: Attributes;
  /** The kind of the span. Default: INTERNAL. A worker of a queue uses CONSUMER. */
  readonly kind?: SpanKind;
  /**
   * True (the default): the span starts a new trace, and its causes are links only. False: the span is a child of the
   * active span, with a link to each cause. An example is the process span of a batch in the trace of its receive.
   */
  readonly root?: boolean;
  /** The tracer of the span, for example `trace.getTracer("my-library")`. Default: the global tracer `@mark1russell7/otel-ts`. */
  readonly tracer?: Tracer;
}

/**
 * This function runs `fn` in a span with a link to each cause in `causes`. Use it for work that is not a part of its
 * cause. Examples are a queued or detached job, a batch, a tick of a loop and a retry in a new trace. Work that its
 * caller waits for is a child span, not a link (docs/CONTEXT-DESIGN.md, section 9).
 *
 * By default the span starts a new trace. The context keys and the baggage of the active context stay. A cause that
 * is undefined or not valid gives no link, so a job with no stored trace still runs. The SDK keeps at most 128 links
 * on a span by default (`linkCountLimit`).
 *
 * The span ends when `fn` returns, or when the promise of `fn` settles. An error of `fn` sets the status of the span
 * to ERROR, and passes through.
 *
 * @example
 * ```ts
 * // When the job is queued
 * queue.push({ id, payload, traceparent: captureLink() });
 * // In the worker
 * await runInLinkedSpan("process jobs", [job.traceparent], () => work(job), {
 *   kind: SpanKind.CONSUMER,
 *   attributes: { [ATTR_MESSAGING_OPERATION_TYPE]: MESSAGING_OPERATION_TYPE_VALUE_PROCESS },
 * });
 * ```
 */
export function runInLinkedSpan<T>(
  name: string,
  causes: Iterable<LinkSource | undefined | null>,
  fn: () => T,
  options: LinkedSpanOptions = {},
): T {
  const links: Link[] = [];
  for (const cause of causes) {
    const link = linkOf(cause);
    if (link) links.push(link);
  }
  const parent = context.active();
  const tracer = options.tracer ?? trace.getTracer(TRACER_NAME);
  const span = tracer.startSpan(
    name,
    {
      kind: options.kind ?? SpanKind.INTERNAL,
      root: options.root ?? true,
      links,
      ...(options.attributes ? { attributes: options.attributes } : {}),
    },
    parent,
  );
  return runInSpan(span, parent, fn);
}

// Junctions

/** The span attribute that tells the side of a junction: `stub` in the trace of the caller, `root` in the new trace */
export const ATTR_JUNCTION_ROLE = "junction.role";

/** The link attribute that tells the direction of a junction link: `forward` from the stub, `back` from the root */
export const ATTR_JUNCTION_LINK = "junction.link";

/**
 * A junction as data, to send with the call or to store with the job: the stub span of the caller and the planned root
 * of the new trace. It holds random ids only.
 */
export interface Junction {
  /** The planned root span of the new trace, as a W3C `traceparent` with the flags `00`. The callee samples it. */
  readonly root: string;
  /** The stub span in the trace of the caller, as a W3C `traceparent`. It is not there when the stub has no valid span context. */
  readonly stub?: string;
}

/** The options of `runInJunction` */
export interface JunctionOptions {
  /** The attributes of the stub span at its start. */
  readonly attributes?: Attributes;
  /** The kind of the stub span. Default: INTERNAL. A call uses CLIENT, and the start of a durable job uses PRODUCER. */
  readonly kind?: SpanKind;
  /** The tracer of the stub span. Default: the global tracer `@mark1russell7/otel-ts`. */
  readonly tracer?: Tracer;
}

/** The options of `continueJunction` */
export interface ContinueJunctionOptions {
  /** The attributes of the root span at its start. */
  readonly attributes?: Attributes;
  /** The kind of the root span. Default: INTERNAL. A server uses SERVER, and a worker of a queue uses CONSUMER. */
  readonly kind?: SpanKind;
  /** The tracer of the root span. Default: the global tracer `@mark1russell7/otel-ts`. */
  readonly tracer?: Tracer;
  /**
   * The trust in the caller that sent the junction, as in `incomingContext()` of `/context`. "all": the root takes the
   * planned ids, and the sampler decides on the planned trace id. "trace" (the default): the root takes the planned
   * ids, and the sampler of `/node` decides on a new random id, because the caller chose the planned id. "none": the
   * root gets new ids and no back link.
   */
  readonly trust?: IncomingTrust;
}

/**
 * The context key of a planned trace id of a caller that is not trusted. The sampler of `/node` reads it. Its
 * description is the same in `node-sampler.ts`, so the two get the same key.
 */
const UNTRUSTED_PLAN = createContextKey("@mark1russell7/otel-ts/spans untrusted plan");

// Planned ids

/** The ids that the next span start takes, as an id generator reads them */
interface PlannedIds {
  traceId?: string | undefined;
  spanId?: string | undefined;
}

/** The id generator of a tracer provider, as `@opentelemetry/sdk-trace` declares it */
export interface SpanIdGenerator {
  generateTraceId(): string;
  generateSpanId(): string;
}

/**
 * The global slot of the planned ids. A symbol of the registry gives the same slot to each copy of otel-ts. A span
 * start is synchronous, so the slot is full only during one call of `startSpan`.
 */
const PLAN_SLOT = Symbol.for("@mark1russell7/otel-ts/spans planned ids");

/**
 * The global slot of the id generator of the registration (`init()`, `/node` and `/node/context`). Its description is
 * the same in `context-propagator.ts`, so the two get the same slot.
 */
const JUNCTION_IDS = Symbol.for("@mark1russell7/otel-ts/spans id generator");

/** The global object with the two slots */
const slots = globalThis as { [PLAN_SLOT]?: PlannedIds | undefined; [JUNCTION_IDS]?: SpanIdGenerator | undefined };

/** This function gives `bytes` random bytes as lower-case hex, never all zeros */
function randomHex(bytes: number): string {
  const values = new Uint8Array(bytes);
  do crypto.getRandomValues(values);
  while (values.every((value) => value === 0));
  return Array.from(values, (value) => value.toString(16).padStart(2, "0")).join("");
}

/** The default base of `plannedIdGenerator`: random ids from Web Crypto */
const RANDOM_IDS: SpanIdGenerator = { generateTraceId: () => randomHex(16), generateSpanId: () => randomHex(8) };

/** This function gives the planned id of `key` one time and empties it, else the id of `next` */
function takePlanned(key: keyof PlannedIds, next: () => string): string {
  const plan = slots[PLAN_SLOT];
  const planned = plan?.[key];
  if (plan === undefined || planned === undefined) return next();
  plan[key] = undefined;
  return planned;
}

/**
 * This function gives an id generator for a tracer provider. It gives the planned ids of a junction root to the span
 * start of `continueJunction()`, and the ids of `base` to each other span. Each planned id goes to one span start only.
 * The registrations of otel-ts (`init()`, `/node` and `/node/context`) do not need it: `continueJunction()` gives the
 * planned ids to their id generator for the one span start of the root. A program that makes its own tracer provider
 * gives it as the option `idGenerator`. With another id generator, a junction root gets new ids, and only its back
 * link joins the two traces.
 */
export function plannedIdGenerator(base: SpanIdGenerator = RANDOM_IDS): SpanIdGenerator {
  return {
    generateTraceId: () => takePlanned("traceId", () => base.generateTraceId()),
    generateSpanId: () => takePlanned("spanId", () => base.generateSpanId()),
  };
}

/** The two methods of an id generator */
const ID_METHODS = ["generateTraceId", "generateSpanId"] as const;

/**
 * This function runs `start` with `ids` in the slot of the planned ids. During `start`, the id generator of the
 * registration also gives the planned ids. After `start`, the slot and the methods of that generator are as before.
 */
function withPlannedIds<T>(ids: PlannedIds, start: () => T): T {
  const previous = slots[PLAN_SLOT];
  slots[PLAN_SLOT] = { ...ids };
  const generator = slots[JUNCTION_IDS];
  const own = generator && ID_METHODS.map((method) => Object.getOwnPropertyDescriptor(generator, method));
  if (generator) {
    for (const method of ID_METHODS) {
      const next = generator[method].bind(generator);
      const key = method === "generateTraceId" ? "traceId" : "spanId";
      Object.defineProperty(generator, method, { configurable: true, writable: true, value: () => takePlanned(key, next) });
    }
  }
  try {
    return start();
  } finally {
    if (generator && own) {
      ID_METHODS.forEach((method, index) => {
        const descriptor = own[index];
        if (descriptor) Object.defineProperty(generator, method, descriptor);
        else delete (generator as Partial<SpanIdGenerator>)[method];
      });
    }
    slots[PLAN_SLOT] = previous;
  }
}

/** The link of a junction, with its direction */
function junctionLink(spanContext: SpanContext, direction: "forward" | "back"): Link {
  return { context: spanContext, attributes: { [ATTR_JUNCTION_LINK]: direction } };
}

/**
 * This function runs `fn` in a stub span: a short span in the trace of the caller for remote work that continues in a
 * new trace. Use it for a call edge that is a junction (docs/CONTEXT-DESIGN.md, section 10). Examples are a run of
 * hours, a call that crosses a workspace boundary and one child of a large fan-out.
 *
 * The function plans the ids of the new root before the call. The stub is a child of the active span, with a forward
 * link to the planned root at its start. `fn` gets the junction as data, and sends it with the call or stores it with
 * the job. The callee gives it to `continueJunction()`, and the root then writes the back link at its start.
 *
 * The stub ends when `fn` returns, or when the promise of `fn` settles. An error of `fn` sets the status of the stub to
 * ERROR, and passes through.
 *
 * @example
 * ```ts
 * // The caller
 * await runInJunction("start build", (junction) => queue.push({ id, payload, junction }), { kind: SpanKind.PRODUCER });
 * // The worker
 * await continueJunction("build", job.junction, () => build(job), { kind: SpanKind.CONSUMER });
 * ```
 */
export function runInJunction<T>(name: string, fn: (junction: Junction) => T, options: JunctionOptions = {}): T {
  const planned: SpanContext = { traceId: randomHex(16), spanId: randomHex(8), traceFlags: 0, isRemote: true };
  const parent = context.active();
  const tracer = options.tracer ?? trace.getTracer(TRACER_NAME);
  const stub = tracer.startSpan(
    name,
    {
      kind: options.kind ?? SpanKind.INTERNAL,
      links: [junctionLink(planned, "forward")],
      attributes: { ...options.attributes, [ATTR_JUNCTION_ROLE]: "stub" },
    },
    parent,
  );
  const stubContext = stub.spanContext();
  const junction: Junction = {
    root: formatTraceparent(planned),
    ...(isSpanContextValid(stubContext) ? { stub: formatTraceparent(stubContext) } : {}),
  };
  return runInSpan(stub, parent, () => fn(junction));
}

/**
 * This function runs `fn` in the root span of the new trace of a junction. The root takes the ids that the caller
 * planned, when the tracer provider is of a registration of otel-ts or has `plannedIdGenerator()`. The root has a back
 * link to the stub at its start. The
 * root samples as a new trace, so each side of a junction keeps its own sampling.
 *
 * The context keys and the baggage of the active context stay. A junction that is undefined, or a planned root that is
 * not valid, gives a root with new ids. A stub that is not valid gives no back link. Thus a job with no stored junction
 * still runs.
 *
 * The span ends when `fn` returns, or when the promise of `fn` settles. An error of `fn` sets the status of the span to
 * ERROR, and passes through.
 */
export function continueJunction<T>(
  name: string,
  junction: Junction | undefined | null,
  fn: () => T,
  options: ContinueJunctionOptions = {},
): T {
  const trust = options.trust ?? "trace";
  if (trust !== "all" && trust !== "trace" && trust !== "none") {
    throw new TypeError(`The trust "${String(trust)}" is not "all", "trace" or "none"`);
  }
  const planned = trust === "none" || !junction ? undefined : parseTraceparent(junction.root);
  const stub = trust === "none" || !junction?.stub ? undefined : parseTraceparent(junction.stub);
  const parent = context.active();
  const tracer = options.tracer ?? trace.getTracer(TRACER_NAME);
  // The sampler of /node decides on a new random id for a trace id that a caller that is not trusted chose
  const startContext = planned && trust !== "all" ? parent.setValue(UNTRUSTED_PLAN, planned.traceId) : parent;
  const start = () =>
    tracer.startSpan(
      name,
      {
        kind: options.kind ?? SpanKind.INTERNAL,
        root: true,
        links: stub ? [junctionLink(stub, "back")] : [],
        attributes: { ...options.attributes, [ATTR_JUNCTION_ROLE]: "root" },
      },
      startContext,
    );
  const root = planned ? withPlannedIds({ traceId: planned.traceId, spanId: planned.spanId }, start) : start();
  return runInSpan(root, parent, fn);
}

// Fetch

/** The methods that the HTTP conventions know. Each other method is `_OTHER`, with the original method. */
const KNOWN_METHODS = new Set(["CONNECT", "DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT", "TRACE", "QUERY"]);

/** The default port of each URL scheme of a fetch */
const DEFAULT_PORTS: Readonly<Record<string, number>> = { "http:": 80, "https:": 443 };

/**
 * The query keys whose values `url.full` hides: the list of the HTTP conventions, and each key with a word of a
 * secret in its name.
 */
const SECRET_QUERY_KEY = /^(awsaccesskeyid|signature|sig|x-goog-signature)$|key|token|secret|password|passwd|auth|credential|session/i;

/** The value of a hidden part of `url.full`, as in the HTTP conventions */
const REDACTED = "REDACTED";

/** The loopback host names. A call to one of them gets `traceparent` by default. */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The context key of `suppressTracing` of `@opentelemetry/core`. `createContextKey` makes `Symbol.for` of its
 * description, so this is the same key. The fetch and undici instrumentations make no span in a context with it, so
 * one call has one CLIENT span. A test compares it with `isTracingSuppressed` of `@opentelemetry/core`.
 */
const SUPPRESS_TRACING = createContextKey("OpenTelemetry SDK Context Key SUPPRESS_TRACING");

/** The hosts that get `traceparent`: a list of origins, host names and patterns of the URL, or a function */
export type PropagateTo = readonly (string | RegExp)[] | ((url: URL) => boolean);

/** The options of `tracedFetch` */
export interface TracedFetchOptions {
  /** More attributes of the span, for example `http.request.resend_count` on a retry. */
  readonly attributes?: Attributes;
  /** The fetch function. Default: `globalThis.fetch` at the time of the call. */
  readonly fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  /**
   * The hosts that get `traceparent`, and `baggage` on an internal call. A string is an origin
   * (`https://api.example.com`) or a host name (`api.example.com`), and a pattern tests the full URL. Default: the
   * origin of the page and the loopback hosts. A call to each other host sends no trace header, but it has its span.
   */
  readonly propagateTo?: PropagateTo;
  /** The tracer of the span, for example `trace.getTracer("my-library")`. Default: the global tracer `@mark1russell7/otel-ts`. */
  readonly tracer?: Tracer;
}

/** The base URL of a relative URL: the URL of the page, if there is a page */
function baseUrl(): string | undefined {
  return (globalThis as { location?: { href?: string } }).location?.href;
}

/** The origin of the page, if there is a page */
function pageOrigin(): string | undefined {
  return (globalThis as { location?: { origin?: string } }).location?.origin;
}

/** True when the call to `url` gets the trace headers */
function permits(url: URL, propagateTo: PropagateTo | undefined): boolean {
  if (typeof propagateTo === "function") return propagateTo(url);
  if (propagateTo === undefined) return url.origin === pageOrigin() || LOOPBACK.has(url.hostname);
  return propagateTo.some((rule) =>
    typeof rule === "string" ? rule === url.origin || rule === url.hostname : rule.test(url.href),
  );
}

/**
 * The value of `url.full`: the URL with no user name and password, and with the value of each secret query key
 * hidden.
 */
export function redactedUrl(url: URL): string {
  const copy = new URL(url.href);
  if (copy.username) copy.username = REDACTED;
  if (copy.password) copy.password = REDACTED;
  const keys = [...new Set(copy.searchParams.keys())].filter((key) => SECRET_QUERY_KEY.test(key));
  if (keys.length > 0) {
    const query = copy.search
      .slice(1)
      .split("&")
      .map((pair) => {
        const at = pair.indexOf("=");
        const key = decodeQueryPart(at < 0 ? pair : pair.slice(0, at));
        return at >= 0 && keys.includes(key) ? `${pair.slice(0, at)}=${REDACTED}` : pair;
      })
      .join("&");
    copy.search = query;
  }
  return copy.href;
}

/** A key of a query, decoded as `URLSearchParams` decodes it. A malformed escape stays as it is. */
function decodeQueryPart(part: string): string {
  const spaced = part.replace(/\+/g, " ");
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
}

/** The method of a request in upper case: from `init`, else from the `Request`, else GET */
function methodOf(input: string | URL | Request, init: RequestInit | undefined): string {
  return (init?.method ?? (typeof input === "object" && "method" in input ? input.method : undefined) ?? "GET").toUpperCase();
}

/** The URL of a request, or undefined when it does not parse */
function urlOf(input: string | URL | Request): URL | undefined {
  const text = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  try {
    return new URL(text, baseUrl());
  } catch {
    return undefined;
  }
}

/** The span attributes of a request at its start */
function requestAttributes(method: string, url: URL | undefined): Attributes {
  const attributes: Attributes = {};
  if (KNOWN_METHODS.has(method)) {
    attributes[ATTR_HTTP_REQUEST_METHOD] = method;
  } else {
    attributes[ATTR_HTTP_REQUEST_METHOD] = HTTP_REQUEST_METHOD_VALUE_OTHER;
    attributes[ATTR_HTTP_REQUEST_METHOD_ORIGINAL] = method;
  }
  if (url) {
    attributes[ATTR_SERVER_ADDRESS] = url.hostname.replace(/^\[(.*)\]$/, "$1");
    const port = url.port ? Number(url.port) : DEFAULT_PORTS[url.protocol];
    if (port !== undefined) attributes[ATTR_SERVER_PORT] = port;
    attributes[ATTR_URL_FULL] = redactedUrl(url);
  }
  return attributes;
}

/**
 * This function runs a fetch in a CLIENT span with the HTTP names of the semantic conventions: `http.request.method`,
 * `server.address`, `server.port`, `url.full` (with no secrets) and `http.response.status_code`. The span name is the
 * method, or `HTTP` for a method that the conventions do not know. The span ends when the response headers arrive. A status of 400 or more, or an error of the fetch, sets the
 * status of the span to ERROR and `error.type`. An error passes through.
 *
 * The request gets `traceparent` only when `propagateTo` permits its host, and `baggage` only on an internal call
 * (`withInternalCall` of `/context`) through the propagator of otel-ts. The fetch runs with the tracing of the
 * instrumentations suppressed, so one call has one CLIENT span. A library uses it for each call of a server that no
 * instrumentation covers for each program, for example in a crawler.
 *
 * @example
 * ```ts
 * const response = await tracedFetch("https://api.example.com/items", { method: "POST", body }, {
 *   tracer: trace.getTracer("my-library"),
 *   propagateTo: ["https://api.example.com"],
 * });
 * ```
 */
export async function tracedFetch(input: string | URL | Request, init?: RequestInit, options: TracedFetchOptions = {}): Promise<Response> {
  const method = methodOf(input, init);
  const url = urlOf(input);
  const parent = context.active();
  const tracer = options.tracer ?? trace.getTracer(TRACER_NAME);
  // The span name is the method, and "HTTP" for a method that the conventions do not know
  const span = tracer.startSpan(
    KNOWN_METHODS.has(method) ? method : "HTTP",
    { kind: SpanKind.CLIENT, attributes: { ...requestAttributes(method, url), ...options.attributes } },
    parent,
  );
  const active = trace.setSpan(parent, span);
  const headers = new Headers(init?.headers ?? (typeof input === "object" && "headers" in input ? input.headers : undefined));
  if (url && permits(url, options.propagateTo)) {
    propagation.inject(active, headers, { set: (carrier, key, value) => carrier.set(key, value) });
  }
  const send = options.fetch ?? globalThis.fetch;
  try {
    const response = await context.with(active.setValue(SUPPRESS_TRACING, true), () => send(input, { ...init, headers }));
    span.setAttribute(ATTR_HTTP_RESPONSE_STATUS_CODE, response.status);
    if (response.status >= 400) {
      span.setAttribute(ATTR_ERROR_TYPE, String(response.status));
      span.setStatus({ code: SpanStatusCode.ERROR });
    }
    return response;
  } catch (error) {
    span.setAttribute(ATTR_ERROR_TYPE, error instanceof Error && error.name ? error.name : ERROR_TYPE_VALUE_OTHER);
    span.recordException(error instanceof Error ? error : String(error));
    span.setStatus({ code: SpanStatusCode.ERROR, ...(error instanceof Error ? { message: error.message } : {}) });
    throw error;
  } finally {
    span.end();
  }
}

// Events

/**
 * The trace context of the producer of an event: the fields `traceparent` and `tracestate` of the Distributed Tracing
 * extension of CloudEvents. The fields hold random ids and the trace state of the vendors. They hold no baggage.
 */
export interface EventTraceContext {
  /** The W3C `traceparent` of the span of the producer, in the form of version `00` */
  readonly traceparent: string;
  /** The W3C `tracestate` of that span. It is absent when the span has no trace state. */
  readonly tracestate?: string;
}

/**
 * This function gives the trace context of the active span, for the fields of an event that the span produces. It
 * gives undefined when no valid span is active, and the event then has no trace context. The event gets no baggage:
 * a log keeps the event for a long time, and each consumer that can read the event can read its fields.
 *
 * @example
 * ```ts
 * log.append([{ ...fact, ...eventTrace() }]);
 * ```
 */
export function eventTrace(from: Context = context.active()): EventTraceContext | undefined {
  const spanContext = trace.getSpanContext(from);
  if (!spanContext || !isSpanContextValid(spanContext)) return undefined;
  const state = spanContext.traceState?.serialize();
  return { traceparent: formatTraceparent(spanContext), ...(state ? { tracestate: state } : {}) };
}

/**
 * The fields of an event that the span of a consumer reads: the context attributes of CloudEvents 1.0 and the
 * Distributed Tracing extension. An envelope of CloudEvents has these fields.
 */
export interface TracedEvent {
  /** The id of the event, unique for its source */
  readonly id: string;
  /** The source of the event */
  readonly source: string;
  /** The type of the event */
  readonly type: string;
  /** The version of CloudEvents, for example `1.0` */
  readonly specversion?: string | undefined;
  /** The subject of the event in its source */
  readonly subject?: string | undefined;
  /** The W3C `traceparent` of the span of the producer */
  readonly traceparent?: string | undefined;
  /** The W3C `tracestate` of the span of the producer. It has an effect only with a valid `traceparent`. */
  readonly tracestate?: string | undefined;
}

/**
 * This function gives the link from the span of a consumer to the span of the producer of `event`. It gives undefined
 * when the event has no valid `traceparent`. The link keeps the `tracestate` of the event, and it has the attribute
 * `cloudevents.event_id`. Thus one span that processes a batch of events has one link for each event, with its id.
 */
export function eventLink(event: TracedEvent): Link | undefined {
  const parsed = event.traceparent === undefined ? undefined : parseTraceparent(event.traceparent);
  if (!parsed) return undefined;
  const spanContext: SpanContext = event.tracestate ? { ...parsed, traceState: createTraceState(event.tracestate) } : parsed;
  return { context: spanContext, attributes: { [ATTR_CLOUDEVENTS_EVENT_ID]: event.id } };
}

/** The attributes of the span of a consumer of `event` */
function eventAttributes(event: TracedEvent): Attributes {
  return {
    [ATTR_MESSAGING_OPERATION_TYPE]: MESSAGING_OPERATION_TYPE_VALUE_PROCESS,
    [ATTR_CLOUDEVENTS_EVENT_ID]: event.id,
    [ATTR_CLOUDEVENTS_EVENT_SOURCE]: event.source,
    [ATTR_CLOUDEVENTS_EVENT_TYPE]: event.type,
    ...(event.specversion === undefined ? {} : { [ATTR_CLOUDEVENTS_EVENT_SPEC_VERSION]: event.specversion }),
    ...(event.subject === undefined ? {} : { [ATTR_CLOUDEVENTS_EVENT_SUBJECT]: event.subject }),
  };
}

/** The options of `runInEventSpan` */
export interface EventSpanOptions {
  /** The name of the span. Default: `process <type of the event>`, as the messaging conventions name a process span. */
  readonly name?: string;
  /** More attributes of the span at its start, for example `messaging.destination.name` */
  readonly attributes?: Attributes;
  /**
   * True (the default): the span starts a new trace, with a link to the producer. False: the span is a child of the
   * active span, with the same link. An example is the process span of one event in the trace of a step of a consumer.
   */
  readonly root?: boolean;
  /** The tracer of the span, for example `trace.getTracer("my-consumer")`. Default: the global tracer `@mark1russell7/otel-ts`. */
  readonly tracer?: Tracer;
}

/**
 * This function runs the work of a consumer of `event` in a CONSUMER span, with a link to the span of its producer. The
 * producer does not wait for the consumer, so the link is not a parent (docs/CONTEXT-DESIGN.md, section 9). The trace
 * of the producer then shows the consumer in "Linked by", and the span of the consumer names the event with the
 * attributes `cloudevents.event_id`, `cloudevents.event_source` and `cloudevents.event_type`. An event with no valid
 * `traceparent` gets a span with no link, so its work still runs.
 *
 * The span ends when `fn` returns, or when the promise of `fn` settles. An error of `fn` sets the status of the span
 * to ERROR, and passes through.
 *
 * @example
 * ```ts
 * for (const event of page.events) await runInEventSpan(event, () => handle(event));
 * ```
 */
export function runInEventSpan<T>(event: TracedEvent, fn: () => T, options: EventSpanOptions = {}): T {
  return runInLinkedSpan(options.name ?? `process ${event.type}`, [eventLink(event)], fn, {
    kind: SpanKind.CONSUMER,
    attributes: { ...eventAttributes(event), ...options.attributes },
    ...(options.root === undefined ? {} : { root: options.root }),
    ...(options.tracer === undefined ? {} : { tracer: options.tracer }),
  });
}
