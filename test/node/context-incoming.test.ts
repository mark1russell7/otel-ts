import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { context, createContextKey, propagation, ROOT_CONTEXT, trace, type TextMapPropagator } from "@opentelemetry/api";
import { CompositePropagator } from "@opentelemetry/core";
import { AsyncContextManager } from "async-browser-context/opentelemetry";
import { contextValue, contextValues, defineContextKeys, incomingContext, withContext, type IncomingTrust } from "../../src/context.js";
import { ContextPropagator } from "../../src/context-propagator.js";

defineContextKeys({
  "i.tenant": { cardinality: "low", propagate: "internal" },
  "i.user.id": { cardinality: "high", propagate: "internal" },
  "i.flag": { cardinality: "low", propagate: "none" },
});

const TRACE_ID = "0af7651916cd43dd8448eb211c80319c";
const SPAN_ID = "b7ad6b7169203331";
const TRACEPARENT = `00-${TRACE_ID}-${SPAN_ID}-01`;

beforeAll(() => {
  context.setGlobalContextManager(new AsyncContextManager().enable());
  propagation.setGlobalPropagator(new ContextPropagator());
});

afterAll(() => {
  propagation.disable();
  context.disable();
});

describe("incomingContext", () => {
  it("keeps the trace and the defined baggage keys of a caller with trust all", () => {
    const read = incomingContext({ traceparent: TRACEPARENT, baggage: "i.tenant=acme,someone.else=x" }, { trust: "all" });

    expect(trace.getSpanContext(read)).toMatchObject({ traceId: TRACE_ID, spanId: SPAN_ID, isRemote: true });
    expect(contextValue("i.tenant", read)).toBe("acme");
    // an entry from outside, with a key that no defineContextKeys call defined, does not travel on
    expect(propagation.getBaggage(read)?.getEntry("someone.else")).toBeUndefined();
  });

  it("keeps the trace and removes each baggage entry with trust trace, the default", () => {
    const headers = { traceparent: TRACEPARENT, baggage: "i.tenant=acme" };

    for (const read of [incomingContext(headers, { trust: "trace" }), incomingContext(headers), incomingContext(headers, {})]) {
      expect(trace.getSpanContext(read)?.traceId).toBe(TRACE_ID);
      expect(propagation.getBaggage(read)).toBeUndefined();
    }
  });

  it("gives the root context with trust none: a public edge starts a new trace", () => {
    expect(incomingContext({ traceparent: TRACEPARENT, baggage: "i.tenant=acme" }, { trust: "none" })).toBe(ROOT_CONTEXT);
  });

  it("refuses a trust that is not all, trace or none", () => {
    expect(() => incomingContext({}, { trust: "some" as IncomingTrust })).toThrow(TypeError);
  });

  describe("the values of the edge", () => {
    const headers = { traceparent: TRACEPARENT, baggage: "request.id=r-caller,i.tenant=acme" };
    const edgeValues = { "request.id": "r-edge", "client.address": "192.0.2.7", "enduser.id": undefined, "i.flag": "on" };

    it("go into the context of a caller that is not trusted, with its trace and with none of its values", () => {
      const read = incomingContext(headers, { edgeValues });
      expect(trace.getSpanContext(read)?.traceId).toBe(TRACE_ID);
      expect(contextValues(read)).toEqual({ "request.id": "r-edge", "client.address": "192.0.2.7", "i.flag": "on" });
    });

    it("give way to the values of a trusted caller, so an id is set one time", () => {
      expect(contextValues(incomingContext(headers, { trust: "all", edgeValues }))).toEqual({
        "request.id": "r-caller",
        "i.tenant": "acme",
        "client.address": "192.0.2.7",
        "i.flag": "on",
      });
    });

    it("go into the root context with trust none, and add no baggage when there is no value", () => {
      const open = incomingContext(headers, { trust: "none", edgeValues });
      expect(trace.getSpanContext(open)).toBeUndefined();
      expect(contextValue("request.id", open)).toBe("r-edge");
      expect(incomingContext(headers, { trust: "none", edgeValues: { "enduser.id": null } })).toBe(ROOT_CONTEXT);
    });

    it("have the rules of withContext: no key that is not defined, and no value that is too long", () => {
      expect(() => incomingContext({}, { edgeValues: { "i.typo": "x" } })).toThrow(/not defined/);
      expect(() => incomingContext({}, { edgeValues: { "enduser.id": "x".repeat(257) } })).toThrow(RangeError);
    });

    it("have the same rules when a trusted caller sends the key, so a fault does not depend on the caller", () => {
      const sent = { baggage: "enduser.id=u-1" };
      expect(() => incomingContext(sent, { trust: "all", edgeValues: { "enduser.id": "x".repeat(257) } })).toThrow(RangeError);
      expect(() => incomingContext(sent, { trust: "all", edgeValues: { "enduser.id": 7 as unknown as string } })).toThrow(TypeError);
      expect(contextValues(incomingContext(sent, { trust: "all", edgeValues: { "enduser.id": "u-edge" } }))).toEqual({ "enduser.id": "u-1" });
    });
  });

  it("reads the environment of a command-line tool, with its names in upper case", () => {
    const env = { PATH: "/bin", TRACEPARENT, BAGGAGE: "request.id=r-1,enduser.id=u-1,someone.else=x" };
    const read = incomingContext(env, { trust: "all", edgeValues: { "request.id": "r-new", "session.id": "s-1" } });
    expect(trace.getSpanContext(read)).toMatchObject({ traceId: TRACE_ID, spanId: SPAN_ID, isRemote: true });
    expect(contextValues(read)).toEqual({ "request.id": "r-1", "enduser.id": "u-1", "session.id": "s-1" });
    // A tool that a person starts has no carrier. The edge makes the id.
    expect(contextValues(incomingContext({ PATH: "/bin" }, { trust: "all", edgeValues: { "request.id": "r-new" } }))).toEqual({ "request.id": "r-new" });
  });

  it("reads the Headers of a Fetch request, with the same trust rule", () => {
    const headers = new Headers({ Traceparent: TRACEPARENT, Baggage: "i.tenant=acme" });

    expect(contextValue("i.tenant", incomingContext(headers, { trust: "all" }))).toBe("acme");
    const untrusted = incomingContext(headers);
    expect(trace.getSpanContext(untrusted)?.spanId).toBe(SPAN_ID);
    expect(propagation.getBaggage(untrusted)).toBeUndefined();
  });

  it("reads a record with names of any case, and a list of values, as node:http gives a repeated header", () => {
    const read = incomingContext({ TraceParent: TRACEPARENT, baggage: ["i.tenant=acme", "i.user.id=u-1"] }, { trust: "all" });

    expect(trace.getSpanContext(read)?.traceId).toBe(TRACE_ID);
    expect(contextValue("i.tenant", read)).toBe("acme");
    expect(contextValue("i.user.id", read)).toBe("u-1");
  });

  it("reads only the own keys of a record, not the keys of its prototype", () => {
    const headers = Object.create({ traceparent: TRACEPARENT }) as Record<string, string>;

    expect(trace.getSpanContext(incomingContext(headers, { trust: "all" }))).toBeUndefined();
  });

  it("starts from the root context: the call gets no value of the context that runs the server", () => {
    const read = withContext({ "i.tenant": "server", "i.flag": "on" }, () =>
      incomingContext({ traceparent: TRACEPARENT }, { trust: "all" }),
    );

    expect(contextValue("i.tenant", read)).toBeUndefined();
    expect(contextValue("i.flag", read)).toBeUndefined();
    expect(trace.getSpanContext(incomingContext({}, { trust: "all" }))).toBeUndefined();
  });

  it("keeps only the span context with trust trace, also when the propagator of the program reads other keys", () => {
    // A propagator of the program reads the baggage header and a header of its own into keys of its own.
    const BAGGAGE_TEXT = createContextKey("test baggage text");
    const TENANT = createContextKey("test tenant");
    const own: TextMapPropagator = {
      inject: () => undefined,
      extract: (from, carrier, getter) => {
        const baggage = getter.get(carrier, "baggage");
        const tenant = getter.get(carrier, "x-tenant");
        let next = from;
        if (baggage !== undefined) next = next.setValue(BAGGAGE_TEXT, baggage);
        if (tenant !== undefined) next = next.setValue(TENANT, tenant);
        return next;
      },
      fields: () => ["baggage", "x-tenant"],
    };
    propagation.disable();
    propagation.setGlobalPropagator(new CompositePropagator({ propagators: [new ContextPropagator(), own] }));
    try {
      const headers = { traceparent: TRACEPARENT, baggage: "i.tenant=acme", "x-tenant": "acme" };

      const trusted = incomingContext(headers, { trust: "all" });
      expect(trusted.getValue(BAGGAGE_TEXT)).toBe("i.tenant=acme");
      expect(trusted.getValue(TENANT)).toBe("acme");

      const untrusted = incomingContext(headers, { trust: "trace" });
      expect(trace.getSpanContext(untrusted)).toMatchObject({ traceId: TRACE_ID, spanId: SPAN_ID, isRemote: true });
      expect(untrusted.getValue(BAGGAGE_TEXT)).toBeUndefined();
      expect(untrusted.getValue(TENANT)).toBeUndefined();
      expect(propagation.getBaggage(untrusted)).toBeUndefined();

      // Without a trace, nothing of the caller stays.
      expect(incomingContext({ "x-tenant": "acme" }, { trust: "trace" })).toBe(ROOT_CONTEXT);
    } finally {
      propagation.disable();
      propagation.setGlobalPropagator(new ContextPropagator());
    }
  });

  describe("with no registered propagator for the W3C headers", () => {
    const HEADERS = { traceparent: TRACEPARENT, tracestate: "vendor=opaque", baggage: "i.tenant=acme,someone.else=x,i.flag=on" };
    beforeEach(() => propagation.disable());
    afterEach(() => {
      propagation.disable();
      propagation.setGlobalPropagator(new ContextPropagator());
    });

    it("reads the trace and the baggage of the defined internal keys with trust all", () => {
      for (const headers of [HEADERS, new Headers(HEADERS)]) {
        const read = incomingContext(headers, { trust: "all" });
        expect(trace.getSpanContext(read)).toMatchObject({ traceId: TRACE_ID, spanId: SPAN_ID, traceFlags: 1, isRemote: true });
        expect(trace.getSpanContext(read)?.traceState?.serialize()).toBe("vendor=opaque");
        expect(propagation.getBaggage(read)?.getAllEntries().map(([key, { value }]) => [key, value])).toEqual([["i.tenant", "acme"]]);
      }
    });

    it("reads the later names of request.id and record.id with trust all", () => {
      const read = incomingContext({ baggage: "otel_ts.request.id=req-1,otel_ts.record.id=node-1" }, { trust: "all" });

      expect([contextValue("request.id", read), contextValue("record.id", read)]).toEqual(["req-1", "node-1"]);
    });

    it("keeps the trust rules: the trace only by default, and nothing with trust none", () => {
      const read = incomingContext(HEADERS);
      expect(trace.getSpanContext(read)?.spanId).toBe(SPAN_ID);
      expect(propagation.getBaggage(read)).toBeUndefined();
      expect(incomingContext(HEADERS, { trust: "none" })).toBe(ROOT_CONTEXT);
      expect(incomingContext({ traceparent: "00-bad" }, { trust: "all" })).toBe(ROOT_CONTEXT);
      expect(incomingContext({}, { trust: "all" })).toBe(ROOT_CONTEXT);
    });

    it("reads a list of values as node:http gives a repeated header", () => {
      const read = incomingContext({ traceparent: [TRACEPARENT, "00-bad"], tracestate: ["a=1", "b=2"], baggage: ["i.tenant=acme", "i.user.id=u-1"] }, { trust: "all" });
      expect(trace.getSpanContext(read)?.traceState?.serialize()).toBe("a=1,b=2");
      expect([contextValue("i.tenant", read), contextValue("i.user.id", read)]).toEqual(["acme", "u-1"]);
    });

    it("keeps the decision of a registered propagator that reads the headers, and adds to one that reads other headers", () => {
      const refusing: TextMapPropagator = { inject: () => undefined, extract: (from) => from, fields: () => ["traceparent", "tracestate", "baggage"] };
      propagation.setGlobalPropagator(refusing);
      expect(incomingContext(HEADERS, { trust: "all" })).toBe(ROOT_CONTEXT);
      propagation.disable();
      // A propagator of another header that found a span keeps it. With no span, the traceparent gives the trace.
      const other: TextMapPropagator<Record<string, string>> = {
        inject: () => undefined,
        extract: (from, carrier) => (carrier["x-span"] === undefined ? from : trace.setSpanContext(from, { traceId: TRACE_ID, spanId: carrier["x-span"], traceFlags: 0 })),
        fields: () => ["x-span"],
      };
      propagation.setGlobalPropagator(other);
      expect(trace.getSpanContext(incomingContext({ ...HEADERS, "x-span": "cd".repeat(8) }))?.spanId).toBe("cd".repeat(8));
      expect(trace.getSpanContext(incomingContext(HEADERS))?.spanId).toBe(SPAN_ID);
    });
  });
});
