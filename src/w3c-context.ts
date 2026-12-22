/**
 * The W3C trace context and the W3C baggage of a call, as text: a codec that uses `@opentelemetry/api` only. The entry
 * `/context` exports it.
 *
 * A program can start an SDK of OpenTelemetry and register no propagator. Then `propagation.inject` and
 * `propagation.extract` do nothing, and each call starts a new trace. `incomingContext()` and a client library use this
 * codec for a field that no registered propagator reads or writes.
 *
 * - No code of otel-ts registers this codec as a propagator. A registered propagator that reads a field keeps its decision.
 * - The limits of the baggage are the limits of the W3C baggage propagator of `@opentelemetry/core`. The tests compare
 *   the two.
 * - The inject functions do not read the mark of `withInternalCall()`. The caller of `injectW3cBaggage()` decides if the
 *   destination can get the baggage.
 */
import { baggageEntryMetadataFromString, createTraceState, isSpanContextValid, propagation, trace } from "@opentelemetry/api";
import type { Baggage, BaggageEntry, Context } from "@opentelemetry/api";
import { formatTraceparent, parseTraceparent } from "./traceparent.js";

/** The fields of the W3C propagators: the names of the HTTP headers and of the metadata keys of a call */
export const W3C_FIELDS = { traceparent: "traceparent", tracestate: "tracestate", baggage: "baggage" } as const;

/** The most entries of one baggage value */
export const BAGGAGE_MAX_ENTRIES = 180;

/** The most characters of one entry of the baggage */
export const BAGGAGE_MAX_ENTRY_LENGTH = 4096;

/** The most characters of one baggage value */
export const BAGGAGE_MAX_LENGTH = 8192;

/** The flags of a `traceparent` that W3C Trace Context defines: sampled and random. The other bits go as zero. */
const KNOWN_FLAGS = 0x03;

/** The most members of one `tracestate` value (W3C Trace Context, section 3.3.1.1) */
export const TRACESTATE_MAX_MEMBERS = 32;

/** The most characters of one `tracestate` value that a vendor propagates (W3C Trace Context, section 3.3.1.5) */
export const TRACESTATE_MAX_LENGTH = 512;

/** A member longer than this goes first when a `tracestate` value is too long (W3C Trace Context, section 3.3.1.5) */
export const TRACESTATE_LONG_MEMBER = 128;

/** The key of a member of `tracestate`, as the validators of the API read it */
const TRACESTATE_KEY = /^(?:[a-z][_0-9a-z\-*/]{0,255}|[a-z0-9][_0-9a-z\-*/]{0,240}@[a-z][_0-9a-z\-*/]{0,13})$/;

/** The value of a member of `tracestate`: printable ASCII with no comma and no equals sign, and no space at its end */
const TRACESTATE_VALUE = /^[ -+\--<>-~]{0,255}[!-+\--<>-~]$/;

/**
 * This function gives the members of a `tracestate` value by the rules of W3C Trace Context:
 *
 * - A member that is not valid does not go (section 4.3).
 * - One entry for each key: the leftmost member of a key goes, because the leftmost entry is the newest (sections 3.3.1.4 and 3.5).
 * - A value has at most 32 members and 512 characters. Over a limit, whole members go (section 3.3.1.5).
 *   First the members longer than 128 characters go, then the members at the end.
 *
 * The propagator of core 3.1.1 keeps the rightmost member of a key. The parser of the API drops a
 * whole value longer than 512 characters. It also reverses the order of a list of more than 32
 * members. Thus `extractW3cTraceContext()` gives the parser of the API only the members of this function.
 */
export function tracestateMembers(tracestate: string): string[] {
  const keys = new Set<string>();
  const members: string[] = [];
  for (const part of tracestate.split(",")) {
    const member = part.trim();
    const split = member.indexOf("=");
    if (split === -1) continue;
    const key = member.slice(0, split);
    if (keys.has(key) || !TRACESTATE_KEY.test(key) || !TRACESTATE_VALUE.test(member.slice(split + 1))) continue;
    keys.add(key);
    members.push(member);
  }
  const lengthOf = () => members.reduce((sum, member) => sum + member.length, Math.max(members.length - 1, 0));
  while (members.length > TRACESTATE_MAX_MEMBERS || lengthOf() > TRACESTATE_MAX_LENGTH) {
    const long = members.findLastIndex((member) => member.length > TRACESTATE_LONG_MEMBER);
    members.splice(long === -1 ? members.length - 1 : long, 1);
  }
  return members;
}

/**
 * This function gives `from` with the remote span of `traceparent` and `tracestate`. When `traceparent` is not valid, it
 * gives `from`. A `tracestate` with no valid member gives no trace state. The members of the trace state follow the rules
 * of `tracestateMembers`.
 */
export function extractW3cTraceContext(from: Context, traceparent: string, tracestate?: string): Context {
  const parsed = parseTraceparent(traceparent);
  if (parsed === undefined) return from;
  // `createTraceState` is the parser of the API. The API marks it deprecated for `@opentelemetry/core`, and this entry does not depend on that package.
  const traceState = tracestate === undefined ? undefined : createTraceState(tracestateMembers(tracestate).join(","));
  return trace.setSpanContext(from, traceState === undefined || traceState.serialize() === "" ? parsed : { ...parsed, traceState });
}

/** This function writes the `traceparent` and the `tracestate` of the span of `from` into `carrier`. A context with no valid span writes nothing. */
export function injectW3cTraceContext(from: Context, carrier: Record<string, unknown>): void {
  const span = trace.getSpanContext(from);
  if (span === undefined || !isSpanContextValid(span)) return;
  carrier[W3C_FIELDS.traceparent] = formatTraceparent({ ...span, traceFlags: span.traceFlags & KNOWN_FLAGS });
  const state = span.traceState?.serialize();
  if (state !== undefined && state !== "") carrier[W3C_FIELDS.tracestate] = state;
}

/**
 * This function gives the W3C value of `baggage`, or undefined when no entry fits. An entry longer
 * than `BAGGAGE_MAX_ENTRY_LENGTH` does not go. Only the first `BAGGAGE_MAX_ENTRIES` entries can go,
 * and an entry that makes the value longer than `BAGGAGE_MAX_LENGTH` does not go.
 */
export function encodeW3cBaggage(baggage: Baggage): string | undefined {
  const pairs = baggage
    .getAllEntries()
    .map(([key, entry]) => `${encodeURIComponent(key)}=${encodeURIComponent(entry.value)}${entry.metadata === undefined ? "" : `;${entry.metadata.toString()}`}`)
    .filter((pair) => pair.length <= BAGGAGE_MAX_ENTRY_LENGTH)
    .slice(0, BAGGAGE_MAX_ENTRIES);
  let value = "";
  for (const pair of pairs) {
    const next = value === "" ? pair : `${value},${pair}`;
    if (next.length <= BAGGAGE_MAX_LENGTH) value = next;
  }
  return value === "" ? undefined : value;
}

/** This function gives the key and the entry of one member of a W3C baggage value, or undefined when the member is not valid. */
function memberOf(member: string): { key: string; entry: BaggageEntry } | undefined {
  const semicolon = member.indexOf(";");
  const pair = semicolon === -1 ? member : member.slice(0, semicolon);
  const equals = pair.indexOf("=");
  if (equals <= 0) return undefined;
  const rawKey = pair.slice(0, equals).trim();
  const rawValue = pair.slice(equals + 1).trim();
  if (rawKey === "" || rawValue === "") return undefined;
  let key: string;
  let value: string;
  try {
    key = decodeURIComponent(rawKey);
    value = decodeURIComponent(rawValue);
  } catch {
    return undefined;
  }
  if (semicolon === -1 || semicolon === member.length - 1) return { key, entry: { value } };
  return { key, entry: { value, metadata: baggageEntryMetadataFromString(member.slice(semicolon + 1)) } };
}

/**
 * This function gives the baggage of a W3C baggage value, or undefined when it has no valid entry.
 * It reads at most `BAGGAGE_MAX_ENTRIES` entries and `BAGGAGE_MAX_LENGTH` characters, and it skips
 * an entry longer than `BAGGAGE_MAX_ENTRY_LENGTH`.
 */
export function decodeW3cBaggage(value: string): Baggage | undefined {
  // With no prototype, a key such as `__proto__` is a key of its own
  const entries = Object.create(null) as Record<string, BaggageEntry>;
  let count = 0;
  let length = 0;
  for (const member of value.split(",")) {
    if (count === BAGGAGE_MAX_ENTRIES) break;
    if (member.length > BAGGAGE_MAX_ENTRY_LENGTH) continue;
    const parsed = memberOf(member);
    if (parsed === undefined) continue;
    const size = (count === 0 ? 0 : 1) + member.length;
    if (length + size > BAGGAGE_MAX_LENGTH) break;
    entries[parsed.key] = parsed.entry;
    count++;
    length += size;
  }
  return count === 0 ? undefined : propagation.createBaggage(entries);
}

/** This function writes the W3C baggage of `from` into `carrier`. A context with no baggage writes nothing. */
export function injectW3cBaggage(from: Context, carrier: Record<string, unknown>): void {
  const baggage = propagation.getBaggage(from);
  const value = baggage === undefined ? undefined : encodeW3cBaggage(baggage);
  if (value !== undefined) carrier[W3C_FIELDS.baggage] = value;
}
