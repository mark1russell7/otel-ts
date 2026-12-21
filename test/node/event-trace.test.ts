/**
 * The trace of an event, from its producer to its consumer (docs/CONTEXT-DESIGN.md, section 9).
 *
 * The producer puts `eventTrace()` into the event. A log keeps the event as JSON. The consumer runs its work with
 * `runInEventSpan()`. The gate of this file reads the shape of a link, not of a parent: the span of the consumer is in
 * a new trace, its link names the span of the producer and the event, and a log record of the work is in the trace of
 * the consumer. A copy of the event that loses its trace fields on the way must fail the gate.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { context, createTraceState, SpanKind, SpanStatusCode, trace, TraceFlags, type SpanContext } from "@opentelemetry/api";
import { logs } from "@opentelemetry/api-logs";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { seedOf } from "@mark1russell7/rigor-generators";
import { eventLink, eventTrace, parseTraceparent, runInEventSpan, type TracedEvent } from "../../src/spans.js";

const TRACE_ID = "0af7651916cd43dd8448eb211c80319c";
const SPAN_ID = "b7ad6b7169203331";
const TRACEPARENT = `00-${TRACE_ID}-${SPAN_ID}-01`;

const capture = captureTelemetry();
let unregister: () => void = () => undefined;
const tracer = () => trace.getTracer("event-trace-test");

beforeAll(() => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  unregister = capture.register();
});

afterAll(async () => {
  unregister();
  await capture.shutdown();
  context.disable();
});

beforeEach(() => capture.reset());

/** An event of CloudEvents 1.0 with the given trace fields */
const eventOf = (fields: Partial<TracedEvent> = {}): TracedEvent => ({
  id: "01JF0000000000000000000000",
  source: "/services/orders",
  type: "order.created",
  specversion: "1.0",
  ...fields,
});

/** A context with a span context that does not record, with the given trace state */
const contextWith = (spanContext: SpanContext) => trace.setSpanContext(context.active(), spanContext);

describe("eventTrace", () => {
  it("gives no trace context with no valid span", () => {
    expect(eventTrace()).toBeUndefined();
    expect(eventTrace(contextWith({ traceId: "0".repeat(32), spanId: SPAN_ID, traceFlags: 1 }))).toBeUndefined();
  });

  it("gives the traceparent of the active span, and no tracestate when the span has none", () => {
    const seen = tracer().startActiveSpan("produce", (span) => {
      span.end();
      return { fields: eventTrace(), ids: span.spanContext() };
    });
    expect(seen.fields).toEqual({ traceparent: `00-${seen.ids.traceId}-${seen.ids.spanId}-01` });
  });

  it("gives the tracestate of the span, and never the baggage", () => {
    const traceState = createTraceState("vendor=value,other=1");
    const fields = eventTrace(contextWith({ traceId: TRACE_ID, spanId: SPAN_ID, traceFlags: 0, traceState }));
    expect(fields).toEqual({ traceparent: `00-${TRACE_ID}-${SPAN_ID}-00`, tracestate: "vendor=value,other=1" });
  });
});

describe("eventLink", () => {
  it.each([
    ["no traceparent", {}],
    ["a traceparent that is not valid", { traceparent: "00-abc" }],
    ["a tracestate with no traceparent", { tracestate: "vendor=value" }],
  ])("gives no link for %s", (_label, fields) => {
    expect(eventLink(eventOf(fields))).toBeUndefined();
  });

  it("names the span of the producer and the event, and keeps the tracestate", () => {
    const link = eventLink(eventOf({ traceparent: TRACEPARENT, tracestate: "vendor=value" }));
    expect(link?.context).toMatchObject({ traceId: TRACE_ID, spanId: SPAN_ID, traceFlags: TraceFlags.SAMPLED, isRemote: true });
    expect(link?.context.traceState?.get("vendor")).toBe("value");
    expect(link?.attributes).toEqual({ "cloudevents.event_id": "01JF0000000000000000000000" });
  });

  it("gives back the span context of the producer for each valid trace context (property)", () => {
    const hex = (length: number) =>
      fc.string({ unit: fc.constantFrom(..."0123456789abcdef"), minLength: length, maxLength: length }).filter((text) => /[^0]/.test(text));
    const key = fc.string({ unit: fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz"), minLength: 1, maxLength: 8 });
    const value = fc.string({ unit: fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789"), minLength: 1, maxLength: 8 });
    fc.assert(
      fc.property(hex(32), hex(16), fc.integer({ min: 0, max: 255 }), fc.uniqueArray(fc.tuple(key, value), { maxLength: 4, selector: ([k]) => k }), (traceId, spanId, flags, entries) => {
        const traceState = entries.length > 0 ? createTraceState(entries.map(([k, v]) => `${k}=${v}`).join(",")) : undefined;
        const producer: SpanContext = { traceId, spanId, traceFlags: flags, ...(traceState ? { traceState } : {}) };
        const fields = eventTrace(contextWith(producer));
        // The log keeps the event as JSON
        const stored = JSON.parse(JSON.stringify(eventOf(fields))) as TracedEvent;
        const link = eventLink(stored);
        return (
          link !== undefined &&
          link.context.traceId === traceId &&
          link.context.spanId === spanId &&
          link.context.traceFlags === flags &&
          (link.context.traceState?.serialize() ?? "") === (traceState?.serialize() ?? "")
        );
      }),
      { seed: seedOf("otel-ts eventTrace and eventLink: the span context of the producer"), numRuns: 200 },
    );
  });
});

/** The log record body of the work of the gate */
const WORK_LOG = "event-trace-test.work";

/**
 * The gate of one produce and consume. The producer writes the event in its span. `carry` is the way of the event to
 * the consumer: a log keeps it as JSON. The consumer runs its work in `runInEventSpan()`, and the work writes a log
 * record. The gate gives each claim that fails.
 */
async function linkGate(carry: (event: TracedEvent) => TracedEvent): Promise<string[]> {
  await capture.reset();
  const produced = tracer().startActiveSpan("produce order", (span) => {
    span.end();
    return { event: eventOf(eventTrace()), ids: span.spanContext() };
  });
  const consumed = carry(JSON.parse(JSON.stringify(produced.event)) as TracedEvent);
  await runInEventSpan(consumed, async () => {
    await null;
    logs.getLogger("event-trace-test").emit({ body: WORK_LOG });
  });

  const faults: string[] = [];
  const spans = await capture.spans();
  const consumer = spans.find((span) => span.name === "process order.created");
  if (consumer === undefined) return ["no span of the consumer was recorded"];
  if (consumer.kind !== SpanKind.CONSUMER) faults.push(`the span of the consumer has the kind ${SpanKind[consumer.kind]}`);
  if (consumer.spanContext().traceId === produced.ids.traceId) faults.push("the span of the consumer is a part of the trace of the producer");
  if (consumer.parentSpanContext !== undefined) faults.push("the span of the consumer has a parent");
  const link = consumer.links.find((one) => one.context.spanId === produced.ids.spanId && one.context.traceId === produced.ids.traceId);
  if (link === undefined) faults.push("the span of the consumer has no link to the span of the producer");
  else if (link.attributes?.["cloudevents.event_id"] !== produced.event.id) faults.push("the link names no event");
  if (consumer.attributes["cloudevents.event_id"] !== produced.event.id) faults.push("the span of the consumer names no event");
  const record = (await capture.logRecords()).find((one) => one.body === WORK_LOG);
  if (record === undefined) faults.push("no log record of the work was recorded");
  else if (record.spanContext?.spanId !== consumer.spanContext().spanId) faults.push("the log record of the work is not in the span of the consumer");
  return faults;
}

describe("runInEventSpan: the gate of one produce and consume", () => {
  it("passes when the event keeps its trace fields", async () => {
    expect(await linkGate((event) => event)).toEqual([]);
  });

  it("fails when the trace fields of the event are lost on the way (flip)", async () => {
    const lost = await linkGate(({ traceparent: _p, tracestate: _s, ...rest }) => rest);
    expect(lost).toEqual(["the span of the consumer has no link to the span of the producer"]);
  });
});

describe("runInEventSpan", () => {
  it("names the span by the type, and gives it the attributes of CloudEvents and of a process operation", async () => {
    runInEventSpan(eventOf({ traceparent: TRACEPARENT, subject: "order/7" }), () => undefined, { attributes: { "messaging.destination.name": "orders" } });
    const [span] = await capture.spans();
    expect(span?.name).toBe("process order.created");
    expect(span?.attributes).toEqual({
      "messaging.operation.type": "process",
      "messaging.destination.name": "orders",
      "cloudevents.event_id": "01JF0000000000000000000000",
      "cloudevents.event_source": "/services/orders",
      "cloudevents.event_type": "order.created",
      "cloudevents.event_spec_version": "1.0",
      "cloudevents.event_subject": "order/7",
    });
  });

  it("runs the work of an event with no trace context in a span with no link", async () => {
    expect(runInEventSpan(eventOf(), () => 42)).toBe(42);
    const [span] = await capture.spans();
    expect(span?.links).toEqual([]);
    expect(span?.parentSpanContext).toBeUndefined();
  });

  it("with root false, is a child of the active span and keeps the link", async () => {
    const step = tracer().startActiveSpan("consume step", (span) => {
      runInEventSpan(eventOf({ traceparent: TRACEPARENT }), () => undefined, { root: false, name: "process one" });
      span.end();
      return span.spanContext();
    });
    const one = (await capture.spans()).find((span) => span.name === "process one");
    expect(one?.parentSpanContext?.spanId).toBe(step.spanId);
    expect(one?.links.map((link) => link.context.spanId)).toEqual([SPAN_ID]);
  });

  it("sets the status ERROR on a failed work, and the error passes through", async () => {
    await expect(runInEventSpan(eventOf(), () => Promise.reject(new Error("bad order")))).rejects.toThrow("bad order");
    const [span] = await capture.spans();
    expect(span?.status).toEqual({ code: SpanStatusCode.ERROR, message: "bad order" });
    expect(span?.events.map((event) => event.name)).toEqual(["exception"]);
  });

  it("reads a traceparent from the producer of another process", () => {
    expect(parseTraceparent(TRACEPARENT)).toMatchObject({ traceId: TRACE_ID, spanId: SPAN_ID });
  });
});
