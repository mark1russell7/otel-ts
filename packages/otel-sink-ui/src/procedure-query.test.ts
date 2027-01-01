/**
 * The tests of the query over the procedures of a host: the name, the input and the body of each route. They also hold
 * the refusals of a host, the time limit and the trace of each call. The host is a function in place of the fetch.
 */
import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import { captureTelemetry, type OwnSdkTelemetryCapture } from "@mark1russell7/rigor-testkit/otel";
import { context, SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { NoteRequest } from "./chart-events.ts";
import { positionOf, problemOf } from "./model.ts";
import {
  ERROR_RECORD_MARK,
  noteCall,
  PAGE_PROCEDURES,
  procedureBody,
  procedureCall,
  procedureInput,
  procedureName,
  procedureNoteWrite,
  type ProcedureOptions,
  ProcedureProblem,
  procedureQuery,
  readRefusal,
  refusalText,
  splitErrorRecord,
  TIMEOUT_CODE,
  withErrorRecord,
} from "./procedure-query.ts";
import { TELEMETRY_SCOPE } from "./telemetry.ts";

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-0[01]$/;

interface Sent {
  readonly url: string;
  readonly method: string | undefined;
  readonly headers: Headers;
  readonly body: unknown;
}

/** A host that gives one answer to each call and keeps the calls */
const hostOf = (answer: (sent: Sent, init: RequestInit) => Response | Promise<Response>) => {
  const calls: Sent[] = [];
  const fetch: NonNullable<ProcedureOptions["fetch"]> = async (input, init = {}) => {
    const sent = { url: String(input), method: init.method, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) as unknown };
    calls.push(sent);
    return answer(sent, init);
  };
  return { calls, options: { base: "/api/", fetch } satisfies ProcedureOptions };
};

const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

const failureOf = async (call: Promise<unknown>): Promise<ProcedureProblem> => {
  const error = await call.then(() => undefined, (e: unknown) => e);
  if (!(error instanceof ProcedureProblem)) throw new Error(`no ProcedureProblem: ${String(error)}`);
  return error;
};

describe("the name and the input of a route", () => {
  it("gives each route a name with letters only", () => {
    expect(procedureName("chart-events")).toBe("chartEvents");
    expect(procedureName("logql")).toBe("logql");
    expect(procedureName("trace-shape/ratchet")).toBe("traceShapeRatchet");
    for (const [route, name] of Object.entries(PAGE_PROCEDURES)) {
      expect(procedureName(route)).toBe(name);
      expect(name).toMatch(/^[a-zA-Z]+$/);
    }
  });

  it("gives no name to a text that is not a route", () => {
    for (const text of ["../admin", "logs/../x", "a//b", "", "constructor/x", "toString", "x?y=1", "-a"]) expect(procedureName(text), text).toBeUndefined();
  });

  it("gives the types of the input, and keeps a text that is not a whole number", () => {
    expect(procedureInput("traces", { since: "17", limit: 5, service: "12", pages: "true", until: "now", step: " 60 " })).toEqual({ since: 17, limit: 5, service: "12", pages: true, until: "now", step: 60 });
  });

  it("makes the names of chart events a list, and leaves out an empty list", () => {
    expect(procedureInput("chart-events", { name: "deploy, note,", since: 1 })).toEqual({ names: ["deploy", "note"], since: 1 });
    expect(procedureInput("chart-events", { name: " , " })).toEqual({});
    expect(procedureInput("events", { name: "a,b" })).toEqual({ name: "a,b" });
  });

  it("gives the list of an answer as the body, and each other answer as it is", () => {
    expect(procedureBody("services", { services: ["a"] })).toEqual(["a"]);
    expect(procedureBody("services", ["a"])).toEqual(["a"]);
    expect(procedureBody("services", { services: "a" })).toEqual({ services: "a" });
    expect(procedureBody("traces", { traces: [] })).toEqual({ traces: [] });
    // The sink gives the profiles of a window as a list (GET /api/profiles)
    expect(procedureBody("profiles", { profiles: [{ type: "cpu" }] })).toEqual([{ type: "cpu" }]);
  });
});

describe("the message of a refusal", () => {
  it("holds the position of the fault, and gives it back", () => {
    const text = refusalText(["unexpected }", "no selector"], 14);
    expect(text).toBe("The sink refused the query: unexpected }; no selector [position 14]");
    expect(readRefusal(text)).toEqual({ problem: "The sink refused the query: unexpected }; no selector", position: 14 });
    expect(readRefusal(refusalText(["bad"]))).toEqual({ problem: "The sink refused the query: bad", position: undefined });
    expect(refusalText(["bad"], -1)).toBe(refusalText(["bad"]));
    expect(readRefusal("no answer [position 3]")).toBeUndefined();
  });

  it("holds one error record, and gives the message without it", () => {
    const text = withErrorRecord("broken", { type: "TypeError" });
    expect(splitErrorRecord(text)).toEqual({ message: "broken", record: { type: "TypeError" } });
    expect(withErrorRecord(text, { type: "Other" })).toBe(text);
    expect(splitErrorRecord(`broken${ERROR_RECORD_MARK}{oops`)).toEqual({ message: "broken" });
    expect(splitErrorRecord("plain")).toEqual({ message: "plain" });
  });
});

describe("a call with no SDK", () => {
  it("sends the input to the procedure, with the headers of the host and a new trace", async () => {
    let token = "a";
    const host = hostOf(() => json({ services: ["checkout"] }));
    const query = procedureQuery({ ...host.options, headers: () => ({ authorization: `Bearer ${token}` }) });
    expect(await query("services", { since: "5" })).toEqual(["checkout"]);
    token = "b";
    await query("services", {});
    expect(host.calls.map((c) => [c.url, c.method, c.body])).toEqual([["/api/sink/services", "POST", { since: 5 }], ["/api/sink/services", "POST", {}]]);
    expect(host.calls.map((c) => c.headers.get("authorization"))).toEqual(["Bearer a", "Bearer b"]);
    expect(host.calls[0]?.headers.get("content-type")).toBe("application/json");
    const traces = host.calls.map((c) => TRACEPARENT.exec(c.headers.get("traceparent") ?? "")?.[1]);
    expect(traces.every((id) => id !== undefined && !/^0+$/.test(id))).toBe(true);
    expect(new Set(traces).size).toBe(2);
  });

  it("gives more input of the host, another area and each answer", async () => {
    const seen: unknown[] = [];
    const host = hostOf(() => json({ logs: [1, 2] }));
    const query = procedureQuery({ ...host.options, area: "tele", more: (name) => ({ filter: name }), onAnswer: (name, answer) => seen.push([name, answer]) });
    expect(await query("logs", { limit: 2 })).toEqual([1, 2]);
    expect(host.calls[0]).toMatchObject({ url: "/api/tele/logs", body: { limit: 2, filter: "logs" } });
    expect(seen).toEqual([["logs", { logs: [1, 2] }]]);
  });

  it("calls an area with dots, and refuses each other path of an area", async () => {
    const host = hostOf(() => json({}));
    const call = procedureCall(host.options);
    await call("shop.orders", "list", {});
    expect(host.calls.map((c) => c.url)).toEqual(["/api/shop.orders/list"]);
    for (const area of ["", ".", "..", ".shop", "shop.", "shop..orders", "shop/orders", "shop.orders/..", "shop orders", "shop?x"]) {
      await expect(call(area, "list", {}), area).rejects.toThrow("is not the name of a procedure.");
    }
    expect(host.calls.length).toBe(1);
  });

  it("sends no request for a name that is not a procedure", async () => {
    const host = hostOf(() => json({}));
    await expect(procedureCall(host.options)("sink", "../x", {})).rejects.toThrow('"sink.../x" is not the name of a procedure.');
    await expect(procedureQuery(host.options)("../x" as "logs", {})).rejects.toThrow("is not a route of the sink");
    expect(host.calls).toEqual([]);
  });

  it("gives the problem and the position of a refused query to the views", async () => {
    const host = hostOf(() => json({ error: { code: "x", message: refusalText(["unexpected }"], 7) }, code: "INVALID" }, 400));
    const error = await failureOf(procedureQuery(host.options)("logql", { query: "{a}}" }));
    expect(problemOf(error)).toBe("The sink refused the query: unexpected }");
    expect(positionOf(error)).toBe(7);
    expect(error).toMatchObject({ code: "INVALID", procedure: "sink.logql" });
    expect(error.trace?.traceparent).toBe(host.calls[0]?.headers.get("traceparent"));
  });

  it("gives the error record of the host, with the trace of the call when the record has none", async () => {
    const own = "0af7651916cd43dd8448eb211c80319c";
    for (const [record, traceId] of [[{ type: "E" }, undefined], [{ type: "E", traceId: own }, own]] as const) {
      const host = hostOf(() => json({ message: withErrorRecord("The store is busy.", record) }, 500));
      const error = await failureOf(procedureQuery(host.options)("traces", {}));
      expect(error.message).toBe("The store is busy.");
      expect(error.record).toEqual({ type: "E", traceId: traceId ?? error.trace?.traceId });
    }
  });

  it("tells what to do for a login, an unknown procedure and the page of a proxy", async () => {
    const problem = async (response: Response): Promise<string> => (await failureOf(procedureQuery({ ...hostOf(() => response).options, host: "The site" })("traces", {}))).message;
    expect(await problem(json({ message: "no" }, 401))).toBe("The site did not accept the login of the page (HTTP 401). Load the page again.");
    expect(await problem(json({ message: "no" }, 404))).toBe('The site does not give the procedure "sink.traces" to this reader.');
    expect(await problem(new Response("<html>bad gateway</html>", { status: 502 }))).toBe("The site gave HTTP 502.");
    expect(await problem(new Response("busy", { status: 503 }))).toBe("busy");
    expect(await problem(new Response("<html>", { status: 200 }))).toBe("The answer of the site is not JSON.");
  });

  it("gives the words of the host for a refused right, and never the code in their place", async () => {
    const refused = async (response: Response): Promise<ProcedureProblem> => failureOf(procedureNoteWrite({ ...hostOf(() => response).options, host: "The site" })({ method: "DELETE", path: "/api/annotations/3" }));
    expect(await refused(json({ code: "FORBIDDEN", error: "Only the owner writes a note." }, 403))).toMatchObject({ message: "Only the owner writes a note.", code: "FORBIDDEN", procedure: "sink.deleteNote" });
    expect(await refused(json({ message: "Only the owner writes a note." }, 403))).toMatchObject({ message: "Only the owner writes a note.", code: "403" });
    // With no words of the host, the words of the status tell what to do. The page of a proxy is no message.
    const words = "The site did not accept the login of the page (HTTP 403). Load the page again.";
    expect(await refused(json({ code: "FORBIDDEN" }, 403))).toMatchObject({ message: words, code: "FORBIDDEN" });
    expect(await refused(new Response("<html>no</html>", { status: 403 }))).toMatchObject({ message: words, code: "403" });
    expect(await refused(json({ code: "BUSY" }, 503))).toMatchObject({ message: "The site gave HTTP 503.", code: "BUSY" });
  });

  it("ends a call with no answer and a call with a body that stops, at the time limit", async () => {
    const untilAbort = (init: RequestInit) => new Promise<never>((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason as Error)));
    const silent = hostOf((_, init) => untilAbort(init));
    const stalled = hostOf(
      (_, init) =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"traces":'));
              init.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
            },
          }),
        ),
    );
    for (const host of [silent, stalled]) {
      const error = await failureOf(procedureQuery({ ...host.options, timeoutMs: 20 })("traces", {}));
      expect(error).toMatchObject({ code: TIMEOUT_CODE, message: "The host gave no answer in 20 ms.", procedure: "sink.traces" });
    }
  });

  it("names a host that does not answer", async () => {
    const host = hostOf(() => Promise.reject(new TypeError("fetch failed")));
    const error = await failureOf(procedureQuery(host.options)("traces", {}));
    expect(error.message).toBe("The host does not answer: fetch failed");
    expect(error.code).toBeUndefined();
    expect(error.trace?.traceId).toMatch(/^[0-9a-f]{32}$/);
  });
});

/** The seeds of the properties: `SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["SEED"], [seedOf("the procedures of the views") | 0]);

describe.each(SEEDS)("the properties of the names, the notes and the refusals, seed %i", (seed) => {
  const runs = { seed, numRuns: 300 };
  const word = fc.stringMatching(/^[a-z]{1,8}$/);

  it("gives a name of letters only for each route of words with hyphens, and the same words", () => {
    fc.assert(
      fc.property(fc.array(word, { minLength: 1, maxLength: 4 }), (words) => {
        const name = procedureName(words.join("-"));
        return name !== undefined && /^[a-zA-Z]+$/.test(name) && name.toLowerCase() === words.join("");
      }),
      runs,
    );
  });

  it("gives no name for a route with a character that is not a small letter or a hyphen", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 12 }), (route) => {
        fc.pre(!Object.hasOwn(PAGE_PROCEDURES, route) && /[^a-z-]/.test(route));
        return procedureName(route) === undefined;
      }),
      runs,
    );
  });

  it("gives a call only for the paths of the notes, and keeps the id and the fields of the body", () => {
    const note = fc.record({ time: fc.nat(), timeEnd: fc.option(fc.nat(), { nil: null }), text: fc.string(), tags: fc.array(fc.string(), { maxLength: 3 }) });
    const path = fc.oneof(fc.constant("/api/annotations"), fc.integer({ min: 1, max: 2 ** 40 }).map((id) => `/api/annotations/${String(id)}`), fc.string());
    fc.assert(
      fc.property(fc.constantFrom("POST", "PUT", "DELETE", "GET"), path, note, (method, to, body) => {
        const id = /^\/api\/annotations\/([1-9]\d{0,15})$/.exec(to)?.[1];
        const fields = { timeMs: body.time, timeEndMs: body.timeEnd, text: body.text, tags: body.tags };
        const expected =
          to === "/api/annotations" && method === "POST"
            ? { name: "addNote", input: fields }
            : id !== undefined && method === "PUT"
              ? { name: "changeNote", input: { id: Number(id), ...fields } }
              : id !== undefined && method === "DELETE"
                ? { name: "deleteNote", input: { id: Number(id) } }
                : undefined;
        const request = { method, path: to, body } as unknown as NoteRequest;
        if (expected === undefined) expect(() => noteCall(request)).toThrow("is not a change of a note");
        else expect(noteCall(request)).toEqual(expected);
      }),
      runs,
    );
  });

  it("gives back the problems and the position of each refusal", () => {
    const problem = fc.string({ minLength: 1, maxLength: 40 }).filter((text) => text.trim() !== "");
    fc.assert(
      fc.property(fc.array(problem, { minLength: 1, maxLength: 3 }), fc.option(fc.nat({ max: 10_000 }), { nil: undefined }), (problems, position) => {
        expect(readRefusal(refusalText(problems, position))).toEqual({ problem: `The sink refused the query: ${problems.join("; ")}`, position });
      }),
      runs,
    );
  });
});

describe("a call with an SDK", () => {
  let capture: OwnSdkTelemetryCapture;
  let unregister: () => void;
  let manager: AsyncLocalStorageContextManager;

  beforeEach(() => {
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

  it("has a CLIENT span in the scope of the views, and sends the context of that span", async () => {
    const host = hostOf(() => json({ traces: [] }));
    await procedureQuery(host.options)("traces", {});
    const spans = await capture.spans();
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({ kind: SpanKind.CLIENT, instrumentationScope: { name: TELEMETRY_SCOPE }, attributes: { "http.request.method": "POST", "http.response.status_code": 200 } });
    const sent = TRACEPARENT.exec(host.calls[0]?.headers.get("traceparent") ?? "");
    expect([sent?.[1], sent?.[2]]).toEqual([spans[0]?.spanContext().traceId, spans[0]?.spanContext().spanId]);
  });

  it("gives a failed call the trace of its span, and the span the error", async () => {
    const host = hostOf(() => json({ message: "busy" }, 503));
    const error = await failureOf(procedureQuery(host.options)("traces", {}));
    const [span] = await capture.spans();
    expect(error.trace?.traceId).toBe(span?.spanContext().traceId);
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    expect(span?.attributes["error.type"]).toBe("503");
  });
});

describe("a change of a note", () => {
  const body = { time: 5, timeEnd: 9, text: "deploy", tags: ["a"] };

  it("goes to the procedure of its method", async () => {
    const host = hostOf(() => json({ id: 3 }));
    const write = procedureNoteWrite(host.options);
    expect(await write({ method: "POST", path: "/api/annotations", body })).toEqual({ id: 3 });
    await write({ method: "PUT", path: "/api/annotations/3", body });
    await write({ method: "DELETE", path: "/api/annotations/3" });
    const fields = { timeMs: 5, timeEndMs: 9, text: "deploy", tags: ["a"] };
    expect(host.calls.map((c) => [c.url, c.body])).toEqual([
      ["/api/sink/addNote", fields],
      ["/api/sink/changeNote", { id: 3, ...fields }],
      ["/api/sink/deleteNote", { id: 3 }],
    ]);
  });

  it("sends the trace of the write, with no SDK and with an SDK that has no context manager", async () => {
    const traceId = "0af7651916cd43dd8448eb211c80319c";
    const given = { traceparent: `00-${traceId}-b7ad6b7169203331-01` };
    const host = hostOf(() => json({ message: "no" }, 403));
    const remove = { method: "DELETE", path: "/api/annotations/3" } as const;
    const sent = (): (string | undefined)[] => TRACEPARENT.exec(host.calls.at(-1)?.headers.get("traceparent") ?? "")?.slice(1) ?? [];
    expect((await failureOf(procedureNoteWrite(host.options)(remove, given))).trace?.traceId).toBe(traceId);
    expect(sent()[0]).toBe(traceId);
    const capture = captureTelemetry();
    const unregister = capture.register();
    try {
      await failureOf(procedureNoteWrite(host.options)(remove, given));
      const [span] = await capture.spans();
      expect([span?.spanContext().traceId, span?.parentSpanContext?.spanId]).toEqual([traceId, "b7ad6b7169203331"]);
      expect(sent()).toEqual([traceId, span?.spanContext().spanId]);
    } finally {
      unregister();
      await capture.shutdown();
    }
    // A text of another form gives a new trace.
    await failureOf(procedureNoteWrite(host.options)(remove, { traceparent: "x" }));
    expect(sent()).toHaveLength(2);
  });

  it("refuses each other request", () => {
    expect(() => noteCall({ method: "DELETE", path: "/api/annotations" })).toThrow(ProcedureProblem);
    expect(() => noteCall({ method: "DELETE", path: "/api/annotations/0" })).toThrow(ProcedureProblem);
    expect(() => noteCall({ method: "POST", path: "/api/annotations/3", body })).toThrow(ProcedureProblem);
    expect(() => noteCall({ method: "DELETE", path: "/api/annotations/3/../4" })).toThrow(ProcedureProblem);
  });
});
