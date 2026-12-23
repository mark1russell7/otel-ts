import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { context, trace } from "@opentelemetry/api";
import { AsyncContextManager } from "async-browser-context/opentelemetry";
import { watchPageHealth, type PageTraceReader } from "../src/page-health.js";

const { given } = vi.hoisted(() => ({ given: [] as { readonly trace?: unknown }[] }));

// The live mark of the package, with a record of its options. The version of the lockfile can ignore the option `trace`.
vi.mock("page-lifecycle-tracker/live-mark", async (importOriginal) => {
  const actual = await importOriginal<typeof import("page-lifecycle-tracker/live-mark")>();
  return { ...actual, startLiveMark: (options: Parameters<typeof actual.startLiveMark>[0]) => (given.push(options as { trace?: unknown }), actual.startLiveMark(options)) };
});

const TRACE = "0af7651916cd43dd8448eb211c80319c";
const SPAN = "b7ad6b7169203331";

/** The function `trace` that the watch gives to the live mark */
const readerOf = (liveMark?: { readonly trace?: PageTraceReader }): PageTraceReader => {
  watchPageHealth({ send: () => {}, errors: false, ...(liveMark === undefined ? {} : { liveMark }) }).stop();
  return given.at(-1)?.trace as PageTraceReader;
};

beforeAll(() => {
  context.setGlobalContextManager(new AsyncContextManager().enable());
});

afterAll(() => {
  context.disable();
});

beforeEach(() => {
  given.length = 0;
});

describe("the trace of the live mark of the watch", () => {
  it("is the active span of OpenTelemetry, and no trace outside a span", () => {
    const read = readerOf();
    const within = (traceId: string) => context.with(trace.setSpan(context.active(), trace.wrapSpanContext({ traceId, spanId: SPAN, traceFlags: 1 })), read);

    expect(within(TRACE)).toEqual({ traceId: TRACE, spanId: SPAN });
    expect(within("0".repeat(32))).toBeUndefined();
    expect(read()).toBeUndefined();
  });

  it("is the function of the page, when the page makes its spans with no SDK", () => {
    const own = (): { traceId: string } => ({ traceId: TRACE });

    expect(readerOf({ trace: own })).toBe(own);
  });
});
