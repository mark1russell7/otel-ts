import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { context, propagation, SpanKind, SpanStatusCode, trace, type SpanContext } from "@opentelemetry/api";
import { isTracingSuppressed } from "@opentelemetry/core";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { AsyncContextManager } from "async-browser-context/opentelemetry";
import { contextValue, defineContextKeys, withContext, withInternalCall } from "../../src/context.js";
import { ContextPropagator } from "../../src/context-propagator.js";
import { captureLink, parseTraceparent, redactedUrl, runInLinkedSpan, tracedFetch } from "../../src/spans.js";

defineContextKeys({ "spans.tenant": { cardinality: "low", propagate: "internal" } });

const TRACE_ID = "0af7651916cd43dd8448eb211c80319c";
const SPAN_ID = "b7ad6b7169203331";
const TRACEPARENT = `00-${TRACE_ID}-${SPAN_ID}-01`;

const capture = captureTelemetry();
let unregister: () => void = () => undefined;
const tracer = () => trace.getTracer("spans-test");

beforeAll(() => {
  context.setGlobalContextManager(new AsyncContextManager().enable());
  propagation.setGlobalPropagator(new ContextPropagator());
  unregister = capture.register();
});

afterAll(async () => {
  unregister();
  await capture.shutdown();
  propagation.disable();
  context.disable();
});

beforeEach(() => capture.reset());

/** The finished spans of the capture */
const spans = () => capture.spans();

describe("parseTraceparent", () => {
  it("reads a valid traceparent as a remote span context", () => {
    expect(parseTraceparent(TRACEPARENT)).toEqual({ traceId: TRACE_ID, spanId: SPAN_ID, traceFlags: 1, isRemote: true });
    // A later version can add fields after the flags
    expect(parseTraceparent(`01-${TRACE_ID}-${SPAN_ID}-00-more`)?.traceFlags).toBe(0);
  });

  it.each([
    ["not a traceparent", "abc"],
    ["version ff", `ff-${TRACE_ID}-${SPAN_ID}-01`],
    ["version 00 with more fields", `${TRACEPARENT}-more`],
    ["a trace id of zeros", `00-${"0".repeat(32)}-${SPAN_ID}-01`],
    ["a span id of zeros", `00-${TRACE_ID}-${"0".repeat(16)}-01`],
    ["upper case", TRACEPARENT.toUpperCase()],
  ])("refuses %s", (_label, value) => {
    expect(parseTraceparent(value)).toBeUndefined();
  });
});

describe("captureLink", () => {
  it("gives the traceparent of the active span, and undefined with no span", () => {
    expect(captureLink()).toBeUndefined();
    const seen = tracer().startActiveSpan("enqueue", (span) => {
      span.end();
      return { link: captureLink(), ids: span.spanContext() };
    });
    expect(seen.link).toBe(`00-${seen.ids.traceId}-${seen.ids.spanId}-01`);
    expect(parseTraceparent(seen.link!)).toMatchObject({ traceId: seen.ids.traceId, spanId: seen.ids.spanId });
  });
});

describe("runInLinkedSpan", () => {
  it("starts a new trace with a link to each valid cause, and keeps the context keys", async () => {
    const other: SpanContext = { traceId: "1".repeat(32), spanId: "2".repeat(16), traceFlags: 1 };
    const seen = await tracer().startActiveSpan("request", (request) =>
      withContext({ "spans.tenant": "acme" }, async () => {
        const result = await runInLinkedSpan(
          "process jobs",
          [captureLink(), undefined, "not a traceparent", null, { context: other, attributes: { "job.index": 2 } }],
          async () => {
            await new Promise((resolve) => setTimeout(resolve, 1));
            return { active: trace.getActiveSpan()?.spanContext(), tenant: contextValue("spans.tenant") };
          },
          { tracer: tracer(), kind: SpanKind.CONSUMER, attributes: { "messaging.operation.type": "process" } },
        );
        request.end();
        return { ...result, request: request.spanContext() };
      }),
    );

    const job = (await spans()).find((span) => span.name === "process jobs")!;
    expect(job.kind).toBe(SpanKind.CONSUMER);
    expect(job.parentSpanContext).toBeUndefined();
    expect(job.spanContext().traceId).not.toBe(seen.request.traceId);
    expect(job.attributes).toEqual({ "messaging.operation.type": "process" });
    expect(job.links.map((link) => [link.context.traceId, link.context.spanId, link.attributes ?? {}])).toEqual([
      [seen.request.traceId, seen.request.spanId, {}],
      [other.traceId, other.spanId, { "job.index": 2 }],
    ]);
    // The span is active in the work, also after an await, and the context keys stay
    expect(seen.active?.spanId).toBe(job.spanContext().spanId);
    expect(seen.tenant).toBe("acme");
  });

  it("is a child of the active span with root false", async () => {
    tracer().startActiveSpan("receive", (receive) => {
      runInLinkedSpan("process batch", [TRACEPARENT], () => undefined, { tracer: tracer(), root: false });
      receive.end();
    });
    const all = await spans();
    const receive = all.find((span) => span.name === "receive")!;
    const batch = all.find((span) => span.name === "process batch")!;
    expect(batch.parentSpanContext?.spanId).toBe(receive.spanContext().spanId);
    expect(batch.kind).toBe(SpanKind.INTERNAL);
    expect(batch.links.map((link) => link.context.spanId)).toEqual([SPAN_ID]);
  });

  it("gives an error of the work the status ERROR, ends the span and passes the error through", async () => {
    expect(() =>
      runInLinkedSpan("sync", [], () => {
        throw new Error("sync failure");
      }, { tracer: tracer() }),
    ).toThrow("sync failure");
    await expect(runInLinkedSpan("async", [], () => Promise.reject(new Error("async failure")), { tracer: tracer() })).rejects.toThrow(
      "async failure",
    );
    const all = await spans();
    expect(all.map((span) => [span.name, span.status.code, span.status.message])).toEqual([
      ["sync", SpanStatusCode.ERROR, "sync failure"],
      ["async", SpanStatusCode.ERROR, "async failure"],
    ]);
  });
});

describe("redactedUrl", () => {
  it("hides the user, the password and the value of each secret query key", () => {
    expect(redactedUrl(new URL("https://user:pw@api.example.com/a?api_key=1&q=two&Signature=s&page=3&x-goog-signature=g#top"))).toBe(
      "https://REDACTED:REDACTED@api.example.com/a?api_key=REDACTED&q=two&Signature=REDACTED&page=3&x-goog-signature=REDACTED#top",
    );
    expect(redactedUrl(new URL("http://localhost:4328/v1/traces?limit=5"))).toBe("http://localhost:4328/v1/traces?limit=5");
    // A malformed escape in a key does not throw
    expect(redactedUrl(new URL("https://example.com/?%E0%A4%A=1&token=t"))).toBe("https://example.com/?%E0%A4%A=1&token=REDACTED");
  });
});

/** A fetch that keeps the headers and the suppress mark of each call, and answers with `status` */
function recordingFetch(status = 200) {
  const calls: { url: string; headers: Headers; suppressed: boolean }[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({
      url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      headers: new Headers(init?.headers),
      suppressed: isTracingSuppressed(context.active()),
    });
    return new Response(null, { status });
  };
  return { calls, fetch };
}

describe("tracedFetch", () => {
  it("runs a loopback call in a CLIENT span with the HTTP names, and sends its traceparent", async () => {
    const { calls, fetch } = recordingFetch();
    const response = await tracedFetch("http://127.0.0.1:4328/v1/traces?token=t", { method: "post", headers: { "x-a": "1" } }, {
      fetch,
      tracer: tracer(),
    });

    expect(response.status).toBe(200);
    const [span] = await spans();
    expect(span?.name).toBe("POST");
    expect(span?.kind).toBe(SpanKind.CLIENT);
    expect(span?.attributes).toEqual({
      "http.request.method": "POST",
      "server.address": "127.0.0.1",
      "server.port": 4328,
      "url.full": "http://127.0.0.1:4328/v1/traces?token=REDACTED",
      "http.response.status_code": 200,
    });
    expect(span?.status.code).toBe(SpanStatusCode.UNSET);
    expect(calls[0]?.headers.get("x-a")).toBe("1");
    expect(calls[0]?.headers.get("traceparent")).toBe(`00-${span?.spanContext().traceId}-${span?.spanContext().spanId}-01`);
    // The instrumentations of fetch and undici make no second CLIENT span
    expect(calls[0]?.suppressed).toBe(true);
    // The suppress key is the key of @opentelemetry/core, and the active context after the call has no mark
    expect(isTracingSuppressed(context.active())).toBe(false);
  });

  it("sends no trace header to a host that propagateTo does not permit, and permits a listed host", async () => {
    const { calls, fetch } = recordingFetch();
    await tracedFetch("https://third.example.com/a", undefined, { fetch, tracer: tracer() });
    await tracedFetch(new URL("https://api.example.com/b"), undefined, { fetch, tracer: tracer(), propagateTo: ["api.example.com"] });
    await tracedFetch("https://other.example.com/c", undefined, { fetch, tracer: tracer(), propagateTo: [/\/c$/] });
    await tracedFetch("https://other.example.com/d", undefined, { fetch, tracer: tracer(), propagateTo: (url) => url.pathname === "/x" });

    expect(calls.map((call) => call.headers.has("traceparent"))).toEqual([false, true, true, false]);
    expect((await spans()).map((span) => [span.name, span.attributes["server.port"]])).toEqual([
      ["GET", 443],
      ["GET", 443],
      ["GET", 443],
      ["GET", 443],
    ]);
  });

  it("sends the baggage of the defined keys on an internal call only", async () => {
    const { calls, fetch } = recordingFetch();
    await withContext({ "spans.tenant": "acme" }, async () => {
      await tracedFetch("http://localhost:3000/a", undefined, { fetch, tracer: tracer() });
      await withInternalCall(() => tracedFetch("http://localhost:3000/b", undefined, { fetch, tracer: tracer() }));
    });
    expect(calls.map((call) => call.headers.get("baggage"))).toEqual([null, "spans.tenant=acme"]);
  });

  it("keeps the headers and the method of a Request, and marks an unknown method", async () => {
    const { calls, fetch } = recordingFetch();
    await tracedFetch(new Request("http://localhost:3000/cache", { method: "PURGE", headers: { "x-b": "2" } }), undefined, {
      fetch,
      tracer: tracer(),
    });
    const [span] = await spans();
    expect(span?.name).toBe("HTTP");
    expect(span?.attributes["http.request.method"]).toBe("_OTHER");
    expect(span?.attributes["http.request.method_original"]).toBe("PURGE");
    expect(calls[0]?.headers.get("x-b")).toBe("2");
    expect(calls[0]?.headers.has("traceparent")).toBe(true);
  });

  it("gives a status of 400 or more and an error of the fetch the status ERROR and error.type", async () => {
    const failing = recordingFetch(503);
    const response = await tracedFetch("http://localhost:3000/a", undefined, { fetch: failing.fetch, tracer: tracer() });
    expect(response.status).toBe(503);

    const broken = async (): Promise<Response> => {
      throw new TypeError("fetch failed");
    };
    await expect(tracedFetch("http://localhost:3000/b", undefined, { fetch: broken, tracer: tracer() })).rejects.toThrow("fetch failed");

    const [status, thrown] = await spans();
    expect([status?.status.code, status?.attributes["error.type"], status?.attributes["http.response.status_code"]]).toEqual([
      SpanStatusCode.ERROR,
      "503",
      503,
    ]);
    expect([thrown?.status.code, thrown?.status.message, thrown?.attributes["error.type"]]).toEqual([
      SpanStatusCode.ERROR,
      "fetch failed",
      "TypeError",
    ]);
    expect(thrown?.events.map((event) => event.name)).toEqual(["exception"]);
  });

  it("is a child of the active span", async () => {
    const { fetch } = recordingFetch();
    await tracer().startActiveSpan("parent", async (parent) => {
      await tracedFetch("http://localhost:3000/a", undefined, { fetch, tracer: tracer() });
      parent.end();
    });
    const all = await spans();
    const parent = all.find((span) => span.name === "parent")!;
    const call = all.find((span) => span.name === "GET")!;
    expect(call.parentSpanContext?.spanId).toBe(parent.spanContext().spanId);
  });
});
