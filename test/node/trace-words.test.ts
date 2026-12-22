/** The trace words of a text log line (the entry `/trace-words`): the ids of the active span at the end of the line */
import { context, ROOT_CONTEXT, trace, TraceFlags } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { traceWords, withTraceWords } from "../../src/trace-words.js";

const TRACE = "0af7651916cd43dd8448eb211c80319c";
const SPAN = "b7ad6b7169203331";
const WORDS = ` trace_id=${TRACE} span_id=${SPAN}`;
const within = (traceId: string, spanId: string) => trace.setSpanContext(ROOT_CONTEXT, { traceId, spanId, traceFlags: TraceFlags.NONE });

describe("the trace words of a log line", () => {
  beforeAll(() => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  });
  afterAll(() => context.disable());

  it("are the ids of the active span, also of a span that is not sampled", () => {
    expect(context.with(within(TRACE, SPAN), () => traceWords())).toBe(WORDS);
    expect(traceWords(within(TRACE, SPAN))).toBe(WORDS);
  });

  it("are the empty text with no span and with ids that are not valid", () => {
    expect(traceWords()).toBe("");
    expect(traceWords(within("0".repeat(32), SPAN))).toBe("");
    expect(traceWords(within(TRACE, "0".repeat(16)))).toBe("");
  });

  it("go at the end of each line in a span, after an await too, and a line with no span does not change", async () => {
    const lines: [string, string | undefined][] = [];
    const log = withTraceWords((line: string, level?: string) => lines.push([line, level]));
    log("start");
    await context.with(within(TRACE, SPAN), async () => {
      log("before", "warn");
      await Promise.resolve();
      log("after");
    });
    log("end");
    expect(lines).toEqual([["start", undefined], [`before${WORDS}`, "warn"], [`after${WORDS}`, undefined], ["end", undefined]]);
  });
});
