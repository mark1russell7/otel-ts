/**
 * The linked context of the entry `/context` (`src/linked-context.ts`): the values of a context with no copy of a map.
 * The property test compares it with the context of `@opentelemetry/api`, with a seed from rigor-generators.
 * The telemetry test gives a linked context to the SDK, and reads the spans and the records of the capture of rigor-testkit.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { ROOT_CONTEXT, context, createContextKey, trace, type Context } from "@opentelemetry/api";
import { logs } from "@opentelemetry/api-logs";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { seedOf } from "@mark1russell7/rigor-generators";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { linkedContext, MAX_CONTEXT_LINKS } from "../../src/context.js";

const keys = ["a", "b", "c", "d"].map((name) => createContextKey(name)) as [symbol, symbol, symbol, symbol];
const [a, b, c] = keys;

type Link = Context & { below?: Context; value?: unknown };

/** The values that the links hold, from the newest link down to the context that is no link */
function heldBy(from: Context): unknown[] {
  const held: unknown[] = [];
  for (let at = from as Link; at.below !== undefined; at = at.below as Link) held.push(at.value);
  return held;
}

describe("the linked context of /context", () => {
  it("has the values of the context below it, and adds a value with no change of that context", () => {
    const below = ROOT_CONTEXT.setValue(a, 1);
    const above = linkedContext(below).setValue(b, 2);
    expect([above.getValue(a), above.getValue(b), above.getValue(c)]).toEqual([1, 2, undefined]);
    expect(below.getValue(b)).toBeUndefined();
    expect(linkedContext(below).getValue(a)).toBe(1);
  });

  it("adds a value as one link to the same context, not as a copy", () => {
    const below = ROOT_CONTEXT.setValue(a, 1);
    const first = linkedContext(below).setValue(b, 2) as Link;
    const second = first.setValue(c, 3) as Link;
    expect(first.below).toBe(below);
    expect(second.below).toBe(first);
  });

  it("makes no second wrap of a linked context", () => {
    const base = linkedContext(ROOT_CONTEXT);
    expect(linkedContext(base)).toBe(base);
    const above = base.setValue(a, 1);
    expect(linkedContext(above)).toBe(above);
  });

  it("gives no value for a deleted key, also when the context below has one", () => {
    const below = ROOT_CONTEXT.setValue(a, 1);
    expect(linkedContext(below).deleteValue(a).getValue(a)).toBeUndefined();
    const above = linkedContext(below).setValue(b, 2).deleteValue(b);
    expect([above.getValue(a), above.getValue(b)]).toEqual([1, undefined]);
    expect(above.setValue(b, 3).getValue(b)).toBe(3);
  });

  it("drops the hidden values at the limit, so a loop does not keep its old rounds", () => {
    let looped = linkedContext(ROOT_CONTEXT);
    for (let round = 0; round <= MAX_CONTEXT_LINKS; round++) looped = looped.setValue(c, { round });
    expect(heldBy(looped)).toEqual([{ round: MAX_CONTEXT_LINKS }]);
  });

  it("frees the deleted keys at the limit, and keeps the deletion of a key that the context below has", () => {
    let looped = linkedContext(ROOT_CONTEXT.setValue(a, 1)).deleteValue(a);
    for (let round = 0; round < MAX_CONTEXT_LINKS * 4; round++) {
      const key = createContextKey(`round ${round}`);
      looped = looped.setValue(key, round).deleteValue(key);
      expect(looped.getValue(key)).toBeUndefined();
    }
    expect(looped.getValue(a)).toBeUndefined();
    expect(heldBy(looped).length).toBeLessThanOrEqual(MAX_CONTEXT_LINKS);
  });

  it("adds a value as one link also with more keys than the limit", () => {
    const many = Array.from({ length: MAX_CONTEXT_LINKS * 3 }, (_, index) => createContextKey(`many ${index}`));
    let filled = linkedContext(ROOT_CONTEXT);
    let drops = 0;
    for (let round = 0; round < 10; round++) {
      for (const [index, key] of many.entries()) {
        const next = filled.setValue(key, [round, index]) as Link;
        if (next.below !== filled && round + index > 0) drops++;
        filled = next;
      }
    }
    expect(many.map((key) => filled.getValue(key))).toEqual(many.map((_, index) => [9, index]));
    expect(heldBy(filled).length).toBeLessThanOrEqual(2 * many.length);
    expect(drops).toBeLessThanOrEqual((10 * many.length) / (MAX_CONTEXT_LINKS / 2));
  });

  it("knows the links of a second copy of the package, so two copies in one loop hold the limit too", async () => {
    vi.resetModules();
    const other = await import("../../src/context.js");
    expect(other.linkedContext).not.toBe(linkedContext);
    let looped: Context = ROOT_CONTEXT;
    for (let round = 0; round < MAX_CONTEXT_LINKS * 4; round++) looped = other.linkedContext(linkedContext(looped).setValue(a, round)).setValue(b, round);
    expect([looped.getValue(a), looped.getValue(b), looped.getValue(c)]).toEqual([MAX_CONTEXT_LINKS * 4 - 1, MAX_CONTEXT_LINKS * 4 - 1, undefined]);
    expect(heldBy(looped).length).toBeLessThanOrEqual(MAX_CONTEXT_LINKS);
  });

  it("gives the values of the API context after any sequence of changes, and each older context keeps its own", () => {
    const change = fc.record({ key: fc.constantFrom(...keys), value: fc.option(fc.integer(), { nil: undefined }) });
    fc.assert(
      fc.property(fc.array(change, { maxLength: MAX_CONTEXT_LINKS * 3, size: "max" }), (changes) => {
        const start = ROOT_CONTEXT.setValue(a, "root");
        const pairs: Array<readonly [Context, Context]> = [[start, linkedContext(start)]];
        for (const { key, value } of changes) {
          const [plain, linked] = pairs.at(-1)!;
          pairs.push(value === undefined ? [plain.deleteValue(key), linked.deleteValue(key)] : [plain.setValue(key, value), linked.setValue(key, value)]);
        }
        for (const [plain, linked] of pairs) {
          expect(keys.map((key) => linked.getValue(key))).toEqual(keys.map((key) => plain.getValue(key)));
          expect(heldBy(linked).length).toBeLessThanOrEqual(MAX_CONTEXT_LINKS);
        }
      }),
      { seed: seedOf("linked-context changes"), numRuns: 200 },
    );
  });
});

describe("the telemetry in a linked context", () => {
  const capture = captureTelemetry();
  let stop: () => void;
  beforeAll(() => {
    stop = capture.register();
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  });
  afterAll(async () => {
    stop();
    context.disable();
    await capture.shutdown();
  });

  it("gives its span to each span and record below it, also after an await and past the limit of the links", async () => {
    const tracer = trace.getTracer("test");
    const call = tracer.startSpan("call");
    let inner = trace.setSpan(linkedContext(context.active()), call);
    for (let round = 0; round < MAX_CONTEXT_LINKS * 2; round++) inner = inner.setValue(b, round);
    await context.with(inner, async () => {
      await Promise.resolve();
      tracer.startSpan("step").end();
      logs.getLogger("test").emit({ body: "done" });
    });
    call.end();

    const spans = await capture.spans();
    const of = (name: string) => spans.find((span) => span.name === name)!;
    expect(spans).toHaveLength(2);
    expect(of("step").parentSpanContext?.spanId).toBe(of("call").spanContext().spanId);
    expect(of("step").spanContext().traceId).toBe(of("call").spanContext().traceId);
    const records = await capture.logRecords();
    expect(records.map((record) => record.spanContext?.spanId)).toEqual([of("call").spanContext().spanId]);
  });
});
