/**
 * The W3C codec of the entry `/context` (`src/w3c-context.ts`): the trace context and the baggage of a call as text.
 * The property tests compare it with the W3C propagators of `@opentelemetry/core`, with seeds from rigor-generators.
 */
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { baggageEntryMetadataFromString, createTraceState, defaultTextMapGetter, defaultTextMapSetter, propagation, ROOT_CONTEXT, trace, type BaggageEntry } from "@opentelemetry/api";
import { W3CBaggagePropagator, W3CTraceContextPropagator } from "@opentelemetry/core";
import { seedOf } from "@mark1russell7/rigor-generators";
import { decodeW3cBaggage, encodeW3cBaggage, extractW3cTraceContext, injectW3cTraceContext, TRACESTATE_LONG_MEMBER, TRACESTATE_MAX_LENGTH, TRACESTATE_MAX_MEMBERS, tracestateMembers } from "../../src/context.js";


const core = { baggage: new W3CBaggagePropagator(), traceContext: new W3CTraceContextPropagator() };

/** The entries of a baggage as plain data, sorted by key */
const entriesOf = (entries: readonly (readonly [string, BaggageEntry])[] | undefined): Array<[string, string, string | undefined]> =>
  (entries ?? []).map(([key, entry]): [string, string, string | undefined] => [key, entry.value, entry.metadata?.toString()]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/** A baggage entry: any text, with metadata or not */
const entryArbitrary = fc.record({
  value: fc.string({ unit: "grapheme", maxLength: 40 }),
  metadata: fc.option(fc.constantFrom("p", "p=1", "a;b=c"), { nil: undefined }),
});

/** The members of a baggage value, with the separators, the escapes and the spaces that a parser must handle */
const headerArbitrary = fc
  .array(fc.oneof(fc.constantFrom(",", ";", "=", " ", "%", "%20", "%E2%82%AC", "%ZZ", "k", "v", "key", "value", "prop"), fc.string({ maxLength: 6 })), { maxLength: 40 })
  .map((parts) => parts.join(""));

describe("the W3C codec of /context, against the propagators of @opentelemetry/core", () => {
  it("encodes each baggage as the W3C baggage propagator does", () => {
    fc.assert(
      fc.property(fc.dictionary(fc.string({ unit: "grapheme", minLength: 1, maxLength: 20 }), entryArbitrary, { maxKeys: 12 }), (record) => {
        const entries: Record<string, BaggageEntry> = {};
        for (const [key, { value, metadata }] of Object.entries(record)) entries[key] = metadata === undefined ? { value } : { value, metadata: baggageEntryMetadataFromString(metadata) };
        const baggage = propagation.createBaggage(entries);
        const carrier: Record<string, string> = {};
        core.baggage.inject(propagation.setBaggage(ROOT_CONTEXT, baggage), carrier, defaultTextMapSetter);
        expect(encodeW3cBaggage(baggage)).toBe(carrier["baggage"]);
      }),
      { seed: seedOf("w3c-context encode baggage"), numRuns: 300 },
    );
  });

  it("decodes each baggage value as the W3C baggage propagator does, also a value that is not valid", () => {
    fc.assert(
      fc.property(headerArbitrary, (header) => {
        const expected = propagation.getBaggage(core.baggage.extract(ROOT_CONTEXT, { baggage: header }, defaultTextMapGetter));
        expect(entriesOf(decodeW3cBaggage(header)?.getAllEntries())).toEqual(entriesOf(expected?.getAllEntries()));
      }),
      { seed: seedOf("w3c-context decode baggage"), numRuns: 500 },
    );
  });

  it("keeps the limits of the W3C baggage propagator: 180 entries, 4096 characters an entry and 8192 characters a value", () => {
    const many = Array.from({ length: 200 }, (_, index) => `k${index}=v`).join(",");
    expect(decodeW3cBaggage(many)?.getAllEntries()).toHaveLength(180);
    const long = `big=${"x".repeat(4100)},small=1`;
    expect(entriesOf(decodeW3cBaggage(long)?.getAllEntries())).toEqual([["small", "1", undefined]]);
    const wide = Array.from({ length: 3 }, (_, index) => `k${index}=${"y".repeat(3000)}`).join(",");
    expect(decodeW3cBaggage(wide)?.getAllEntries()).toHaveLength(2);
    expect(decodeW3cBaggage("")).toBeUndefined();
    expect(decodeW3cBaggage("=v,k=,;p")).toBeUndefined();
  });

  it("reads and writes each valid trace context as the W3C trace context propagator does", () => {
    // An id of only zeros is not valid. The API refuses it, and the propagator of core does not check it: the last test holds it.
    const hex = (length: number) => fc.string({ unit: fc.constantFrom(..."0123456789abcdef"), minLength: length, maxLength: length }).filter((id) => /[^0]/.test(id));
    // One member for each key: with a duplicate key, the propagator of core keeps the rightmost member. The W3C rule keeps the leftmost member (the next test).
    const members = fc.uniqueArray(fc.tuple(fc.constantFrom("a", "vendor", "x@y", "k1"), fc.constantFrom("1", "opaque", "v=", "w")), { maxLength: 4, selector: ([key]) => key });
    fc.assert(
      fc.property(hex(32), hex(16), fc.constantFrom("00", "01", "03"), fc.option(members.map((list) => list.map(([key, value]) => `${key}=${value}`).join(",")), { nil: undefined }), (traceId, spanId, flags, tracestate) => {
        const traceparent = `00-${traceId}-${spanId}-${flags}`;
        const carrier: Record<string, string> = tracestate === undefined ? { traceparent } : { traceparent, tracestate };
        const expected = trace.getSpanContext(core.traceContext.extract(ROOT_CONTEXT, carrier, defaultTextMapGetter));
        const actual = trace.getSpanContext(extractW3cTraceContext(ROOT_CONTEXT, traceparent, tracestate));
        const view = (span: typeof actual) => span && { ...span, traceState: span.traceState?.serialize() || undefined };
        expect(view(actual)).toEqual(view(expected));
        if (actual === undefined) return;
        const ours: Record<string, unknown> = {};
        const theirs: Record<string, string> = {};
        injectW3cTraceContext(trace.setSpanContext(ROOT_CONTEXT, actual), ours);
        core.traceContext.inject(trace.setSpanContext(ROOT_CONTEXT, actual), theirs, defaultTextMapSetter);
        expect(ours).toEqual(theirs);
      }),
      { seed: seedOf("w3c-context trace context"), numRuns: 300 },
    );
  });

  it("keeps the W3C rules of tracestate: valid members, the leftmost member of a key, and whole members cut to 32 and 512 characters", () => {
    // The oracle of a valid member is the parser of the API: it keeps one valid member as it is
    const isValid = (member: string) => createTraceState(member).serialize() === member;
    const key = fc.oneof(fc.constantFrom("a", "b", "vendor", "x@y", "k1", "Bad", "@x"), fc.integer({ min: 0, max: 40 }).map((index) => `k${index}`));
    const value = fc.oneof(fc.constantFrom("1", "w", "v=", "a,b", "", " sp", "sp "), fc.integer({ min: 100, max: 256 }).map((length) => "x".repeat(length)));
    const part = fc.oneof({ weight: 6, arbitrary: fc.tuple(key, value).map(([k, v]) => `${k}=${v}`) }, { weight: 1, arbitrary: fc.constantFrom("", " ", "junk", "=v", " a=1 ") });
    fc.assert(
      fc.property(fc.array(part, { maxLength: 45 }), (parts) => {
        const tracestate = parts.join(",");
        const kept = tracestateMembers(tracestate);
        // The valid members of the input, with the leftmost member of each key
        const keys = new Set<string>();
        const valid = tracestate.split(",").map((p) => p.trim()).filter((member) => {
          const k = member.slice(0, member.indexOf("="));
          if (!member.includes("=") || !isValid(member) || keys.has(k)) return false;
          keys.add(k);
          return true;
        });
        // The kept members are valid members in their order, within the limits
        let at = 0;
        for (const member of kept) {
          at = valid.indexOf(member, at);
          expect(at).toBeGreaterThanOrEqual(0);
          at += 1;
        }
        expect(kept.length).toBeLessThanOrEqual(TRACESTATE_MAX_MEMBERS);
        expect(kept.join(",").length).toBeLessThanOrEqual(TRACESTATE_MAX_LENGTH);
        // A list in the limits stays whole. Else the long members go first, then the members at the end.
        if (valid.length <= TRACESTATE_MAX_MEMBERS && valid.join(",").length <= TRACESTATE_MAX_LENGTH) expect(kept).toEqual(valid);
        const short = (members: string[]) => members.filter((member) => member.length <= TRACESTATE_LONG_MEMBER);
        if (short(kept).length < short(valid).length) expect(kept.filter((member) => member.length > TRACESTATE_LONG_MEMBER)).toEqual([]);
        expect(short(valid).slice(0, short(kept).length)).toEqual(short(kept));
        // The trace state of the span is these members, in their order
        const state = trace.getSpanContext(extractW3cTraceContext(ROOT_CONTEXT, `00-${"ab".repeat(16)}-${"cd".repeat(8)}-01`, tracestate))?.traceState?.serialize();
        expect(state ?? "").toBe(kept.join(","));
      }),
      { seed: seedOf("w3c-context tracestate rules"), numRuns: 400 },
    );
  });

  it("keeps the leftmost member of a duplicate key: the case that the property against core found", () => {
    // The propagator of core 3.1.1 gives "x@y=w" for this value. The leftmost entry is the newest (W3C Trace Context, sections 3.3.1.4 and 3.5).
    const state = (tracestate: string) => trace.getSpanContext(extractW3cTraceContext(ROOT_CONTEXT, `00-${"0".repeat(31)}b-${"0".repeat(15)}7-00`, tracestate))?.traceState?.serialize();
    expect(state("x@y=1,x@y=w")).toBe("x@y=1");
    // 40 members: the first 32 stay, in their order. The parser of the API alone reverses them.
    const forty = Array.from({ length: 40 }, (_, index) => `k${index}=v`);
    expect(state(forty.join(","))).toBe(forty.slice(0, 32).join(","));
    // Over 512 characters: the long member at the end goes first, not the short member at the end
    const long = (name: string) => `${name}=${"x".repeat(250)}`;
    expect(state(["a=1", long("l1"), "b=1", long("l2"), "c=1"].join(","))).toBe(["a=1", long("l1"), "b=1", "c=1"].join(","));
  });

  it("reads and refuses each traceparent as the W3C trace context propagator does, also a later version and a value that is not valid", () => {
    const part = (valid: string) => fc.oneof({ weight: 4, arbitrary: fc.constant(valid) }, { weight: 1, arbitrary: fc.constantFrom("", "00", "ff", "0G", valid.toUpperCase(), "0".repeat(valid.length), `${valid}a`) });
    const header = fc.tuple(fc.constantFrom("00", "01", "cc", "ff", "0"), part("0af7651916cd43dd8448eb211c80319c"), part("b7ad6b7169203331"), part("01"), fc.constantFrom("", "", "-", "-extra"));
    fc.assert(
      fc.property(header, ([version, traceId, spanId, flags, rest]) => {
        const traceparent = `${version}-${traceId}-${spanId}-${flags}${rest}`;
        const expected = trace.getSpanContext(core.traceContext.extract(ROOT_CONTEXT, { traceparent }, defaultTextMapGetter));
        expect(trace.getSpanContext(extractW3cTraceContext(ROOT_CONTEXT, traceparent))).toEqual(expected);
      }),
      { seed: seedOf("w3c-context traceparent"), numRuns: 400 },
    );
  });

  it("writes only the flags that the W3C trace context defines", () => {
    const carrier: Record<string, unknown> = {};
    injectW3cTraceContext(trace.setSpanContext(ROOT_CONTEXT, { traceId: "ab".repeat(16), spanId: "cd".repeat(8), traceFlags: 0xff }), carrier);
    expect(carrier).toEqual({ traceparent: `00-${"ab".repeat(16)}-${"cd".repeat(8)}-03` });
  });

  it("refuses a traceparent that is not valid, and writes nothing for a context with no span", () => {
    for (const bad of ["", "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331", `00-${"0".repeat(32)}-b7ad6b7169203331-01`, `00-0af7651916cd43dd8448eb211c80319c-${"0".repeat(16)}-01`, "zz-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01"]) {
      expect(extractW3cTraceContext(ROOT_CONTEXT, bad)).toBe(ROOT_CONTEXT);
    }
    const carrier: Record<string, unknown> = {};
    injectW3cTraceContext(ROOT_CONTEXT, carrier);
    expect(carrier).toEqual({});
  });
});
