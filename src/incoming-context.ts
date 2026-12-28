/**
 * The context of an incoming call, for its handler (docs/CONTEXT-DESIGN.md, section 5). The entry `/context` exports it.
 *
 * The start of `/node/context` does not read the headers of a call, so it does not load this module.
 */
import { createContextKey, propagation, ROOT_CONTEXT, trace, type Context, type TextMapGetter } from "@opentelemetry/api";
import { allowedBaggage, contextValue, contextWith, type ContextValues } from "./context-keys.js";
import { decodeW3cBaggage, extractW3cTraceContext, W3C_FIELDS } from "./w3c-context.js";

const UNTRUSTED_PARENT = createContextKey("@mark1russell7/otel-ts/context untrusted parent");

/** The headers of an incoming call as a record, as `node:http` gives them: a value can be a list. */
export type IncomingHeaderRecord = Readonly<Record<string, string | readonly string[] | undefined>>;

/** The headers of an incoming call: a record of `node:http`, or the `Headers` of a Fetch `Request`. */
export type IncomingHeaders = IncomingHeaderRecord | Headers;

/**
 * How much of the context of a caller a server keeps:
 * - "all": the trace and the baggage, for a caller that passed its check.
 * - "trace": the trace only, that is the span context of the caller (its trace id, span id, flags and trace state).
 *   Each other value that the propagator reads goes: the baggage, and each key of a propagator of the program.
 *   The sampler of the entry `/node` does not follow the sampled flag of such a caller: it decides with the ratio of
 *   the service. Thus an outside caller cannot force the sampling of its requests.
 * - "none": nothing. The call starts a new trace from the root context, for a public edge.
 *   The W3C trace context lets a server restart the trace of a caller that it does not trust.
 */
export type IncomingTrust = "all" | "trace" | "none";

/** The options of `incomingContext` */
export interface IncomingContextOptions {
  /** How much of the context of the caller stays. Default: "trace", the safe value. */
  readonly trust?: IncomingTrust;
  /**
   * The values of the context keys that this edge knows, for example a new `request.id`, the `client.address` of the
   * connection and the `enduser.id` of its login check. The value of a trusted caller wins, so an id is set one time, at
   * the first edge. An `undefined` value adds nothing. The rules of `withContext` hold: a key that is not defined is an
   * error, and a value longer than its `maxLength` too. Default: none.
   */
  readonly edgeValues?: ContextValues;
}

/** This getter reads a record of headers. `node:http` gives each name in lower case, and another record can use any case. */
const recordGetter: TextMapGetter<IncomingHeaderRecord> = {
  keys: (headers) => Object.keys(headers),
  get: (headers, key) => {
    const name = key.toLowerCase();
    const found = Object.hasOwn(headers, name) ? name : Object.keys(headers).find((other) => other.toLowerCase() === name);
    return found === undefined ? undefined : (headers[found] as string | string[] | undefined);
  },
};

/** This getter reads the `Headers` of Fetch. Its names do not have a case. */
const fetchGetter: TextMapGetter<Headers> = {
  keys: (headers) => [...headers.keys()],
  get: (headers, key) => headers.get(key) ?? undefined,
};

const isFetchHeaders = (headers: IncomingHeaders): headers is Headers => typeof (headers as Headers).get === "function";

/** The text of a header: the first value of a list for `traceparent`, and the whole list for the other fields */
function headerText<Carrier>(headers: Carrier, getter: TextMapGetter<Carrier>, field: string): string | undefined {
  const value = getter.get(headers, field);
  if (!Array.isArray(value)) return value as string | undefined;
  return field === W3C_FIELDS.traceparent ? (value[0] as string | undefined) : value.join(",");
}

/** The context that the registered propagator reads, with the W3C fields that it does not read */
function readContext<Carrier>(headers: Carrier, getter: TextMapGetter<Carrier>, trust: IncomingTrust): Context {
  let read = propagation.extract(ROOT_CONTEXT, headers, getter);
  const fields = propagation.fields();
  if (!fields.includes(W3C_FIELDS.traceparent) && trace.getSpanContext(read) === undefined) {
    const traceparent = headerText(headers, getter, W3C_FIELDS.traceparent);
    if (traceparent !== undefined) read = extractW3cTraceContext(read, traceparent, headerText(headers, getter, W3C_FIELDS.tracestate));
  }
  if (trust === "all" && !fields.includes(W3C_FIELDS.baggage) && propagation.getBaggage(read) === undefined) {
    const baggage = decodeW3cBaggage(headerText(headers, getter, W3C_FIELDS.baggage) ?? "");
    const allowed = baggage && allowedBaggage(baggage);
    if (allowed) read = propagation.setBaggage(read, allowed);
  }
  return read;
}

/**
 * The context of an incoming call, for its handler (docs/CONTEXT-DESIGN.md, section 5). The propagator that
 * the program registers reads the trace context and the baggage from the headers. The read starts from the
 * root context, thus the call gets no value of the context that runs the server. The option `trust` tells
 * how much of the context of the caller stays: "all", "trace" (the default) or "none". With "trace", the result
 * holds only the span context that the propagator read. A propagator of the program that reads the baggage
 * header, or another header, into a key of its own thus gives that key to a trusted call only.
 *
 * A program can have no registered propagator for the W3C headers. Then this function reads them with the codec of
 * `/context`: the trace context, and with "all" also the baggage of the defined internal keys. A registered propagator
 * that reads a header keeps its decision, also when it refuses the value.
 *
 * The option `edgeValues` adds the ids that the server itself knows. Each span and each log record of the call has them.
 */
export function incomingContext(headers: IncomingHeaders, options: IncomingContextOptions = {}): Context {
  const read = callerContext(headers, options);
  const { edgeValues = {} } = options;
  // This call checks each value, also one that gives way to the caller. A fault of the server thus shows for each caller.
  contextWith(edgeValues, ROOT_CONTEXT);
  const own = Object.entries(edgeValues).filter(([key, value]) => value !== undefined && value !== null && contextValue(key, read) === undefined);
  return own.length === 0 ? read : contextWith(Object.fromEntries(own), read);
}

/** The context that stays of the caller, by its trust */
function callerContext(headers: IncomingHeaders, options: IncomingContextOptions): Context {
  const trust = options.trust ?? "trace";
  if (trust !== "all" && trust !== "trace" && trust !== "none") {
    throw new TypeError(`The trust "${String(trust)}" is not "all", "trace" or "none"`);
  }
  if (trust === "none") return ROOT_CONTEXT;
  const read = isFetchHeaders(headers) ? readContext(headers, fetchGetter, trust) : readContext(headers, recordGetter, trust);
  if (trust === "all") return read;
  // Only the span context stays. Before, only the W3C baggage went, and each other key of the propagator stayed.
  const span = trace.getSpanContext(read);
  return span === undefined ? ROOT_CONTEXT : trace.setSpanContext(ROOT_CONTEXT, span).setValue(UNTRUSTED_PARENT, span);
}
