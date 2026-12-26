import fc from "fast-check";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { context, SpanStatusCode, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { ERROR_KINDS, errorKind, errorType, failSpan, withErrorKind, type CommonErrorKind } from "../../src/error-kind.js";
import { errorRecord, errorRecordText, reportError } from "../../src/error-record.js";
import { diagnostics } from "../../src/log.js";
import { runInLinkedSpan, tracedFetch } from "../../src/spans.js";

/** An error with a code, as Node.js makes it */
const coded = (code: string, message = "x"): Error => Object.assign(new Error(message), { code });

describe("errorKind", () => {
  it("gives each common kind with its action, and the same error", () => {
    for (const [kind, action] of Object.entries(ERROR_KINDS)) {
      const error = new Error("x");
      expect(withErrorKind(error, kind as CommonErrorKind)).toBe(error);
      expect(errorKind(error)).toEqual({ kind, action });
    }
  });

  it("gives a kind of a library, and keeps it out of the keys and the JSON of the error", () => {
    const error = withErrorKind(new Error("x"), { kind: "read-only", action: "report" });
    expect(errorKind(error)).toEqual({ kind: "read-only", action: "report" });
    expect(Object.keys(error)).toEqual([]);
    expect(JSON.stringify(error)).toBe("{}");
  });

  it("reads the names and the codes of the platform", async () => {
    expect(errorKind(AbortSignal.abort().reason)).toEqual({ kind: "aborted", action: "stop" });
    expect(errorKind(new DOMException("late", "TimeoutError"))).toEqual({ kind: "timeout", action: "retry" });
    expect(errorKind(coded("ECONNREFUSED"))).toEqual({ kind: "unavailable", action: "retry" });
    expect(errorKind(coded("ENOSPC"))).toEqual({ kind: "exhausted", action: "report" });
    expect(errorKind(coded("E_OTHER"))).toBeUndefined();
    expect(errorKind(coded("constructor"))).toBeUndefined();
  });

  it.each([
    ["EADDRINUSE", "conflict", "stop"],
    ["EADDRNOTAVAIL", "unavailable", "retry"],
    ["UND_ERR_CLOSED", "unavailable", "retry"],
    ["UND_ERR_DESTROYED", "unavailable", "retry"],
    ["EDQUOT", "exhausted", "report"],
    ["ENFILE", "exhausted", "report"],
    ["ERR_WORKER_OUT_OF_MEMORY", "exhausted", "report"],
  ])("knows the code %s of a server, a full computer or a closed client", (code, kind, action) => {
    expect(errorKind(coded(code))).toEqual({ kind, action });
  });

  it("reads the error before its causes, and the kind of a library before the code of the platform", () => {
    const cause = withErrorKind(coded("ENOENT"), "corrupt");
    expect(errorKind(new TypeError("fetch failed", { cause }))).toEqual({ kind: "corrupt", action: "report" });
    expect(errorKind(withErrorKind(new Error("top", { cause }), "busy"))).toEqual({ kind: "busy", action: "retry" });
  });

  it("ends on a loop of causes, a getter that throws and a value that is not an error", () => {
    const loop = new Error("loop");
    loop.cause = loop;
    const hostile = { get name(): string { throw new Error("no"); }, get cause(): unknown { throw new Error("no"); } };
    for (const value of [loop, hostile, undefined, null, "text", 5]) expect(errorKind(value)).toBeUndefined();
  });

  it("refuses a kind that can hold data, and an action that it does not know", () => {
    for (const kind of ["User 5", "a/b", "", "a".repeat(41), "Busy", "a--b"]) {
      expect(() => withErrorKind(new Error("x"), { kind, action: "stop" }), kind).toThrow(TypeError);
    }
    expect(() => withErrorKind(new Error("x"), "read-only" as CommonErrorKind)).toThrow("common kind");
    expect(() => withErrorKind(new Error("x"), { kind: "full", action: "wait" as "stop" })).toThrow("action");
  });

  it("keeps a frozen error, with no kind", () => {
    const error = Object.freeze(new Error("x"));
    expect(withErrorKind(error, "busy")).toBe(error);
    expect(errorKind(error)).toBeUndefined();
  });
});

describe("errorType", () => {
  it("gives the kind, else the name of the class, else _OTHER", () => {
    expect(errorType(withErrorKind(new Error("x"), "busy"))).toBe("busy");
    expect(errorType(new RangeError("x"))).toBe("RangeError");
    expect(errorType("text")).toBe("_OTHER");
    expect(errorType(Object.assign(new Error("x"), { name: "no row for ada@example.com" }))).toBe("_OTHER");
  });

  it("never throws, and always gives a word with no space", () => {
    fc.assert(
      fc.property(fc.anything(), fc.string(), fc.string(), (value, name, code) => {
        for (const each of [value, { name, code }, { cause: { name, code } }]) expect(errorType(each)).toMatch(/^[\w$.-]{1,80}$/);
      }),
      { seed: 1222 },
    );
  });
});

describe("the kind on the signals", () => {
  const capture = captureTelemetry();
  let unregister: () => void = () => undefined;
  beforeAll(() => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    unregister = capture.register();
  });
  afterEach(async () => {
    await capture.reset();
  });
  afterAll(async () => {
    unregister();
    await capture.shutdown();
    context.disable();
  });

  it("is error.type of the span and of the log record of reportError, and it is in the record", async () => {
    const record = trace.getTracer("t").startActiveSpan("work", (span) => {
      const made = reportError(withErrorKind(new Error("the row of ada is locked"), "busy"));
      span.end();
      return made;
    });

    expect(record).toMatchObject({ kind: "busy", action: "retry" });
    const [span] = await capture.spans();
    const [log] = await capture.logRecords();
    expect(span?.attributes["error.type"]).toBe("busy");
    expect(log?.attributes["error.type"]).toBe("busy");
    expect(errorRecordText(record)).toContain("\nKind: busy\nAction: retry\n");
  });

  it("is error.type of the record of a diagnostic, and the name of the error with no kind", async () => {
    diagnostics("@example/cache").error("the read failed", coded("ETIMEDOUT"));
    diagnostics("@example/cache").error("the read failed", new RangeError("x"));
    expect((await capture.logRecords()).map((log) => log.attributes["error.type"])).toEqual(["timeout", "RangeError"]);
    expect(errorRecord(new RangeError("x"))).not.toHaveProperty("kind");
  });

  it("is on each failed span of the span helpers, for a throw and for a promise", async () => {
    const refused = new TypeError("fetch failed", { cause: coded("ECONNREFUSED") });
    expect(() => runInLinkedSpan("tick", [], () => { throw withErrorKind(new Error("x"), "invalid"); })).toThrow("x");
    await expect(runInLinkedSpan("job", [], () => Promise.reject(new RangeError("y")))).rejects.toThrow("y");
    await expect(tracedFetch("http://localhost:3000/a", undefined, { fetch: () => Promise.reject(refused) })).rejects.toThrow("fetch failed");

    const spans = await capture.spans();
    expect(spans.map((span) => [span.name, span.status.code, span.attributes["error.type"]])).toEqual([
      ["tick", SpanStatusCode.ERROR, "invalid"],
      ["job", SpanStatusCode.ERROR, "RangeError"],
      ["GET", SpanStatusCode.ERROR, "unavailable"],
    ]);
  });

  it("keeps an error.type that the work set before", async () => {
    trace.getTracer("t").startActiveSpan("work", (span) => {
      span.setAttribute("error.type", "queue_full");
      failSpan(span, new Error("x"));
      span.end();
    });
    const [span] = await capture.spans();
    expect(span?.attributes["error.type"]).toBe("queue_full");
    expect(span?.events.map((event) => event.name)).toEqual(["exception"]);
  });
});
