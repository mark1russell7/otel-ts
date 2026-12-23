import { runInJunction, continueJunction, type Junction } from "@mark1russell7/otel-ts/spans";
import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { stitchWindowOf } from "./api.ts";
import { logs, spanId, traceId, traces, type SpanSpec } from "./fixtures.test-util.ts";
import { junctionQuery, STITCH_MAX_DEPTH, STITCH_MAX_JUNCTIONS, STITCH_MAX_TRACES, stitchedTrace, stitchWindowProblems, type JunctionView, type StitchedAnswer } from "./junctions.ts";
import { logRows, spanRows, type SpanRow } from "./otlp.ts";
import { QUERY_ROUTES } from "./routes.ts";
import { openStore, type Store } from "./store.ts";

const T0 = 1_700_000_000_000;

const stores: Store[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const storeOf = (spans: readonly SpanSpec[]): Store => {
  const store = openStore(":memory:");
  stores.push(store);
  store.insert({ spans: spanRows(traces(spans)) });
  return store;
};

const FORWARD = { "junction.link": "forward" };
const BACK = { "junction.link": "back" };

/** The two spans of a junction: the stub `stub` in trace `from` under the span `parent`, and the root `root` of trace `to` */
const junction = (from: number, parent: number, stub: number, to: number, root: number, sides: "both" | "forward" | "back" = "both", service = "worker"): SpanSpec[] => [
  { trace: from, span: stub, parent, name: "start build", startMs: T0 + stub, durationMs: 1, kind: 4, bare: true, ...(sides === "back" ? {} : { links: [{ trace: to, span: root, attributes: FORWARD }] }) },
  { trace: to, span: root, name: "build", startMs: T0 + stub + 5, durationMs: 100, service, kind: 5, bare: true, ...(sides === "forward" ? {} : { links: [{ trace: from, span: stub, attributes: BACK }] }) },
];

const top = (n: number): SpanSpec => ({ trace: n, span: n * 100, startMs: T0, durationMs: 50 });

const short = (junctions: readonly JunctionView[]): string[] => junctions.map((j) => `${Number(`0x${j.from.spanId}`)}>${Number(`0x${j.to.spanId}`)} ${j.shape} ${j.sides} ${j.state}`);
const idsOf = (answer: StitchedAnswer): [number, number][] => answer.traces.map((t) => [Number(`0x${t.traceId}`), t.depth]);

describe("stitchedTrace", () => {
  it("gives a trace with each trace under it, whichever side wrote the link", () => {
    const db = storeOf([
      top(1),
      ...junction(1, 100, 101, 2, 200, "both"),
      ...junction(1, 100, 102, 3, 300, "forward"),
      ...junction(2, 200, 201, 4, 400, "back"),
      { trace: 4, span: 401, parent: 400, startMs: T0 + 300, durationMs: 5, service: "worker" },
      // No junction joins this trace to the others.
      top(9),
    ]).db;
    const answer = stitchedTrace(db, { traceId: traceId(1) });
    expect(idsOf(answer)).toEqual([[1, 0], [2, 1], [3, 1], [4, 2]]);
    expect(short(answer.junctions)).toEqual(["101>200 junction both open", "102>300 junction forward open", "201>400 junction back open"]);
    expect(answer.traces[3]!.spans.map((span) => span.spanId)).toEqual([spanId(400), spanId(401)]);
    expect(answer.callers).toEqual([]);
    expect(answer.truncated).toBe(false);
    // From below, the caller is the way up.
    const below = stitchedTrace(db, { traceId: traceId(4).toUpperCase() });
    expect(idsOf(below)).toEqual([[4, 0]]);
    expect(short(below.callers)).toEqual(["201>400 junction back open"]);
  });

  it("reads a plain link of a root span as a call, and not the link of an inner span or a link in one trace", () => {
    const db = storeOf([
      top(1),
      { trace: 2, span: 200, startMs: T0 + 1, durationMs: 5, links: [{ trace: 1, span: 100 }] },
      top(3),
      { trace: 3, span: 301, parent: 300, startMs: T0 + 1, durationMs: 5, links: [{ trace: 1, span: 100 }, { trace: 3, span: 300 }] },
      { trace: 1, span: 101, startMs: T0 + 2, durationMs: 5, links: [{ trace: 1, span: 100 }] },
    ]).db;
    const answer = stitchedTrace(db, { traceId: traceId(1) });
    expect(short(answer.junctions)).toEqual(["100>200 link back open"]);
    expect(idsOf(answer)).toEqual([[1, 0], [2, 1]]);
  });

  it("ends a loop of junctions, and tells the second way to a trace", () => {
    const db = storeOf([
      top(1),
      ...junction(1, 100, 101, 2, 200),
      ...junction(1, 100, 102, 2, 200, "forward").slice(0, 1),
      { ...junction(2, 200, 201, 1, 100, "forward")[0]! },
    ]).db;
    const answer = stitchedTrace(db, { traceId: traceId(1) });
    expect(idsOf(answer)).toEqual([[1, 0], [2, 1]]);
    expect(short(answer.junctions)).toEqual(["101>200 junction both open", "102>200 junction forward repeat", "201>100 junction forward repeat"]);
  });

  it("gives a missing trace as missing, and drops the plan of a root that took new ids", () => {
    const db = storeOf([
      top(1),
      ...junction(1, 100, 101, 2, 200, "forward").slice(0, 1),
      // The root has new ids: the forward link names trace 3, and the back link comes from trace 4.
      ...junction(1, 100, 102, 3, 300, "forward").slice(0, 1),
      ...junction(1, 100, 102, 4, 400, "back").slice(1),
    ]).db;
    expect(short(stitchedTrace(db, { traceId: traceId(1) }).junctions)).toEqual(["101>200 junction forward missing", "102>400 junction back open"]);
  });

  it("shows a junction to a trace that the reader does not see as closed, and cuts the hidden spans and logs", () => {
    const store = storeOf([
      top(1),
      ...junction(1, 100, 101, 2, 200, "both", "secret"),
      ...junction(1, 100, 102, 3, 300),
      { trace: 3, span: 301, parent: 300, startMs: T0 + 200, durationMs: 1, service: "secret" },
      // A hidden stub in a visible trace: the reader does not know of the call.
      { ...junction(3, 300, 302, 4, 400)[0]!, service: "secret" },
      { ...junction(3, 300, 302, 4, 400)[1]! },
    ]);
    store.insert({ logs: [...logRows(logs([{ timeMs: T0, severity: 9, body: "seen", trace: 3 }], "worker")), ...logRows(logs([{ timeMs: T0, severity: 9, body: "hidden", trace: 3 }], "secret"))] });
    const answer = stitchedTrace(store.db, { traceId: traceId(1), hidden: ["secret"] });
    expect(short(answer.junctions)).toEqual(["101>200 junction both closed", "102>300 junction both open"]);
    expect(idsOf(answer)).toEqual([[1, 0], [3, 1]]);
    expect(answer.traces[1]!.spans.map((span) => span.spanId)).toEqual([spanId(300)]);
    expect(answer.traces[1]!.truncated).toBe(false);
    expect(answer.traces[1]!.logs.map((log) => log.body)).toEqual(["seen"]);
    // A hidden trace is the same as an absent one.
    const absent = { traces: [], junctions: [], callers: [], truncated: false };
    expect(stitchedTrace(store.db, { traceId: traceId(2), hidden: ["secret"] })).toEqual(absent);
    expect(stitchedTrace(store.db, { traceId: traceId(77) })).toEqual(absent);
    // The caller of a trace can be hidden too.
    expect(short(stitchedTrace(store.db, { traceId: traceId(3), hidden: ["api"] }).callers)).toEqual(["102>300 junction both closed"]);
  });

  it("stops at its limits and tells it", () => {
    const wide = storeOf([top(1), ...Array.from({ length: STITCH_MAX_TRACES }, (_, i) => junction(1, 100, 1000 + i, 10 + i, 5000 + i)).flat()]).db;
    const fan = stitchedTrace(wide, { traceId: traceId(1) });
    expect(fan.traces).toHaveLength(STITCH_MAX_TRACES);
    expect(fan.junctions.filter((j) => j.state === "cut").map((j) => j.to.traceId)).toEqual([traceId(10 + STITCH_MAX_TRACES - 1)]);
    expect(fan.truncated).toBe(true);

    const deep = storeOf([top(1), ...Array.from({ length: STITCH_MAX_DEPTH + 1 }, (_, i) => junction(1 + i, (1 + i) * 100, (1 + i) * 100 + 1, 2 + i, (2 + i) * 100)).flat()]).db;
    const chain = stitchedTrace(deep, { traceId: traceId(1) });
    expect(chain.traces.at(-1)!.depth).toBe(STITCH_MAX_DEPTH);
    expect(chain.junctions.at(-1)!.state).toBe("cut");
    expect(chain.truncated).toBe(true);

    const many = storeOf([top(1), ...Array.from({ length: STITCH_MAX_JUNCTIONS + 1 }, (_, i) => junction(1, 100, 1000 + i, 10 + i, 5000 + i, "forward").slice(0, 1)).flat()]).db;
    const plans = stitchedTrace(many, { traceId: traceId(1) });
    expect(plans.junctions).toHaveLength(STITCH_MAX_JUNCTIONS);
    expect(plans.truncated).toBe(true);
  });

  it("holds the same tree for each choice of the sides, with each reachable trace one time (property)", () => {
    // Trace 0 is the top. Trace `i` has its caller among the traces before it, or no caller.
    const forest = fc.array(fc.record({ caller: fc.option(fc.nat(), { nil: undefined, freq: 5 }), side: fc.constantFrom("both", "forward", "back"), hidden: fc.boolean() }), { minLength: 1, maxLength: 12 });
    for (const seed of seedsFrom(process.env["SEED"], [seedOf("stitched trace")]))
      fc.assert(
        fc.property(forest, (nodes) => {
          const callerOf = (i: number): number | undefined => (nodes[i - 1]!.caller === undefined ? undefined : nodes[i - 1]!.caller! % i);
          const service = (i: number): string => (i > 0 && nodes[i - 1]!.hidden ? "secret" : "open");
          const specs = (side?: "both"): SpanSpec[] => [
            { ...top(1), service: "open" },
            ...nodes.flatMap((node, k): SpanSpec[] => {
              const i = k + 1;
              const caller = callerOf(i);
              if (caller === undefined) return [{ ...top(i + 1), service: service(i) }];
              const [stub, root] = junction(caller + 1, (caller + 1) * 100, 10_000 + i, i + 1, (i + 1) * 100, side ?? (node.side as "both"), service(i));
              return [{ ...stub!, service: service(caller) }, root!];
            }),
          ];
          const seen = (i: number): boolean => i === 0 || (service(i) === "open" && callerOf(i) !== undefined && seen(callerOf(i)!));
          const mixed = openStore(":memory:");
          const both = openStore(":memory:");
          try {
            mixed.insert({ spans: spanRows(traces(specs())) });
            both.insert({ spans: spanRows(traces(specs("both"))) });
            const query = { traceId: traceId(1), hidden: ["secret"] };
            const answer = stitchedTrace(mixed.db, query);
            const shape = (a: StitchedAnswer): unknown => [a.traces.map((t) => [t.traceId, t.depth, t.spans.map((s) => s.spanId)]), a.junctions.map(({ sides: _, ...j }) => j)];
            expect(shape(answer)).toEqual(shape(stitchedTrace(both.db, query)));
            expect(answer.truncated && answer.junctions.every((j) => j.state !== "cut")).toBe(false);
            const reachable = [0, ...nodes.map((_, k) => k + 1)].filter(seen);
            if (!answer.truncated) expect(answer.traces.map((t) => Number(`0x${t.traceId}`) - 1).sort((a, b) => a - b)).toEqual(reachable);
            expect(answer.traces.flatMap((t) => t.spans).some((s) => s.service === "secret")).toBe(false);
            // Each closed junction is a hidden trace that a visible trace calls.
            const closed = nodes.flatMap((_, k) => (callerOf(k + 1) !== undefined && seen(callerOf(k + 1)!) && service(k + 1) === "secret" ? [traceId(k + 2)] : []));
            if (!answer.truncated) expect(answer.junctions.filter((j) => j.state === "closed").map((j) => j.to.traceId).sort()).toEqual(closed.sort());
          } finally {
            mixed.close();
            both.close();
          }
        }),
        { seed, numRuns: 60 },
      );
  });
});

describe("the statement of the junctions", () => {
  it("finds each link and each span with a step of an index", () => {
    const db = storeOf([top(1), ...junction(1, 100, 101, 2, 200)]).db;
    for (const direction of ["callees", "callers"] as const) {
      const part = junctionQuery([traceId(1), traceId(2)], direction, 10);
      const plan = db.prepare(`EXPLAIN QUERY PLAN ${part.sql}`).all(...part.params).map((row) => String(row["detail"]));
      expect(plan.filter((step) => /^SCAN (?!k\b|j\b)/.test(step) && !step.includes("CONSTANT ROW"))).toEqual([]);
      expect(plan.filter((step) => /^SEARCH l USING INDEX span_links_/.test(step))).toHaveLength(2);
      expect(plan.filter((step) => step.startsWith("SEARCH f ") || step.startsWith("SEARCH t ") || step.startsWith("SEARCH r ")).every((step) => step.includes("(trace_id=? AND span_id=?)"))).toBe(true);
    }
  });
});

describe("the query of a stitched trace", () => {
  it("is a route of the API, reads `id` and `hidden`, and refuses bad values", () => {
    expect(QUERY_ROUTES).toContain("GET /api/trace/stitched");
    expect(stitchWindowOf(`/api/trace/stitched?id=${traceId(10).toUpperCase()}&hidden=a,b&hidden=c`)).toEqual({ traceId: traceId(10), hidden: ["a", "b", "c"] });
    expect(stitchWindowOf("/api/trace/stitched")).toEqual({ traceId: "" });
    expect(stitchWindowProblems({ traceId: traceId(1) })).toEqual([]);
    expect(stitchWindowProblems({ traceId: "x", hidden: [""] })).toEqual(["id must be a trace id of 32 hex digits", "hidden must be at most 100 service names, each not empty"]);
  });
});

describe("the telemetry and the helpers of a junction", () => {
  it("stitches the spans that the helpers of otel-ts write, in one client span for each query", async () => {
    const capture = captureTelemetry();
    const unregister = capture.register();
    const store = storeOf([]);
    try {
      const job = runInJunction("start build", (sent): Junction => sent, { kind: SpanKind.PRODUCER });
      continueJunction("build", job, () => undefined, { kind: SpanKind.CONSUMER });
      const written = await capture.spans();
      const rows = written.map((span): SpanRow => ({
        ...spanRows(traces([{ trace: 1, span: 1, startMs: T0, durationMs: 1 }]))[0]!,
        traceId: span.spanContext().traceId,
        spanId: span.spanContext().spanId,
        name: span.name,
        links: span.links.map((link) => ({ traceId: link.context.traceId, spanId: link.context.spanId, attributes: JSON.stringify(link.attributes) })),
      }) as SpanRow);
      store.insert({ spans: rows });
      const stub = written.find((span) => span.name === "start build")!.spanContext();
      const answer = stitchedTrace(store.db, { traceId: stub.traceId });
      expect(answer.traces.map((t) => t.spans.map((s) => s.name))).toEqual([["start build"], ["build"]]);
      expect(answer.junctions.map((j) => [j.shape, j.state])).toEqual([["junction", "open"]]);

      store.db.exec("DROP TABLE span_links");
      expect(() => stitchedTrace(store.db, { traceId: stub.traceId })).toThrow();
      const reads = (await capture.spans()).filter((span) => span.name === "stitch spans");
      expect(reads.map((span) => [span.kind, span.attributes["db.system.name"], span.attributes["db.operation.name"], span.attributes["db.collection.name"], span.attributes["otel_sink.stitch.traces"], span.attributes["otel_sink.stitch.junctions"], span.attributes["otel_sink.stitch.complete"], span.attributes["error.type"], span.status.code])).toEqual([
        [SpanKind.CLIENT, "sqlite", "stitch", "spans", 2, 1, true, undefined, SpanStatusCode.UNSET],
        [SpanKind.CLIENT, "sqlite", "stitch", "spans", undefined, undefined, undefined, "Error", SpanStatusCode.ERROR],
      ]);
    } finally {
      unregister();
      await capture.shutdown();
    }
  });
});
