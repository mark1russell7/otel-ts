import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { context, propagation, SpanKind, SpanStatusCode, trace, type Attributes } from "@opentelemetry/api";
import {
  AlwaysOffSampler,
  AlwaysOnSampler,
  SimpleSpanProcessor,
  TracerProvider,
  type ReadableSpan,
  type Sampler,
  type SamplingResult,
} from "@opentelemetry/sdk-trace";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { AsyncContextManager } from "async-browser-context/opentelemetry";
import { contextValue, defineContextKeys, withContext } from "../../src/context.js";
import { ContextPropagator } from "../../src/context-propagator.js";
import { untrustedParentSampler } from "../../src/node-sampler.js";
import {
  ATTR_JUNCTION_LINK,
  ATTR_JUNCTION_ROLE,
  continueJunction,
  parseTraceparent,
  plannedIdGenerator,
  runInJunction,
  type Junction,
} from "../../src/spans.js";

defineContextKeys({ "junction.tenant": { cardinality: "low", propagate: "internal" } });

// The program under test makes its tracer provider with the planned id generator, and the capture keeps the spans
const capture = captureTelemetry({ sdk: "external" });
const provider = new TracerProvider({
  idGenerator: plannedIdGenerator(),
  spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })],
});
// A second provider with the default id generator of the SDK, for the fallback
const plainProvider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })] });
const tracer = () => trace.getTracer("junction-test");

beforeAll(() => {
  context.setGlobalContextManager(new AsyncContextManager().enable());
  propagation.setGlobalPropagator(new ContextPropagator());
  trace.setGlobalTracerProvider(provider);
});

afterAll(async () => {
  await provider.shutdown();
  await plainProvider.shutdown();
  trace.disable();
  propagation.disable();
  context.disable();
});

beforeEach(() => capture.reset());

const spans = () => capture.spans();
const named = (all: readonly ReadableSpan[], name: string): ReadableSpan => all.find((span) => span.name === name)!;
const linkIds = (span: ReadableSpan) =>
  span.links.map((link) => [link.context.traceId, link.context.spanId, link.attributes ?? {}] as [string, string, Attributes]);

/** A caller span "request" with a stub "call", and a callee root "work" that gets the junction as data */
async function callThroughJunction(continueOptions: Parameters<typeof continueJunction>[3] = {}): Promise<{ junction: Junction }> {
  let sent: Junction | undefined;
  await tracer().startActiveSpan("request", async (request) => {
    await runInJunction(
      "call",
      async (junction) => {
        // The junction is data: it crosses a process boundary as JSON
        sent = JSON.parse(JSON.stringify(junction)) as Junction;
        await context.with(trace.deleteSpan(context.active()), () =>
          continueJunction("work", sent, () => tracer().startActiveSpan("step", (step) => step.end()), continueOptions),
        );
      },
      { tracer: tracer(), kind: SpanKind.CLIENT, attributes: { "rpc.method": "build" } },
    );
    request.end();
  });
  return { junction: sent! };
}

describe("runInJunction and continueJunction", () => {
  it("make a stub in the trace of the caller, a root of a new trace with the planned ids, and links both ways", async () => {
    const { junction } = await callThroughJunction();
    const all = await spans();
    const request = named(all, "request");
    const stub = named(all, "call");
    const root = named(all, "work");
    const step = named(all, "step");

    // The stub is a child of the caller, in the trace of the caller
    expect(stub.parentSpanContext?.spanId).toBe(request.spanContext().spanId);
    expect(stub.spanContext().traceId).toBe(request.spanContext().traceId);
    expect(stub.kind).toBe(SpanKind.CLIENT);
    expect(stub.attributes).toEqual({ "rpc.method": "build", [ATTR_JUNCTION_ROLE]: "stub" });

    // The root starts a new trace with the ids that the caller planned before the call
    const planned = parseTraceparent(junction.root)!;
    expect(root.parentSpanContext).toBeUndefined();
    expect(root.spanContext().traceId).not.toBe(request.spanContext().traceId);
    expect([root.spanContext().traceId, root.spanContext().spanId]).toEqual([planned.traceId, planned.spanId]);
    expect(root.attributes).toEqual({ [ATTR_JUNCTION_ROLE]: "root" });

    // The forward link of the stub and the back link of the root name each other
    expect(linkIds(stub)).toEqual([[root.spanContext().traceId, root.spanContext().spanId, { [ATTR_JUNCTION_LINK]: "forward" }]]);
    expect(linkIds(root)).toEqual([[stub.spanContext().traceId, stub.spanContext().spanId, { [ATTR_JUNCTION_LINK]: "back" }]]);
    expect(junction.stub).toBe(`00-${stub.spanContext().traceId}-${stub.spanContext().spanId}-01`);

    // The work of the callee is in the new trace, and the planned ids went to the root only
    expect(step.spanContext().traceId).toBe(root.spanContext().traceId);
    expect(step.parentSpanContext?.spanId).toBe(root.spanContext().spanId);
    expect(step.spanContext().spanId).not.toBe(planned.spanId);
  });

  it("give each junction new planned ids", async () => {
    const first = await callThroughJunction();
    const second = await callThroughJunction();
    expect(parseTraceparent(first.junction.root)?.traceId).not.toBe(parseTraceparent(second.junction.root)?.traceId);
    const roots = (await spans()).filter((span) => span.name === "work");
    expect(new Set(roots.map((span) => span.spanContext().traceId)).size).toBe(2);
  });

  it("keep the stub active in the work of the caller, and the context keys in the work of the callee", async () => {
    const seen = await withContext({ "junction.tenant": "acme" }, () =>
      runInJunction(
        "call",
        async (junction) => {
          const active = trace.getActiveSpan()?.spanContext().spanId;
          await new Promise((resolve) => setTimeout(resolve, 1));
          const tenant = await continueJunction("work", junction, async () => {
            await new Promise((resolve) => setTimeout(resolve, 1));
            return contextValue("junction.tenant");
          });
          return { active, tenant };
        },
        { tracer: tracer() },
      ),
    );
    const stub = named(await spans(), "call");
    expect(seen.active).toBe(stub.spanContext().spanId);
    expect(seen.tenant).toBe("acme");
  });

  it("give a root with new ids and the back link only, when the tracer provider has another id generator", async () => {
    let junction: Junction | undefined;
    runInJunction("call", (sent) => {
      junction = sent;
      continueJunction("work", sent, () => undefined, { tracer: plainProvider.getTracer("plain") });
    }, { tracer: tracer() });
    const all = await spans();
    const stub = named(all, "call");
    const root = named(all, "work");
    expect(root.spanContext().traceId).not.toBe(parseTraceparent(junction!.root)?.traceId);
    expect(root.parentSpanContext).toBeUndefined();
    expect(linkIds(root)).toEqual([[stub.spanContext().traceId, stub.spanContext().spanId, { [ATTR_JUNCTION_LINK]: "back" }]]);
  });

  it("give a root with new ids and no back link with trust none, or with no junction", async () => {
    await callThroughJunction({ trust: "none" });
    continueJunction("no junction", undefined, () => undefined);
    continueJunction("bad junction", { root: "not a traceparent", stub: "abc" }, () => undefined);
    const all = await spans();
    const stub = named(all, "call");
    for (const name of ["work", "no junction", "bad junction"]) {
      const root = named(all, name);
      expect(root.parentSpanContext).toBeUndefined();
      expect(root.links).toEqual([]);
      expect(root.attributes).toEqual({ [ATTR_JUNCTION_ROLE]: "root" });
    }
    // The forward link of the stub names a trace that has no span
    expect(all.some((span) => span.spanContext().traceId === stub.links[0]?.context.traceId)).toBe(false);
    expect(() => continueJunction("x", undefined, () => undefined, { trust: "some" as "all" })).toThrow('The trust "some"');
  });

  it("give an error of the work the status ERROR on the stub and on the root, and pass the error through", async () => {
    await expect(
      runInJunction("call", (junction) => continueJunction("work", junction, () => Promise.reject(new Error("remote failure")))),
    ).rejects.toThrow("remote failure");
    expect(() =>
      runInJunction("sync call", () => {
        throw new Error("sync failure");
      }),
    ).toThrow("sync failure");
    const all = await spans();
    expect(all.map((span) => [span.name, span.status.code, span.status.message])).toEqual([
      ["work", SpanStatusCode.ERROR, "remote failure"],
      ["call", SpanStatusCode.ERROR, "remote failure"],
      ["sync call", SpanStatusCode.ERROR, "sync failure"],
    ]);
  });

  it("let the root sample as a new trace, apart from the stub", async () => {
    const off = new TracerProvider({ idGenerator: plannedIdGenerator(), sampler: new AlwaysOffSampler() });
    let rootSampled: boolean | undefined;
    let rootTrace: string | undefined;
    let junction: Junction | undefined;
    runInJunction("call", (sent) => {
      junction = sent;
      continueJunction("work", sent, () => {
        const ids = trace.getActiveSpan()!.spanContext();
        rootSampled = (ids.traceFlags & 1) === 1;
        rootTrace = ids.traceId;
      }, { tracer: off.getTracer("off") });
    }, { tracer: tracer() });
    // The stub is sampled, the root is not, and the root still has the planned trace id for its children
    expect(named(await spans(), "call").spanContext().traceFlags & 1).toBe(1);
    expect(rootSampled).toBe(false);
    expect(rootTrace).toBe(parseTraceparent(junction!.root)?.traceId);
    await off.shutdown();
  });
});

describe("the sampler of /node and a junction", () => {
  /** A sampler that records the trace id of each decision */
  function recording(): Sampler & { readonly seen: string[] } {
    const seen: string[] = [];
    return {
      seen,
      shouldSample(_context, traceId): SamplingResult {
        seen.push(traceId);
        return new AlwaysOnSampler().shouldSample();
      },
      toString: () => "Recording",
    };
  }

  it("decides on a new random id for the planned trace id of a caller that is not trusted, and on the planned id with trust all", () => {
    const inner = recording();
    const sampled = new TracerProvider({ idGenerator: plannedIdGenerator(), sampler: untrustedParentSampler(inner) });
    const junctions: Junction[] = [];
    runInJunction("call", (junction) => junctions.push(junction), { tracer: tracer() });
    runInJunction("call", (junction) => junctions.push(junction), { tracer: tracer() });
    continueJunction("default trust", junctions[0], () => undefined, { tracer: sampled.getTracer("s") });
    continueJunction("trust all", junctions[1], () => undefined, { tracer: sampled.getTracer("s"), trust: "all" });
    const [first, second] = junctions.map((junction) => parseTraceparent(junction.root)!.traceId);
    expect(inner.seen).toHaveLength(2);
    expect(inner.seen[0]).not.toBe(first);
    expect(inner.seen[1]).toBe(second);
    void sampled.shutdown();
  });
});
