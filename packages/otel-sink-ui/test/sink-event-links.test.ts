/**
 * The links between an event and its traces, against a sink. The producer span writes the event, and the consumer
 * span (in a new trace) names the event and links to the producer. The links of the event find the two traces in the
 * sink, and the trace of the producer finds the consumer in its "linked by" list.
 */
import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { EVENT_ID_ATTRIBUTE, eventTraceLinks, eventTraceql } from "../src/event-links.ts";
import { linkSearch, readLink } from "../src/link.ts";
import { spanRows, type TracesExport } from "../../otel-sink/src/otlp.ts";
import { trace } from "../../otel-sink/src/query.ts";
import { openStore, type Store } from "../../otel-sink/src/store.ts";
import { traceql } from "../../otel-sink/src/traceql.ts";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const PRODUCER_TRACE = "0af7651916cd43dd8448eb211c80319c";
const PRODUCER_SPAN = "b7ad6b7169203331";
const CONSUMER_TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const CONSUMER_SPAN = "00f067aa0ba902b7";
const TRACEPARENT = `00-${PRODUCER_TRACE}-${PRODUCER_SPAN}-01`;

const nanos = (ms: number): string => String(BigInt(Math.round(ms * 1e6)));

/** The producer span at the time of the event, and the span of a consumer one minute later, in a new trace */
const exportOf = (eventId: string, consumerTrace: string = CONSUMER_TRACE): TracesExport => ({
  resourceSpans: [
    {
      resource: { attributes: [{ key: "service.name", value: { stringValue: "orders" } }] },
      scopeSpans: [{ spans: [{ traceId: PRODUCER_TRACE, spanId: PRODUCER_SPAN, name: "POST /orders", kind: 2, startTimeUnixNano: nanos(NOW), endTimeUnixNano: nanos(NOW + 20) }] }],
    },
    {
      resource: { attributes: [{ key: "service.name", value: { stringValue: "mailer" } }] },
      scopeSpans: [
        {
          spans: [
            {
              traceId: consumerTrace,
              spanId: CONSUMER_SPAN,
              name: "process order.created",
              kind: 5,
              startTimeUnixNano: nanos(NOW + 60_000),
              endTimeUnixNano: nanos(NOW + 60_050),
              attributes: [
                { key: "messaging.operation.type", value: { stringValue: "process" } },
                { key: EVENT_ID_ATTRIBUTE, value: { stringValue: eventId } },
              ],
              links: [{ traceId: PRODUCER_TRACE, spanId: PRODUCER_SPAN, attributes: [{ key: EVENT_ID_ATTRIBUTE, value: { stringValue: eventId } }] }],
            },
          ],
        },
      ],
    },
  ],
});

const stores: Store[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

/** A store with the spans of one event */
const storeOf = (eventId: string, consumerTrace?: string): Store => {
  const store = openStore(":memory:");
  stores.push(store);
  store.insert({ spans: spanRows(exportOf(eventId, consumerTrace)) });
  return store;
};

/** The trace ids that the consumer link of an event finds in a store, through the text of the link */
const consumersFound = (store: Store, links: ReturnType<typeof eventTraceLinks>): string[] => {
  const link = readLink(linkSearch(links.consumers));
  const answer = traceql(store.db, { query: link.traceql ?? "", sinceMs: link.from ?? 0, untilMs: link.to ?? 0, limit: 20 });
  return answer.traces.map((one) => one.traceId);
};

describe("the links of an event", () => {
  it("open the trace of the producer with its span, and search the spans of the consumers in the range of the event", () => {
    const links = eventTraceLinks({ id: "01JF0000000000000000000000", timeMs: NOW, traceparent: TRACEPARENT });
    expect(links.producer).toEqual({ tab: "traces", from: NOW - 300_000, to: NOW + 86_400_000, trace: PRODUCER_TRACE, span: PRODUCER_SPAN });
    expect(links.consumers).toEqual({
      tab: "traces",
      from: NOW - 300_000,
      to: NOW + 86_400_000,
      saved: "traceql",
      traceql: '{ span.cloudevents.event_id = "01JF0000000000000000000000" }',
    });
    // The text of each link opens the same view
    expect(readLink(linkSearch(links.producer!))).toEqual(links.producer);
    expect(readLink(linkSearch(links.consumers))).toEqual(links.consumers);
  });

  it.each([
    ["no traceparent", undefined],
    ["a traceparent of another version", `01-${PRODUCER_TRACE}-${PRODUCER_SPAN}-01`],
    ["a trace id of zeros", `00-${"0".repeat(32)}-${PRODUCER_SPAN}-01`],
  ])("give no producer link for %s", (_label, traceparent) => {
    expect(eventTraceLinks({ id: "e1", traceparent }).producer).toBeUndefined();
  });

  it("read the last 7 days for an event with no time", () => {
    expect(eventTraceLinks({ id: "e1" }).consumers).toMatchObject({ range: "7d" });
  });

  it("escape the quotes and the backslashes of the id in the query", () => {
    expect(eventTraceql('a"b\\c')).toBe('{ span.cloudevents.event_id = "a\\"b\\\\c" }');
  });
});

describe("the links of an event, against the sink", () => {
  it("find the trace of the consumer, and the trace of the producer lists the consumer as linked by", () => {
    const store = storeOf("01JF0000000000000000000000");
    const links = eventTraceLinks({ id: "01JF0000000000000000000000", timeMs: NOW, traceparent: TRACEPARENT });
    expect(consumersFound(store, links)).toEqual([CONSUMER_TRACE]);

    const producer = trace(store.db, readLink(linkSearch(links.producer!)).trace!);
    expect(producer.spans.map((span) => span.spanId)).toEqual([PRODUCER_SPAN]);
    expect(producer.linkedBy.map((by) => [by.traceId, by.spanId])).toEqual([[CONSUMER_TRACE, CONSUMER_SPAN]]);
    // The page of the consumer trace names the event in the attributes of its span
    const consumer = trace(store.db, CONSUMER_TRACE);
    expect(consumer.spans[0]?.attributes[EVENT_ID_ATTRIBUTE]).toBe("01JF0000000000000000000000");
  });

  it("find no consumer of another event, and no consumer before the range", () => {
    const store = storeOf("01JF0000000000000000000000");
    expect(consumersFound(store, eventTraceLinks({ id: "01JF0000000000000000000001", timeMs: NOW }))).toEqual([]);
    expect(consumersFound(store, eventTraceLinks({ id: "01JF0000000000000000000000", timeMs: NOW + 2 * 86_400_000 }))).toEqual([]);
  });

  it("find the consumer of each event id, also with quotes and backslashes (property)", () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 24 }), (id) => {
        const store = storeOf(id);
        const found = consumersFound(store, eventTraceLinks({ id, timeMs: NOW }));
        store.close();
        stores.splice(stores.indexOf(store), 1);
        return found.length === 1 && found[0] === CONSUMER_TRACE;
      }),
      { seed: seedOf("otel-sink-ui eventTraceLinks: the consumer of each id"), numRuns: 40 },
    );
  });
});
