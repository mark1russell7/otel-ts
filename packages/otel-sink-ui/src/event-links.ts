/**
 * The links from an event of an event log to its traces. The page of an event gives them to `linkSearch()`, and a
 * click opens the traces view.
 *
 * - The producer: the `traceparent` of the event (the Distributed Tracing extension of CloudEvents) names the span that
 *   produced the event. The link opens its trace with that span open.
 * - The consumers: a consumer runs its work in a span with the attribute `cloudevents.event_id` (for example with
 *   `runInEventSpan()` of `@mark1russell7/otel-ts/spans`). The link opens a TraceQL search of the spans with the id of
 *   the event, in a time range from a short time before the event.
 *
 * The other way, the page of a trace shows `cloudevents.event_id` in the attributes of the span of a consumer, and
 * the link of the span opens the trace of the producer. This module has no React and no browser API.
 */
import type { ViewLink } from "./link.ts";

/** The attribute of the span of a consumer that names its event, from the CloudEvents conventions */
export const EVENT_ID_ATTRIBUTE = "cloudevents.event_id";

/** The fields of an event that its links read */
export interface LinkedEvent {
  /** The id of the event */
  readonly id: string;
  /** The time of the event, in milliseconds since the epoch. With no time, the consumer search reads the last 7 days. */
  readonly timeMs?: number | undefined;
  /** The W3C `traceparent` of the producer */
  readonly traceparent?: string | undefined;
}

/** The options of `eventTraceLinks` */
export interface EventLinkOptions {
  /** The time before the event in the range of the links, in milliseconds. Default: 5 minutes, for a clock skew. */
  readonly beforeMs?: number | undefined;
  /** The time after the event in the range of the links, in milliseconds. Default: 1 day, for a late consumer. */
  readonly afterMs?: number | undefined;
}

/** The links of one event */
export interface EventTraceLinks {
  /** The trace of the producer, with its span open. It is absent when the event has no valid `traceparent`. */
  readonly producer?: ViewLink;
  /** The search of the spans of the consumers of the event */
  readonly consumers: ViewLink;
}

const MINUTE_MS = 60 * 1000;
const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/;

/** A TraceQL string. The grammar has two escapes only: `\"` and `\\`. */
const traceqlString = (text: string): string => `"${text.replace(/["\\]/g, (ch) => `\\${ch}`)}"`;

/** This function gives the TraceQL query of the spans that name the event `id`. */
export const eventTraceql = (id: string): string => `{ span.${EVENT_ID_ATTRIBUTE} = ${traceqlString(id)} }`;

/** The trace id and the span id of a valid `traceparent` of version `00`, or undefined */
const idsOf = (traceparent: string | undefined): { trace: string; span: string } | undefined => {
  const match = traceparent === undefined ? null : TRACEPARENT.exec(traceparent);
  if (match === null || /^0+$/.test(match[1]!) || /^0+$/.test(match[2]!)) return undefined;
  return { trace: match[1]!, span: match[2]! };
};

/**
 * This function gives the links of an event to the trace of its producer and to the spans of its consumers. With a
 * time, each link has the absolute range from `beforeMs` before the event to `afterMs` after it. With no time, the
 * links have the range preset of 7 days.
 */
export const eventTraceLinks = (event: LinkedEvent, options: EventLinkOptions = {}): EventTraceLinks => {
  const range: ViewLink =
    event.timeMs === undefined || !Number.isFinite(event.timeMs)
      ? { range: "7d" }
      : { from: Math.floor(event.timeMs - (options.beforeMs ?? 5 * MINUTE_MS)), to: Math.ceil(event.timeMs + (options.afterMs ?? 24 * 60 * MINUTE_MS)) };
  const ids = idsOf(event.traceparent);
  return {
    ...(ids === undefined ? {} : { producer: { tab: "traces", ...range, trace: ids.trace, span: ids.span } }),
    consumers: { tab: "traces", ...range, saved: "traceql", traceql: eventTraceql(event.id) },
  };
};
