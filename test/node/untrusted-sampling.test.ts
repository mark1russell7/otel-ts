/**
 * A caller that is not trusted cannot force sampling: with trust "trace", the samplers of `/node` and `/node/context`
 * do not follow the sampled flag of the caller. They decide with their own ratio, and the trace id stays.
 *
 * The draws of the samplers come from `Math.random`. Each test gives it a seeded generator, so a run gives the same
 * counts each time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { context, trace, TraceFlags } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { mulberry32, seedOf } from "@mark1russell7/rigor-generators";
import { captureTelemetry, type TelemetryCapture } from "@mark1russell7/rigor-testkit/otel";
import { incomingContext, type IncomingTrust } from "../../src/context.js";
import { runInIncomingSpan } from "../../src/incoming-span.js";
import { startNodeContext } from "../../src/node-context.js";
import { startNodeTelemetry } from "../../src/node.js";

const REQUESTS = 100;
const RATIO = 0.2;
/** The interval of the count of sampled requests: the mean 20 of 100 requests at the ratio 0.2, with 4 standard deviations of 4 on each side */
const INTERVAL = [4, 36] as const;
const SPAN_ID = "b7ad6b7169203331";

const hex = (n: number): string => n.toString(16).padStart(32, "0");
/** Trace ids that spread over the whole space, as the ids of an SDK do */
const spreadIds = (): string[] => {
  const next = mulberry32(seedOf("caller ids"));
  return Array.from({ length: REQUESTS }, () => Array.from({ length: 4 }, () => Math.floor(next() * 2 ** 32).toString(16).padStart(8, "0")).join(""));
};
/** Trace ids that a ratio sampler over the trace id takes at each ratio above zero: a caller can choose them */
const chosenIds = (): string[] => Array.from({ length: REQUESTS }, (_, i) => hex(i + 1));

const headers = (traceId: string, flags: "00" | "01") => ({ traceparent: `00-${traceId}-${SPAN_ID}-${flags}` });

let stop: (() => Promise<void>) | undefined;

beforeEach(() => {
  vi.spyOn(Math, "random").mockImplementation(mulberry32(seedOf("the draws of the sampler")));
});

afterEach(async () => {
  await stop?.();
  stop = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** Start `/node` with export on, to a capture. The sampler of the SDK reads its variables from `process.env`. */
function startExport(sampler: string | undefined, arg?: number | string): TelemetryCapture {
  vi.stubEnv("OTEL_TRACES_SAMPLER", sampler);
  vi.stubEnv("OTEL_TRACES_SAMPLER_ARG", arg === undefined ? "" : String(arg));
  const capture = captureTelemetry({ sdk: "external" });
  const telemetry = startNodeTelemetry({
    enabled: true,
    env: { OTEL_LOGS_EXPORTER: "none" },
    traceExporter: capture.spanExporter,
    metricReaders: [],
    stopOnSignals: false,
  });
  stop = () => telemetry.shutdown();
  return capture;
}

/** Serve one request for each trace id, each with a child span, and give the finished spans */
async function serve(capture: TelemetryCapture, traceIds: readonly string[], flags: "00" | "01", trust?: IncomingTrust) {
  for (const traceId of traceIds) {
    runInIncomingSpan("request", headers(traceId, flags), () => trace.getTracer("t").startSpan("work").end(), trust === undefined ? {} : { trust });
  }
  return capture.spans();
}

describe("a caller that is not trusted, on /node with export on", () => {
  it.each([
    ["spread trace ids", spreadIds()],
    ["trace ids that the caller chose", chosenIds()],
  ])("cannot force sampling with the flag 01: %s", async (_label, traceIds) => {
    const spans = await serve(startExport("parentbased_traceidratio", RATIO), traceIds, "01");
    const requests = spans.filter((span) => span.name === "request");

    expect(requests.length).toBeGreaterThanOrEqual(INTERVAL[0]);
    expect(requests.length).toBeLessThanOrEqual(INTERVAL[1]);
    // Each sampled request keeps the trace id and the parent of its caller, and its child is in the same decision
    for (const span of requests) {
      expect(traceIds).toContain(span.spanContext().traceId);
      expect(span.parentSpanContext?.spanId).toBe(SPAN_ID);
    }
    const work = spans.filter((span) => span.name === "work");
    expect(work.map((span) => span.spanContext().traceId)).toEqual(requests.map((span) => span.spanContext().traceId));
  });

  it("gets the ratio of the service also with a sampler that is not parent-based", async () => {
    const spans = await serve(startExport("traceidratio", RATIO), chosenIds(), "01");
    const count = spans.filter((span) => span.name === "request").length;

    expect(count).toBeGreaterThanOrEqual(INTERVAL[0]);
    expect(count).toBeLessThanOrEqual(INTERVAL[1]);
  });

  it("cannot stop the sampling with the flag 00", async () => {
    const spans = await serve(startExport("parentbased_always_on"), spreadIds(), "00");

    expect(spans.filter((span) => span.name === "request")).toHaveLength(REQUESTS);
  });

  it("gets no span from a service that samples no new trace", async () => {
    expect(await serve(startExport("parentbased_always_off"), spreadIds(), "01")).toHaveLength(0);
  });

  it("gets one decision for all spans that start from the context of one request", async () => {
    const capture = startExport("parentbased_traceidratio", 0.5);
    const tracer = trace.getTracer("t");
    const decisions = chosenIds().map((traceId) =>
      context.with(incomingContext(headers(traceId, "01")), () =>
        new Set(["a", "b", "c", "d"].map((name) => tracer.startSpan(name).spanContext().traceFlags & TraceFlags.SAMPLED)),
      ),
    );

    expect(decisions.filter((flags) => flags.size !== 1)).toEqual([]);
    expect(new Set(decisions.flatMap((flags) => [...flags]))).toEqual(new Set([0, 1]));
    expect((await capture.spans()).length % 4).toBe(0);
  });

  it.each([
    ["01", REQUESTS],
    ["00", 0],
  ] as const)("leaves a trusted caller as before: the flag %s gives %i sampled requests", async (flags, sampled) => {
    const spans = await serve(startExport("parentbased_traceidratio", RATIO), spreadIds(), flags, "all");

    expect(spans.filter((span) => span.name === "request")).toHaveLength(sampled);
  });
});

// The entry /node gives the SDK a sampler, so the SDK does not read the variables. These rows are those of the NodeSDK.
describe("the sampler of /node from the variables of the SDK", () => {
  it.each([
    [undefined, undefined, [true, true, false]],
    ["always_on", undefined, [true, true, true]],
    ["always_off", undefined, [false, false, false]],
    ["traceidratio", 0, [false, false, false]],
    ["parentbased_always_on", undefined, [true, true, false]],
    ["parentbased_always_off", undefined, [false, true, false]],
    ["parentbased_traceidratio", 0, [false, true, false]],
    ["parentbased_traceidratio", "2", [true, true, false]],
    ["a_name_that_is_not_known", undefined, [true, true, false]],
  ])("OTEL_TRACES_SAMPLER %s with the argument %s", async (sampler, arg, expected) => {
    startExport(sampler, arg);
    const sampled = (flags: number): boolean => (flags & TraceFlags.SAMPLED) === TraceFlags.SAMPLED;
    const root = trace.getTracer("t").startSpan("root", { root: true }).spanContext().traceFlags;
    const trusted = (["01", "00"] as const).map((flags) =>
      runInIncomingSpan("trusted", headers(hex(1), flags), () => trace.getActiveSpan()!.spanContext().traceFlags, { trust: "all" }),
    );

    expect([root, ...trusted].map(sampled)).toEqual(expected);
  });
});

describe("a caller that is not trusted, on /node/context", () => {
  it("gets the ratio of the service, which samples each new trace, also with the flag 00", async () => {
    const exporter = new InMemorySpanExporter();
    const telemetry = startNodeContext({ spanProcessors: [new SimpleSpanProcessor({ exporter })], env: {} });
    const untrusted = runInIncomingSpan("untrusted", headers(hex(1), "00"), () => trace.getActiveSpan()?.spanContext());
    const trusted = runInIncomingSpan("trusted", headers(hex(2), "00"), () => trace.getActiveSpan()?.spanContext(), { trust: "all" });
    stop = () => telemetry.shutdown();

    expect(untrusted).toMatchObject({ traceId: hex(1), traceFlags: TraceFlags.SAMPLED });
    expect(trusted).toMatchObject({ traceId: hex(2), traceFlags: TraceFlags.NONE });
  });
});
