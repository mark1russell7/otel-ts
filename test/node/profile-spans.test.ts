/**
 * The span of each sample of a CPU profile: the record of the active span during a capture, and the links that the
 * converter gives to the samples.
 */
import { setImmediate as nextTurn, setTimeout as sleep } from "node:timers/promises";
import { context, ROOT_CONTEXT, trace, TraceFlags, type SpanContext } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spanAt, type ProfileSpanLink, type SpanTimeline } from "../../src/cpu-profile.js";
import { captureCpuProfile, cpuProfileToOtlp, startNodeProfiles, type CpuProfile } from "../../src/node-profile.js";
import type { ProfilesExport } from "../../src/otlp-json.js";
import { MAX_SPAN_CHANGES, recordActiveSpans } from "../../src/profile-spans.js";

const spanOf = (digit: string, facts: Partial<SpanContext> = {}): SpanContext => ({ traceId: digit.repeat(32), spanId: digit.repeat(16), traceFlags: TraceFlags.SAMPLED, ...facts });
const A = spanOf("a");
const B = spanOf("b");

/** This function runs `fn` with the span `span` active, as `startActiveSpan()` of a tracer does. */
const within = <T>(span: SpanContext, fn: () => T): T => context.with(trace.setSpanContext(ROOT_CONTEXT, span), fn);

const manager = new AsyncLocalStorageContextManager();
beforeAll(() => {
  expect(context.setGlobalContextManager(manager.enable())).toBe(true);
});
afterAll(() => context.disable());

const burn = (ms: number): number => {
  const end = performance.now() + ms;
  let sum = 0;
  while (performance.now() < end) sum += Math.sqrt(sum + 1);
  return sum;
};
// Each function has a name of its own, so a sample tells which work it ran.
function workOfA(ms: number): number {
  return burn(ms) + 1;
}
function workOfB(ms: number): number {
  return burn(ms) + 2;
}
function workOfNone(ms: number): number {
  return burn(ms) + 3;
}

/** This function gives the span ids of the samples whose stack has the function `name`, with the count of each. */
const spansOfFunction = (body: ProfilesExport, name: string): Map<string, number> => {
  const { stackTable = [], locationTable = [], functionTable = [], stringTable = [], linkTable = [] } = body.dictionary ?? {};
  const counts = new Map<string, number>();
  for (const sample of body.resourceProfiles?.[0]?.scopeProfiles?.[0]?.profiles?.[0]?.samples ?? []) {
    const names = (stackTable[sample.stackIndex ?? 0]?.locationIndices ?? []).flatMap((index) => (locationTable[index]?.lines ?? []).map((line) => stringTable[functionTable[line.functionIndex ?? 0]?.nameStrindex ?? 0]));
    if (!names.includes(name)) continue;
    const span = linkTable[sample.linkIndex ?? 0]?.spanId ?? "none";
    counts.set(span, (counts.get(span) ?? 0) + (sample.values?.length ?? 0));
  }
  return counts;
};

describe("spanAt", () => {
  it("gives the entry that holds the time, as a read of each entry does", () => {
    const link = (index: number): ProfileSpanLink | undefined => (index % 3 === 0 ? undefined : { traceId: `t${index}`, spanId: `s${index}` });
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 50 }), { maxLength: 30 }), fc.integer({ min: -5, max: 55 }), (times, at) => {
        const startsUs = times.toSorted((a, b) => a - b);
        const timeline: SpanTimeline = { startsUs, links: startsUs.map((_, index) => link(index)) };
        const last = startsUs.findLastIndex((start) => start <= at);
        expect(spanAt(timeline, at)).toEqual(last < 0 ? undefined : link(last));
      }),
      { seed: seedOf("otel-ts span at a time"), numRuns: 300 },
    );
  });
});

describe("cpuProfileToOtlp with the active spans", () => {
  const frame = (functionName: string) => ({ functionName, url: "file:///app/a.js", lineNumber: 0, columnNumber: 0 });
  const profile: CpuProfile = {
    nodes: [
      { id: 1, callFrame: frame("(root)"), children: [2] },
      { id: 2, callFrame: frame("work") },
    ],
    startTime: 1000,
    endTime: 1400,
    samples: [2, 2, 2, 2],
    timeDeltas: [50, 100, 100, 100],
  };
  const options = { startTimeMs: 10, intervalUs: 100 };

  it("gives one sample for each span of a stack, with the link of the span", () => {
    const body = cpuProfileToOtlp(profile, { ...options, spans: { startsUs: [0, 100, 200, 300], links: [A, B, undefined, A] } });
    expect(body.dictionary?.linkTable).toEqual([{}, { traceId: A.traceId, spanId: A.spanId }, { traceId: B.traceId, spanId: B.spanId }]);
    const samples = body.resourceProfiles?.[0]?.scopeProfiles?.[0]?.profiles?.[0]?.samples;
    expect(samples).toEqual([
      { stackIndex: 1, linkIndex: 1, values: ["100000", "100000"], timestampsUnixNano: ["10050000", "10350000"] },
      { stackIndex: 1, linkIndex: 2, values: ["100000"], timestampsUnixNano: ["10150000"] },
      { stackIndex: 1, values: ["100000"], timestampsUnixNano: ["10250000"] },
    ]);
  });

  it("gives no link without the option", () => {
    const body = cpuProfileToOtlp(profile, options);
    expect(body.dictionary?.linkTable).toEqual([{}]);
    expect(body.resourceProfiles?.[0]?.scopeProfiles?.[0]?.profiles?.[0]?.samples?.[0]).not.toHaveProperty("linkIndex");
  });
});

describe("a capture with the option spans", () => {
  it("gives the samples of each span their id, over awaits and timers of spans that run at the same time", async () => {
    const abort = new AbortController();
    const capturing = captureCpuProfile({ durationMs: 60_000, intervalUs: 500, spans: true, signal: abort.signal });
    // The capture starts after some turns: each span starts in it.
    await sleep(50);
    const request = async (work: (ms: number) => number): Promise<void> => {
      for (let i = 0; i < 12; i++) {
        work(4);
        await nextTurn();
        work(4);
        await Promise.resolve();
        await sleep(1);
      }
    };
    await Promise.all([within(A, () => request(workOfA)), within(B, () => request(workOfB)), request(workOfNone)]);
    abort.abort();
    const { profile, ...facts } = await capturing;
    const body = cpuProfileToOtlp(profile, facts);

    for (const [name, own] of [["workOfA", A.spanId], ["workOfB", B.spanId], ["workOfNone", "none"]] as const) {
      const spans = spansOfFunction(body, name);
      const all = [...spans.values()].reduce((sum, count) => sum + count, 0);
      expect(all, `${name} has samples`).toBeGreaterThan(20);
      // V8 takes the time of a sample shortly after the sample, so a sample at the edge of a callback can miss its span.
      expect((spans.get(own) ?? 0) / all, `${name}: ${JSON.stringify([...spans])}`).toBeGreaterThan(0.95);
    }
  });

  it("goes through startNodeProfiles, and is off by default", async () => {
    const sent: ProfilesExport[] = [];
    const run = async (spans: boolean | undefined): Promise<void> => {
      const profiles = startNodeProfiles({ intervalUs: 500, windowMs: 60_000, send: async (body) => void sent.push(body), env: {}, ...(spans === undefined ? {} : { spans }) });
      await sleep(50);
      within(A, () => workOfA(50));
      await profiles?.stop();
    };
    await run(true);
    await run(undefined);
    expect([...spansOfFunction(sent[0] ?? {}, "workOfA").keys()]).toContain(A.spanId);
    expect([...spansOfFunction(sent[1] ?? {}, "workOfA").keys()]).toEqual(["none"]);
  });
});

describe("recordActiveSpans", () => {
  const nowUs = (): number => Number(process.hrtime.bigint() / 1000n);

  it("follows nested spans, and gives no link for a span that is not sampled, a remote span or a broken span", () => {
    const record = recordActiveSpans();
    const start = nowUs();
    within(A, () => {
      within(B, () => burn(1));
      within(spanOf("c", { traceFlags: TraceFlags.NONE }), () => burn(1));
      within(spanOf("d", { isRemote: true }), () => burn(1));
      within(spanOf("0"), () => burn(1));
      context.with(trace.setSpan(ROOT_CONTEXT, { spanContext: () => { throw new Error("broken"); } } as never), () => burn(1));
    });
    const { links, startsUs } = record.stop(start);
    expect(links.map((link) => link?.spanId[0] ?? "-").join("")).toBe("aba-a-a-a-a-");
    expect(startsUs).toEqual(startsUs.toSorted((a, b) => a - b));
  });

  it("puts context.with back, also after an error in the function, and gives the result of the function", () => {
    const before = Object.getOwnPropertyDescriptor(context, "with");
    const record = recordActiveSpans();
    expect(within(A, () => 7)).toBe(7);
    expect(() => within(A, () => { throw new RangeError("own error"); })).toThrow(RangeError);
    record.stop(nowUs());
    expect(Object.getOwnPropertyDescriptor(context, "with")).toEqual(before);
    expect(within(A, () => trace.getSpanContext(context.active())?.spanId)).toBe(A.spanId);
  });

  it("joins the callbacks of one span with a short gap, and stops at the limit of its size with no wrong link", async () => {
    const joined = recordActiveSpans();
    const start = nowUs();
    await within(A, async () => {
      for (let i = 0; i < 5_000; i++) await Promise.resolve();
    });
    expect(joined.stop(start).links.length).toBeLessThan(500);

    const full = recordActiveSpans();
    const fullStart = nowUs();
    for (let i = 0; i < MAX_SPAN_CHANGES; i++) within(i % 2 === 0 ? A : B, () => undefined);
    const { links } = full.stop(fullStart);
    expect(links.length).toBe(MAX_SPAN_CHANGES);
    expect(links.at(-1)).toBeUndefined();
  });

  it("gives no span for a profile of another clock", () => {
    const record = recordActiveSpans();
    within(A, () => burn(1));
    expect(record.stop(5)).toEqual({ startsUs: [], links: [] });
  });
});
