/**
 * The tests of the telemetry of the views: the span and the duration point of each query, the span of each panel draw
 * and of each link open, and one error record with its trace for each failed read. The capture of the SDK stands in
 * for the SDK of the page.
 */
import { fakeClock } from "@mark1russell7/algebra/clock";
import { captureTelemetry, type OwnSdkTelemetryCapture } from "@mark1russell7/rigor-testkit/otel";
import { context, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SinkQuery } from "./model.ts";
import {
  ATTR_DROPPED,
  ATTR_LINK_FROM,
  ATTR_PAGE,
  ATTR_PANEL,
  DB_SYSTEM_NAME_VALUE_OTEL_SINK,
  METRIC_DB_CLIENT_OPERATION_DURATION,
  openTraceAction,
  startDraw,
  TELEMETRY_SCOPE,
  tracedQuery,
  userAction,
} from "./telemetry.ts";

const TRACE = "0af7651916cd43dd8448eb211c80319c";
const SPAN = "b7ad6b7169203331";

let capture: OwnSdkTelemetryCapture;
let unregister: () => void;
let manager: AsyncLocalStorageContextManager;

beforeEach(() => {
  // The page gives the context manager: in a browser, the browser context of otel-ts. Node.js uses AsyncLocalStorage.
  manager = new AsyncLocalStorageContextManager().enable();
  context.setGlobalContextManager(manager);
  capture = captureTelemetry();
  unregister = capture.register();
});

afterEach(async () => {
  unregister();
  await capture.shutdown();
  manager.disable();
  context.disable();
});

/** A page query that makes its own span, as a traced fetch of the page does */
const pageQuery =
  (answer: (route: string) => unknown): SinkQuery =>
  (route) =>
    trace.getTracer("page").startActiveSpan("GET", async (span) => {
      try {
        await Promise.resolve();
        return answer(route);
      } finally {
        span.end();
      }
    });

describe("the telemetry of a query", () => {
  it("gives each query a CLIENT span with the database names, the span of the page under it, and a duration point", async () => {
    const clock = fakeClock();
    const query = tracedQuery(async (route, params) => {
      await clock.advance(250);
      return pageQuery(() => ({ route, params }))(route, params);
    }, { clock });
    const answer = await trace.getTracer("test").startActiveSpan("click", async (span) => {
      try {
        return await query("logql", { query: '{service="checkout"}', limit: 5 });
      } finally {
        span.end();
      }
    });
    expect(answer).toEqual({ route: "logql", params: { query: '{service="checkout"}', limit: 5 } });
    const spans = await capture.spans();
    const click = spans.find((s) => s.name === "click");
    const sink = spans.find((s) => s.name === "sink logql");
    const page = spans.find((s) => s.name === "GET");
    expect(sink?.kind).toBe(SpanKind.CLIENT);
    expect(sink?.instrumentationScope.name).toBe(TELEMETRY_SCOPE);
    expect(sink?.attributes).toEqual({
      "db.system.name": DB_SYSTEM_NAME_VALUE_OTEL_SINK,
      "db.operation.name": "logql",
      "db.query.summary": "sink logql",
      "db.query.text": '{service="checkout"}',
    });
    expect(sink?.parentSpanContext?.spanId).toBe(click?.spanContext().spanId);
    expect(page?.parentSpanContext?.spanId).toBe(sink?.spanContext().spanId);
    expect(sink?.status.code).toBe(SpanStatusCode.UNSET);
    const points = (await capture.metricPoints()).filter((p) => p.name === METRIC_DB_CLIENT_OPERATION_DURATION);
    expect(points).toEqual([{ name: METRIC_DB_CLIENT_OPERATION_DURATION, attributes: { "db.system.name": "otel-sink", "db.operation.name": "logql" } }]);
    expect(await capture.logRecords()).toEqual([]);
  });

  it("gives a failed query its error type, an error record and one log record in the context of its span", async () => {
    const query = tracedQuery(pageQuery(() => {
      throw new TypeError("no network");
    }));
    await expect(query("services", {})).rejects.toThrow("no network");
    const sink = (await capture.spans()).find((s) => s.name === "sink services");
    expect(sink?.status).toEqual({ code: SpanStatusCode.ERROR, message: "no network" });
    expect(sink?.attributes["error.type"]).toBe("TypeError");
    expect(sink?.events.map((e) => e.name)).toEqual(["exception"]);
    const records = await capture.logRecords();
    expect(records).toHaveLength(1);
    expect(records[0]?.instrumentationScope.name).toBe(TELEMETRY_SCOPE);
    expect(records[0]?.severityText).toBe("ERROR");
    expect(records[0]?.spanContext?.traceId).toBe(sink?.spanContext().traceId);
    expect(records[0]?.spanContext?.spanId).toBe(sink?.spanContext().spanId);
    expect(records[0]?.attributes).toMatchObject({ "exception.type": "TypeError", "exception.message": "no network", "db.operation.name": "services" });
    const points = (await capture.metricPoints()).filter((p) => p.name === METRIC_DB_CLIENT_OPERATION_DURATION);
    expect(points.map((p) => p.attributes)).toEqual([{ "db.system.name": "otel-sink", "db.operation.name": "services", "error.type": "TypeError" }]);
  });

  it("gives the span, the log record and the metric one error type: the kind of the error", async () => {
    const query = tracedQuery(async () => {
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }) });
    });
    await expect(query("services", {})).rejects.toThrow("fetch failed");
    expect((await capture.spans()).map((s) => s.attributes["error.type"])).toEqual(["unavailable"]);
    expect((await capture.logRecords()).map((r) => r.attributes["error.type"])).toEqual(["unavailable"]);
    expect((await capture.metricPoints()).map((p) => p.attributes["error.type"])).toEqual(["unavailable"]);
  });

  it("also traces a page function that throws before its promise", async () => {
    const query = tracedQuery(() => {
      throw new RangeError("bad route");
    });
    await expect(query("trace", { id: TRACE })).rejects.toThrow("bad route");
    expect((await capture.spans()).find((s) => s.name === "sink trace")?.attributes["error.type"]).toBe("RangeError");
    expect(await capture.logRecords()).toHaveLength(1);
  });
});

describe("the telemetry of a panel draw", () => {
  it("makes each query of a draw a child of the span of the draw", async () => {
    const query = tracedQuery(pageQuery((route) => [route]));
    const draw = startDraw("services");
    await draw.run(async () => {
      await query("services", {});
      await query("names", {});
    });
    draw.end();
    draw.end();
    const spans = await capture.spans();
    const span = spans.find((s) => s.name === "draw services");
    expect(span?.attributes).toEqual({ [ATTR_PANEL]: "services" });
    for (const name of ["sink services", "sink names"]) expect(spans.find((s) => s.name === name)?.parentSpanContext?.spanId).toBe(span?.spanContext().spanId);
    expect(spans.filter((s) => s.name === "draw services")).toHaveLength(1);
  });

  it("gives one error record for a failed query and the failed draw of its panel", async () => {
    const query = tracedQuery(async () => {
      throw new Error("sink down");
    });
    const draw = startDraw("trace");
    await draw.run(() => query("trace", { id: TRACE })).catch((error: unknown) => draw.fail(error));
    draw.end();
    const span = (await capture.spans()).find((s) => s.name === "draw trace");
    expect(span?.status).toEqual({ code: SpanStatusCode.ERROR, message: "sink down" });
    expect(span?.attributes["error.type"]).toBe("Error");
    expect(await capture.logRecords()).toHaveLength(1);
  });

  it("gives an error record in the context of the draw for an answer that the panel cannot read", async () => {
    const draw = startDraw("flame graph", { page: "older" });
    draw.fail(new SyntaxError("not a flame graph"));
    draw.end();
    const span = (await capture.spans()).find((s) => s.name === "draw flame graph");
    expect(span?.attributes).toMatchObject({ [ATTR_PANEL]: "flame graph", [ATTR_PAGE]: "older", "error.type": "SyntaxError" });
    const records = await capture.logRecords();
    expect(records).toHaveLength(1);
    expect(records[0]?.spanContext?.spanId).toBe(span?.spanContext().spanId);
    expect(records[0]?.attributes).toMatchObject({ "exception.type": "SyntaxError", [ATTR_PANEL]: "flame graph" });
  });

  it("marks a draw whose data came too late as dropped, and ends it once", async () => {
    const draw = startDraw("logql");
    draw.drop();
    draw.end();
    draw.fail(new Error("late"));
    const spans = (await capture.spans()).filter((s) => s.name === "draw logql");
    expect(spans).toHaveLength(1);
    expect(spans[0]?.attributes[ATTR_DROPPED]).toBe(true);
    expect(spans[0]?.status.code).toBe(SpanStatusCode.UNSET);
    expect(await capture.logRecords()).toEqual([]);
  });
});

describe("the telemetry of a user action", () => {
  it("gives a link open its span, with a link to the span of the trace that it opens", async () => {
    openTraceAction("log", TRACE, SPAN);
    openTraceAction("span", TRACE, undefined);
    const spans = (await capture.spans()).filter((s) => s.name === "open trace");
    expect(spans.map((s) => s.attributes[ATTR_LINK_FROM])).toEqual(["log", "span"]);
    expect(spans[0]?.links.map((l) => [l.context.traceId, l.context.spanId])).toEqual([[TRACE, SPAN]]);
    // A link needs a span id: a trace id alone gives no link.
    expect(spans[1]?.links).toEqual([]);
  });

  it("records a user action in the active trace", async () => {
    trace.getTracer("test").startActiveSpan("page", (span) => {
      userAction("reload");
      span.end();
    });
    const spans = await capture.spans();
    expect(spans.find((s) => s.name === "reload")?.parentSpanContext?.spanId).toBe(spans.find((s) => s.name === "page")?.spanContext().spanId);
  });
});

describe("the views with no SDK", () => {
  it("give the answers and the errors of the page as they are", async () => {
    unregister();
    const query = tracedQuery(async (route) => (route === "services" ? ["api"] : Promise.reject(new Error("no"))));
    expect(await query("services", {})).toEqual(["api"]);
    await expect(query("names", {})).rejects.toThrow("no");
    const draw = startDraw("services");
    draw.fail(new Error("no"));
    draw.end();
    expect(await capture.spans()).toEqual([]);
    unregister = capture.register();
  });
});
