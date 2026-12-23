/**
 * The record of the active span during a CPU capture, so each sample of the profile can hold the span that it ran in.
 *
 * The Profiler of V8 tells the time of each sample, and not its span. This module records the time of each change of the
 * active span. The converter (`cpu-profile.ts`) then finds the span of a sample by the time of the sample.
 *
 * - `node:async_hooks` tells the start and the end of each callback and of each continuation of a promise. At a start,
 *   the active context of `@opentelemetry/api` is the one of that callback.
 * - In a callback, `context.with()` changes the active context. During the capture, the record wraps this function, and
 *   it puts the function back at the end.
 * - A span that is not sampled, a span of another process and a time with no callback give no link. A missing link is
 *   correct, and a wrong link is not.
 *
 * The hook costs time for each callback and each continuation of a promise, but only during a capture. Thus the option
 * `spans` of the collector is off by default.
 */
import { createHook } from "node:async_hooks";
import { context, isSpanContextValid, trace, TraceFlags, type Context } from "@opentelemetry/api";
import type { ProfileSpanLink, SpanTimeline } from "./cpu-profile.js";

/** A running record of the active span */
export interface SpanRecord {
  /**
   * Stop the record and give the timeline of a profile.
   *
   * @param startUs - the start of the profile on the monotonic clock, in microseconds, as `CpuProfile.startTime` has it.
   */
  stop(startUs: number): SpanTimeline;
}

/** The most changes of the active span that a record keeps. After them, the samples have no link. */
export const MAX_SPAN_CHANGES = 200_000;

/** The longest gap between two callbacks of one span that the record does not keep, in milliseconds. It is short against the sampling interval. */
const JOINED_GAP_MS = 0.1;

/** The most that the start of a profile can be outside the record, in microseconds. Past it, the two clocks are not the same clock. */
const CLOCK_SLACK_US = 1000;

/** This function gives the link of the active span of `active`: a sampled span of this process, or `undefined`. */
const linkOf = (active: Context): ProfileSpanLink | undefined => {
  try {
    const span = trace.getSpanContext(active);
    if (span === undefined || span.isRemote === true || (span.traceFlags & TraceFlags.SAMPLED) === 0 || !isSpanContextValid(span)) return undefined;
    return span;
  } catch {
    // An error in a hook of `node:async_hooks` ends the process, so a span that throws has no link.
    return undefined;
  }
};

/** Start a record of the active span of this process. One capture has one record, and the caller stops it. */
export function recordActiveSpans(): SpanRecord {
  const starts: number[] = [];
  const links: (ProfileSpanLink | undefined)[] = [];
  let current: ProfileSpanLink | undefined;
  let running = true;

  const mark = (link: ProfileSpanLink | undefined): void => {
    if (!running || link === current || (link !== undefined && current !== undefined && link.spanId === current.spanId && link.traceId === current.traceId)) return;
    if (starts.length >= MAX_SPAN_CHANGES) {
      // The record is full. The last entry has no span, so no later sample gets a wrong link.
      if (current !== undefined) links[links.length - 1] = undefined;
      current = undefined;
      return;
    }
    const now = performance.now();
    const last = starts.length - 1;
    const before = links[last - 1];
    // A callback of the same span directly after the last one: the short gap goes, so the record stays small.
    if (link !== undefined && current === undefined && last > 0 && before?.spanId === link.spanId && before.traceId === link.traceId && now - (starts[last] ?? 0) < JOINED_GAP_MS) {
      starts.pop();
      links.pop();
    } else {
      starts.push(now);
      links.push(link);
    }
    current = link;
  };

  const hook = createHook({
    before: () => mark(linkOf(context.active())),
    after: () => mark(undefined),
  });
  const own = Object.hasOwn(context, "with");
  const original = context.with;
  const wrapped: typeof context.with = (active, fn, thisArg, ...args) => {
    const outer = context.active();
    mark(linkOf(active));
    try {
      return Reflect.apply(original, context, [active, fn, thisArg, ...args]) as ReturnType<typeof fn>;
    } finally {
      mark(linkOf(outer));
    }
  };

  const originUs = Number(process.hrtime.bigint() / 1000n) - performance.now() * 1000;
  const recordUs = originUs + performance.now() * 1000;
  mark(linkOf(context.active()));
  context.with = wrapped;
  hook.enable();

  return {
    stop: (startUs) => {
      running = false;
      hook.disable();
      // Another library can wrap the function during the capture. Then its wrapper stays, and this one only passes the call on.
      if (context.with === wrapped) {
        if (own) context.with = original;
        else Reflect.deleteProperty(context, "with");
      }
      // The clock of the profile is the monotonic clock, and `performance.now()` is that clock from the start of the process.
      // On a system where V8 has another clock, the start of the profile is outside the record. Then no sample gets a link.
      const nowUs = originUs + performance.now() * 1000;
      if (!(startUs >= recordUs - CLOCK_SLACK_US && startUs <= nowUs + CLOCK_SLACK_US)) return { startsUs: [], links: [] };
      return { startsUs: starts.map((ms) => ms * 1000 + originUs - startUs), links };
    },
  };
}
