import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { context, isSpanContextValid, SeverityNumber, SpanStatusCode, trace } from "@opentelemetry/api";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { AsyncContextManager } from "async-browser-context/opentelemetry";
import { DIAGNOSTIC_SEVERITY, diagnostics, type DiagnosticLevel } from "../../src/log.js";
import { runInLinkedSpan } from "../../src/spans.js";

// A library makes its logger when its module loads, before the program registers a provider
const early = diagnostics("@example/early");
const noProvider = { enabled: early.enabled("error") };
early.warn("before the provider");

const capture = captureTelemetry();
let unregister: () => void = () => undefined;

beforeAll(() => {
  context.setGlobalContextManager(new AsyncContextManager().enable());
  unregister = capture.register();
});

afterAll(async () => {
  unregister();
  await capture.shutdown();
  context.disable();
});

/** The log records of the capture, then an empty capture */
async function take() {
  const records = await capture.logRecords();
  await capture.reset();
  return records;
}

describe("diagnostics", () => {
  it("emits one record for each level, with its severity, its body, its facts and its scope", async () => {
    const log = diagnostics("@example/cache", { version: "1.2.0" });
    for (const level of ["debug", "info", "warn"] as const) log[level](`the ${level} message`, { entries: 3, full: true });

    const records = await take();
    expect(records.map((record) => [record.severityNumber, record.severityText, record.body, record.attributes])).toEqual(
      (["debug", "info", "warn"] as const).map((level) => [DIAGNOSTIC_SEVERITY[level].number, DIAGNOSTIC_SEVERITY[level].text, `the ${level} message`, { entries: 3, full: true }]),
    );
    expect(records.every((record) => record.instrumentationScope.name === "@example/cache" && record.instrumentationScope.version === "1.2.0")).toBe(true);
  });

  it("holds the severity numbers of OpenTelemetry", () => {
    expect(Object.fromEntries(Object.entries(DIAGNOSTIC_SEVERITY).map(([level, severity]) => [level, severity.number]))).toEqual({
      debug: SeverityNumber.DEBUG,
      info: SeverityNumber.INFO,
      warn: SeverityNumber.WARN,
      error: SeverityNumber.ERROR,
    } satisfies Record<DiagnosticLevel, SeverityNumber>);
  });

  it("puts the trace id and the span id of the active span on the record, also after an await", async () => {
    const log = diagnostics("@example/cache");
    const ids = await trace.getTracer("test").startActiveSpan("refresh", async (span) => {
      await null;
      log.info("the refresh started");
      span.end();
      return span.spanContext();
    });

    const [record] = await take();
    expect(isSpanContextValid(ids)).toBe(true);
    expect(record?.spanContext).toMatchObject({ traceId: ids.traceId, spanId: ids.spanId });
  });

  it("gives a record outside each span a span of its own, with the option withoutSpan", async () => {
    const log = diagnostics("@example/timer", { withoutSpan: (emit) => runInLinkedSpan("timer.log", [], emit) });
    log.info("the timer started");
    const made = log.error("the timer failed", new TypeError("no file"));

    const spans = (await capture.spans()).filter((span) => span.name === "timer.log");
    const records = await take();
    expect(records.map((record) => record.body)).toEqual(["the timer started", "the timer failed"]);
    expect(records.map((record) => record.spanContext?.spanId)).toEqual(spans.map((span) => span.spanContext().spanId));
    expect(new Set(records.map((record) => record.spanContext?.traceId)).size).toBe(2);
    expect(made.traceId).toBe(records[1]?.spanContext?.traceId);
  });

  it("keeps the active span with the option withoutSpan, and starts no span for a record that goes nowhere", async () => {
    let starts = 0;
    const withoutSpan = <T>(emit: () => T): T => {
      starts += 1;
      return emit();
    };
    const log = diagnostics("@example/timer", { withoutSpan });
    const ids = trace.getTracer("test").startActiveSpan("refresh", (span) => {
      log.warn("in a span");
      span.end();
      return span.spanContext();
    });
    const [record] = await take();
    expect(record?.spanContext).toMatchObject({ traceId: ids.traceId, spanId: ids.spanId });
    diagnostics("@example/off", { withoutSpan, provider: { getLogger: () => ({ emit: () => undefined, enabled: () => false }) } }).info("nowhere");
    expect(starts).toBe(0);
    log.info("no span");
    expect(starts).toBe(1);
    await take();
  });

  it("sends the records of a logger made before the provider to the provider", async () => {
    expect(noProvider.enabled).toBe(false);
    early.info("after the provider");

    const records = await take();
    expect(records.map((record) => [record.instrumentationScope.name, record.body])).toEqual([["@example/early", "after the provider"]]);
  });

  it("gives an error record of the cause, and does not mark the active span as failed", async () => {
    const log = diagnostics("@example/cache");
    const cause = Object.assign(new TypeError("the key is not a string"), { code: "E_KEY" });
    const { made, span } = trace.getTracer("test").startActiveSpan("refresh", (active) => {
      const result = { made: log.error("the refresh failed", cause, { key: "users" }), span: active };
      active.end();
      return result;
    });

    const [ended] = (await capture.spans()).filter((each) => each.spanContext().spanId === span.spanContext().spanId);
    const [record] = await take();
    expect(ended?.status.code).toBe(SpanStatusCode.UNSET);
    expect(record?.severityNumber).toBe(SeverityNumber.ERROR);
    expect(record?.body).toBe("the refresh failed");
    expect(record?.attributes).toMatchObject({
      "exception.type": "TypeError",
      "exception.message": "the key is not a string",
      "otel_ts.error.code": "E_KEY",
      "otel_ts.error.record.id": made.id,
      key: "users",
    });
    expect(made).toMatchObject({ name: "TypeError", traceId: span.spanContext().traceId });
  });

  it("gives an error record of the message when there is no cause", async () => {
    const made = diagnostics("@example/cache").error("the cache is gone");

    const [record] = await take();
    expect(record?.attributes).toMatchObject({ "exception.message": "the cache is gone", "otel_ts.error.record.id": made.id });
  });

  it("removes a secret from the message and from each text fact", async () => {
    const token = "ghp_" + "d".repeat(36);
    const log = diagnostics("@example/cache");
    log.warn(`the token ${token} expires`, { header: `token ${token}` });
    log.error(`the token ${token} failed`, new Error(`bad token ${token}`), { header: token });

    const text = JSON.stringify((await take()).map((record) => [record.body, record.attributes]));
    expect(text).not.toContain(token);
    expect(text).toContain("the token");
  });

  it("tells if the provider takes the records of a level", () => {
    const log = diagnostics("@example/cache");
    expect((["debug", "info", "warn", "error"] as const).map((level) => log.enabled(level))).toEqual([true, true, true, true]);
  });

  it("emits to the provider of the option provider, and not to the global provider", async () => {
    const emitted: unknown[] = [];
    const provider = { getLogger: () => ({ emit: (record: unknown) => emitted.push(record), enabled: () => true }) };
    const log = diagnostics("@example/own", { provider });
    log.info("to the own provider");
    log.error("a failure", new Error("broken"));

    expect(emitted).toMatchObject([
      { severityText: "INFO", body: "to the own provider" },
      { severityText: "ERROR", body: "a failure", attributes: { "exception.message": "broken" } },
    ]);
    expect(await take()).toEqual([]);
  });
});
