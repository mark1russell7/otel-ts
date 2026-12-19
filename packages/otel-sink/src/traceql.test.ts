import { invariant, checkRelations, type Relation } from "@mark1russell7/rigor-testkit/metamorphic";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { spanId, traceId, traces, type SpanSpec } from "./fixtures.test-util.ts";
import { MAX_QUERY } from "./logql.ts";
import { spanRows } from "./otlp.ts";
import { openStore, type Store } from "./store.ts";
import {
  compileTraceql,
  traceql,
  TRACEQL_SCAN_TRACES,
  TRACEQL_TRACE_SPANS,
  TraceqlError,
  traceqlHolds,
  traceqlLeaves,
  traceqlSpans,
  traceqlText,
  traceqlWindowProblems,
  type TraceqlAnswer,
  type TraceqlCompareOp,
  type TraceqlCondition,
  type TraceqlField,
  type TraceqlIntrinsic,
  type TraceqlPlan,
  type TraceqlSpan,
  type TraceqlSpanset,
  type TraceqlStatic,
  type TraceqlWindow,
} from "./traceql.ts";

const T0 = 1_700_000_000_000;
const ALL = { sinceMs: 0, limit: 50 };
/** The seeds of the property tests. SEED=1,5-9 runs other seeds. */
const SEEDS = seedsFrom(process.env["SEED"], [11, 12, 13]);
/** The service that a guest must not see */
const HIDDEN = "hidden-voice";

/**
 * The fixed store: a checkout over three services, a failed login, a health check, a call through the hidden service,
 * a trace of the hidden service only, a queue with a producer and a consumer, and a trace with a hidden root.
 */
const STORE: readonly SpanSpec[] = [
  { trace: 1, span: 1, name: "POST /checkout", startMs: T0, durationMs: 900, attributes: { "http.route": "/checkout" } },
  {
    trace: 1,
    span: 2,
    parent: 1,
    service: "payments",
    name: "charge",
    kind: 3,
    startMs: T0 + 100,
    durationMs: 700,
    statusCode: 1,
    values: { "payment.amount": 12.5, retry: true },
    resource: { "deployment.environment.name": "prod" },
  },
  { trace: 1, span: 3, parent: 2, service: "db", name: "SELECT orders", kind: 3, startMs: T0 + 150, durationMs: 50, bare: true, attributes: { "db.system.name": "sqlite" } },
  { trace: 2, span: 4, name: "POST /login", startMs: T0 + 2000, durationMs: 40, error: true, statusMessage: "bad password" },
  { trace: 2, span: 5, parent: 4, service: "auth", name: "verify", kind: 1, startMs: T0 + 2005, durationMs: 30, error: true, statusMessage: "bad password" },
  { trace: 3, span: 6, name: "GET /health", startMs: T0 + 3000, durationMs: 1 },
  { trace: 4, span: 7, name: "POST /call", startMs: T0 + 4000, durationMs: 500 },
  { trace: 4, span: 8, parent: 7, service: HIDDEN, name: "transcribe", kind: 3, startMs: T0 + 4010, durationMs: 400, attributes: { "voice.room": "r1" } },
  { trace: 4, span: 9, parent: 8, service: "storage", name: "PUT blob", kind: 3, startMs: T0 + 4100, durationMs: 100 },
  { trace: 5, span: 10, service: HIDDEN, name: "GET /secret", startMs: T0 + 5000, durationMs: 10 },
  { trace: 6, span: 11, service: "queue", name: "publish order", kind: 4, startMs: T0 + 6000, durationMs: 5, values: { "messaging.batch.message_count": 3 } },
  { trace: 6, span: 12, parent: 11, service: "worker", name: "process order", kind: 5, startMs: T0 + 6010, durationMs: 2000 },
  { trace: 7, span: 13, service: HIDDEN, name: "POST /voice", startMs: T0 + 7000, durationMs: 20 },
  { trace: 7, span: 14, parent: 13, name: "GET /profile", kind: 1, startMs: T0 + 7005, durationMs: 5, bare: true },
];

const seeded = (specs: readonly SpanSpec[] = STORE): Store => {
  const store = openStore(":memory:");
  store.insert({ spans: spanRows(traces(specs)) });
  return store;
};

/** This function runs one query on a new store with the fixed spans. */
const ask = (query: string, more: Partial<TraceqlWindow> = {}): TraceqlAnswer => {
  const store = seeded();
  try {
    return traceql(store.db, { ...ALL, query, ...more });
  } finally {
    store.close();
  }
};

/** The numbers of the traces of an answer, in its order */
const numbers = (answer: TraceqlAnswer): number[] => answer.traces.map((view) => parseInt(view.traceId, 16));

/** Each query, and the traces that it gives on the fixed store, the newest first */
const TABLE: readonly (readonly [string, readonly number[]])[] = [
  ["{ }", [7, 6, 5, 4, 3, 2, 1]],
  ["{ true }", [7, 6, 5, 4, 3, 2, 1]],
  ["{ false }", []],
  ['{ resource.service.name = "payments" }', [1]],
  ['{ .service.name = "payments" }', [1]],
  ['{ name = "POST /login" }', [2]],
  ['{ span:name = "POST /login" }', [2]],
  ["{ status = error }", [2]],
  ["{ status = ok }", [1]],
  ["{ status != error }", [7, 6, 5, 4, 3, 1]],
  ["{ kind = client }", [4, 1]],
  ["{ kind = internal }", [7, 2]],
  ["{ kind = producer } > { kind = consumer }", [6]],
  ["{ duration > 600ms }", [6, 1]],
  ["{ duration >= 2s }", [6]],
  ["{ 600ms < duration }", [6, 1]],
  ["{ duration < 2ms }", [3]],
  ["{ span.http.response.status_code = 500 }", [2]],
  ["{ .http.response.status_code >= 200 && .http.response.status_code < 300 && kind = server }", [7, 5, 4, 3, 1]],
  ["{ span.payment.amount > 10 }", [1]],
  ["{ span.payment.amount = 12.5 }", [1]],
  ["{ span.payment.amount > 20 }", []],
  // A comparison with a missing attribute is false, also for !=. The negation of a comparison is true for it.
  ["{ span.payment.amount != 12.5 }", []],
  ["{ !(span.payment.amount = 12.5) }", [7, 6, 5, 4, 3, 2, 1]],
  ["{ span.retry = true }", [1]],
  ["{ span.retry }", [1]],
  ["{ span.messaging.batch.message_count = 3 }", [6]],
  ['{ span.http.route = "/checkout" }', [1]],
  ["{ span.http.route = 200 }", []],
  ['{ resource.deployment.environment.name = "prod" }', [1]],
  ['{ span.deployment.environment.name = "prod" }', []],
  ['{ .deployment.environment.name = "prod" }', [1]],
  ['{ name =~ "POST .*" }', [7, 4, 2, 1]],
  ['{ name =~ "POST" }', []],
  ['{ name !~ "(GET|POST) .*" }', [6, 4, 2, 1]],
  ['{ statusMessage = "bad password" }', [2]],
  ['{ span.db.system.name = "sqlite" }', [1]],
  ['{ resource.service.name = "auth" } && { name = "POST /login" }', [2]],
  ['{ resource.service.name = "auth" } && { name = "GET /health" }', []],
  ['{ resource.service.name = "auth" } || { name = "GET /health" }', [3, 2]],
  ['{ name = "POST /checkout" } > { name = "charge" }', [1]],
  ['{ name = "POST /checkout" } > { name = "SELECT orders" }', []],
  ["{ } > { } > { }", [4, 1]],
  ['({ name = "POST /checkout" } || { name = "POST /call" }) > { kind = client }', [4, 1]],
  ["{ kind = client } | { duration > 600ms }", [1]],
  ["{ span.voice.room != nil }", [4]],
  ['{ span.voice.room = nil && name = "transcribe" }', []],
  ["{ !(status = error) && kind = server && duration < 5ms }", [3]],
  // `!` applies to the next operand, and `&&` and `||` group from the left
  ['{ name = "charge" && !(status = error) || name = "GET /health" }', [3, 1]],
  // As in Tempo, `&&` and `||` have one precedence. Thus `A || B && C` is `(A || B) && C`, not `A || (B && C)`.
  ['{ name = "GET /health" || name = "charge" && status = error }', []],
  ['{ name = "GET /health" || (name = "charge" && status = error) }', [3]],
  ['{ name = "GET /health" } || { name = "charge" } && { status = ok }', [1]],
  ['{ name = "GET /health" } || ({ name = "charge" } && { status = ok })', [3, 1]],
  ['{ status = ok } && { name = "charge" } || { name = "GET /health" }', [3, 1]],
  // `-` applies to the next operand
  ['{ span.payment.amount > -1 && name = "charge" }', [1]],
  ["{ status = error } | select(statusMessage)", [2]],
];

describe("traceql on a fixed store", () => {
  it.each(TABLE)("%s", (query, expected) => {
    expect(numbers(ask(query))).toEqual(expected);
  });

  it("gives the view of each trace with its span set, and the values of select", () => {
    const answer = ask('{ name = "charge" }');
    expect(answer).toEqual({
      traces: [
        {
          traceId: traceId(1),
          service: "api",
          name: "POST /checkout",
          startMs: T0,
          durationMs: 900,
          spans: 3,
          failed: 0,
          services: ["api", "db", "payments"],
          endusers: [],
          matched: 1,
          partial: false,
          spanSet: [
            { spanId: spanId(2), parentId: spanId(1), service: "payments", name: "charge", startMs: T0 + 100, durationMs: 700, status: 1, kind: 3, selected: {} },
          ],
        },
      ],
      // The walk reads each span from the newest. Only the span of the leaf makes it read its trace.
      scannedSpans: 14,
      scannedTraces: 1,
      complete: true,
    });
    const selected = ask("{ kind = client } | select(span.payment.amount, resource.service.name)");
    expect(selected.traces.map((view) => [parseInt(view.traceId, 16), view.matched, view.spanSet.map((span) => [span.name, span.selected])])).toEqual([
      [
        4,
        2,
        [
          ["transcribe", { "span.payment.amount": null, "resource.service.name": HIDDEN }],
          ["PUT blob", { "span.payment.amount": null, "resource.service.name": "storage" }],
        ],
      ],
      [
        1,
        2,
        [
          ["charge", { "span.payment.amount": 12.5, "resource.service.name": "payments" }],
          ["SELECT orders", { "span.payment.amount": null, "resource.service.name": "db" }],
        ],
      ],
    ]);
  });

  it("keeps the most spans of each span set, and counts all of them", () => {
    const answer = ask("{ }", { spans: 1 });
    expect(answer.traces.map((view) => [parseInt(view.traceId, 16), view.matched, view.spanSet.length])).toEqual([
      [7, 2, 1],
      [6, 2, 1],
      [5, 1, 1],
      [4, 3, 1],
      [3, 1, 1],
      [2, 2, 1],
      [1, 3, 1],
    ]);
  });

  it("reads the window: the limit, the times and the service", () => {
    expect(numbers(ask("{ }", { limit: 2 }))).toEqual([7, 6]);
    expect(numbers(ask("{ }", { sinceMs: T0 + 2000, untilMs: T0 + 3500 }))).toEqual([3, 2]);
    // A trace matches only by a span of its span set in the window. A span of a leaf in the window is not enough.
    expect(numbers(ask('{ name = "charge" } > { name = "SELECT orders" }'))).toEqual([1]);
    expect(numbers(ask('{ name = "charge" } > { name = "SELECT orders" }', { untilMs: T0 + 120 }))).toEqual([]);
    expect(numbers(ask('{ name = "POST /checkout" } > { name = "charge" }', { sinceMs: T0 + 50 }))).toEqual([1]);
    expect(numbers(ask('{ name = "charge" }', { service: "payments" }))).toEqual([1]);
    expect(numbers(ask('{ name = "charge" }', { service: "api" }))).toEqual([]);
  });

  it("stops at the budget of the walk, and tells that the answer is not complete", () => {
    const many: SpanSpec[] = Array.from({ length: TRACEQL_SCAN_TRACES + 1 }, (_, i) => ({ trace: i + 1, span: i + 1, name: "n", startMs: T0 + i, durationMs: 1, bare: true }));
    const store = seeded(many);
    try {
      const answer = traceql(store.db, { ...ALL, query: '{ name = "n" } && { name = "absent" }' });
      expect([answer.traces, answer.scannedTraces, answer.scannedSpans, answer.complete]).toEqual([[], TRACEQL_SCAN_TRACES, TRACEQL_SCAN_TRACES, false]);
    } finally {
      store.close();
    }
  });

  it("reads at most the span budget of one trace, and marks its span set as partial", () => {
    const big: SpanSpec[] = Array.from({ length: TRACEQL_TRACE_SPANS + 1 }, (_, i) => ({ trace: 1, span: i + 1, name: "n", startMs: T0 + i, durationMs: 1, bare: true }));
    const store = seeded(big);
    try {
      const [view] = traceql(store.db, { ...ALL, query: "{ }" }).traces;
      expect([view?.partial, view?.matched, view?.spans]).toEqual([true, TRACEQL_TRACE_SPANS, TRACEQL_TRACE_SPANS + 1]);
    } finally {
      store.close();
    }
  });
});

describe("the access rule: a guest does not see a hidden service", () => {
  const guest = (query: string): TraceqlAnswer => ask(query, { hidden: [HIDDEN] });

  it("cuts the spans of the hidden service from the matches, the parents, the counts and the roots", () => {
    expect(numbers(guest("{ }"))).toEqual([7, 6, 4, 3, 2, 1]);
    const views = new Map(guest("{ }").traces.map((view) => [parseInt(view.traceId, 16), view]));
    expect(views.get(4)).toMatchObject({ service: "api", name: "POST /call", spans: 2, services: ["api", "storage"] });
    expect(views.get(7)).toMatchObject({ service: "api", name: "GET /profile", spans: 1, services: ["api"], startMs: T0 + 7005, durationMs: 5 });
    // The same queries with no hidden service find the hidden spans
    for (const [query, all, cut] of [
      [`{ resource.service.name = "${HIDDEN}" }`, [7, 5, 4], []],
      ["{ span.voice.room != nil }", [4], []],
      ['{ name = "transcribe" } > { }', [4], []],
      ['{ } > { name = "PUT blob" }', [4], []],
      ["{ } > { } > { }", [4, 1], [1]],
    ] as const) {
      expect([query, numbers(ask(query))]).toEqual([query, all]);
      expect([query, numbers(guest(query))]).toEqual([query, cut]);
    }
  });

  it("gives no name, attribute or service of a hidden span in any answer", () => {
    for (const query of ["{ }", "{ } | select(resource.service.name, name, span.voice.room)", "{ kind = client }", "{ } > { }"]) {
      const text = JSON.stringify(guest(query));
      // A field that the query names is in the keys of `selected`: the guest wrote it. Its value is not in the answer.
      const secrets = [HIDDEN, "transcribe", "voice.room", "GET /secret", "POST /voice", "r1"].filter((secret) => !query.includes(secret));
      for (const secret of secrets) expect([query, text.includes(secret)]).toEqual([query, false]);
    }
  });

  it("refuses a bad list of hidden services", () => {
    expect(traceqlWindowProblems({ ...ALL, query: "{ }", hidden: [""] })).toHaveLength(1);
    expect(traceqlWindowProblems({ ...ALL, query: "{ }", hidden: Array.from({ length: 101 }, (_, i) => `s${i}`) })).toHaveLength(1);
    expect(traceqlWindowProblems({ ...ALL, query: "{ }", hidden: [HIDDEN] })).toEqual([]);
  });
});

/** Each query that the sink cannot run, the position of the problem and a part of the message */
const REFUSALS: readonly (readonly [string, number, string])[] = [
  ["{ span.a = 1 } >> { }", 15, 'operator ">>"'],
  ['{ event.name = "x" }', 2, 'scope "event"'],
  ["{ link.a = 1 }", 2, 'scope "link"'],
  ["{ trace:duration > 1s }", 2, 'intrinsic "trace:duration"'],
  ['{ duration > "x" }', 13, "type duration"],
  ["{ status > error }", 11, "= or != only"],
  ["{ kind > server }", 9, "= or != only"],
  ["{ status = 2 }", 11, "type status"],
  ["{ name = 1 }", 9, "type string"],
  ['{ name =~ "(" }', 10, "regular expression"],
  ['{ duration =~ "1" }', 14, "field with text"],
  ["{ span.a =~ 1 }", 12, "takes a string"],
  ['{ "x" =~ name }', 2, "on the left"],
  ["{ span.a = 1 && span.b = span.c }", 16, "two fields"],
  ["{ 1 = 2 }", 2, "must have a field"],
  ["{ span.a = nil && name = nil }", 25, "attribute only"],
  ["{ span.a > nil }", 11, "= or != only"],
  ["{ span.a > true }", 11, "= or != only"],
  ['{ .a = -"x" }', 7, "minus sign"],
  ["{ ", 2, "not valid TraceQL"],
  ["{ span.a = 1h30m }", 13, "not valid TraceQL"],
  ["{ } | count() > 2", 6, '"count"'],
  ["{ } ~ { }", 4, 'operator "~"'],
  ["{ } !> { }", 4, 'operator "!>"'],
  ["{ } &> { }", 4, 'operator "&>"'],
  ["select(.a)", 0, "start with a span set"],
  [`{ .a = 1${"0".repeat(400)} }`, 7, "too large"],
  ["{ duration > 9999999999h }", 13, "too long"],
  ["x".repeat(MAX_QUERY + 1), MAX_QUERY, "at most"],
  ['{ !name = "a" }', 2, "parentheses after !"],
  ["{ .a && !.b = 1 }", 8, "parentheses after !"],
];

/** Each query and its canonical text */
const CANONICAL: readonly (readonly [string, string])[] = [
  ['{ span:name = "x" }', '{ name = "x" }'],
  ["{ 600ms < duration }", "{ duration > 600ms }"],
  ["{true}", "{ }"],
  ["{ span.a }", "{ span.a = true }"],
  ["{ } | select(name, span.a, name)", "{ } | select(name, span.a)"],
  ["{ (.a = 1) }", "{ .a = 1 }"],
  ["{ resource.a = 0.0000001 }", "{ resource.a = 0.0000001 }"],
  ['{ span."a b" = 1 }', '{ span."a b" = 1 }'],
  ["{ .a = `x\\y` }", '{ .a = "x\\\\y" }'],
  ["{ duration > 1.5s }", "{ duration > 1500ms }"],
  ["{ duration > 90m }", "{ duration > 90m }"],
  ["{ duration > 120m }", "{ duration > 2h }"],
  ["{ } && { } | select(name)", "{ } && { } | select(name)"],
  ["{ } | ({ } && { })", "{ } | ({ } && { })"],
  ["{ .a && !.b || .c }", "{ (.a = true && !(.b = true)) || .c = true }"],
  ["{ !!(.a = 1) && .b = 1 }", "{ !(!(.a = 1)) && .b = 1 }"],
  ["{ .a || .b && .c }", "{ (.a = true || .b = true) && .c = true }"],
  ["{ .a || (.b && .c) }", "{ .a = true || (.b = true && .c = true) }"],
  ["{ .a } || { .b } && { .c }", "({ .a = true } || { .b = true }) && { .c = true }"],
  ["{ .a } || { .b } > { .c } && { .d }", "({ .a = true } || ({ .b = true } > { .c = true })) && { .d = true }"],
  ["{ .a } | { .b } || { .c } && { .d }", "{ .a = true } | (({ .b = true } || { .c = true }) && { .d = true })"],
  ["{ .a = -1 && .b = 2 }", "{ .a = -1 && .b = 2 }"],
  ["{ -1 < .a && .b }", "{ .a > -1 && .b = true }"],
];

describe("compileTraceql", () => {
  it.each(REFUSALS)("refuses %j at its position", (query, position, message) => {
    let error: unknown;
    try {
      compileTraceql(query);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(TraceqlError);
    expect([(error as TraceqlError).position, (error as TraceqlError).message.includes(message)]).toEqual([position, true]);
  });

  it.each(CANONICAL)("gives the canonical text of %j", (query, text) => {
    expect(traceqlText(compileTraceql(query))).toBe(text);
  });

  it("gives && and || one precedence from the left, as Tempo does", () => {
    // Tempo reads this query as ((.a = 1 || .b = 2) && .c = 3), thus a span with a = 1 and c = 0 does not match.
    const span: TraceqlSpan = { spanId: "s", parentId: null, service: "api", name: "n", kind: 1, status: 0, statusMessage: "", durationNs: 1, attributes: { a: 1, c: 0 }, resource: {} };
    expect(traceqlSpans(compileTraceql("{ .a = 1 || .b = 2 && .c = 3 }").spans, [span])).toEqual([]);
    expect(traceqlSpans(compileTraceql("{ .a = 1 || (.b = 2 && .c = 3) }").spans, [span])).toEqual([span]);
  });

  it("groups each chain of && and || from the left, in a span set and between span sets", () => {
    const leaf = fc.record({ key: fc.constantFrom("a", "b", "c", "d"), value: fc.integer({ min: 0, max: 9 }) });
    const chains = fc.array(fc.tuple(fc.constantFrom("&&" as const, "||" as const), leaf), { minLength: 1, maxLength: 6 });
    const conditionOf = (l: { key: string; value: number }): TraceqlCondition => ({
      op: "compare",
      compare: "=",
      field: { kind: "attribute", scope: "any", key: l.key },
      value: { type: "number", value: l.value },
    });
    const opOf = (symbol: "&&" | "||"): "and" | "or" => (symbol === "&&" ? "and" : "or");
    const leafCondition = (l: { key: string; value: number }): string => `.${l.key} = ${l.value}`;
    for (const seed of seedsFrom(process.env["SEED"], [seedOf("O-traceql-precedence")]))
      fc.assert(
        fc.property(leaf, chains, (first, rest) => {
          const inSet = rest.reduce<TraceqlCondition>((left, [symbol, l]) => ({ op: opOf(symbol), left, right: conditionOf(l) }), conditionOf(first));
          const inSetText = `{ ${[leafCondition(first), ...rest.map(([symbol, l]) => `${symbol} ${leafCondition(l)}`)].join(" ")} }`;
          expect(compileTraceql(inSetText).spans).toEqual({ op: "filter", where: inSet });
          const between = rest.reduce<TraceqlSpanset>((left, [symbol, l]) => ({ op: opOf(symbol), left, right: filter(conditionOf(l)) }), filter(conditionOf(first)));
          const betweenText = [`{ ${leafCondition(first)} }`, ...rest.map(([symbol, l]) => `${symbol} { ${leafCondition(l)} }`)].join(" ");
          expect(compileTraceql(betweenText).spans).toEqual(between);
        }),
        { seed, numRuns: 300 },
      );
  });

  it("answers each text with a plan or a TraceqlError with a position in the text", () => {
    const pieces = fc.constantFrom("{", "}", " ", ".a", "span.", "resource.", "name", "status", "=", "!=", ">", "&&", "||", "|", "!", "(", ")", '"x"', "1", "-", "5ms", "nil", "true", "select(", ",", "~", "error", "client");
    for (const seed of SEEDS)
      fc.assert(
        fc.property(fc.array(pieces, { maxLength: 14 }), (parts) => {
          const query = parts.join("");
          try {
            compileTraceql(query);
          } catch (error) {
            expect(error).toBeInstanceOf(TraceqlError);
            const { position } = error as TraceqlError;
            expect(position >= 0 && position <= query.length).toBe(true);
          }
        }),
        { seed, numRuns: 400 },
      );
  });
});

// The arbitraries of plans

const KEYS = ["http.route", "a", "a.b", "x y", 'q"u', "status", "-dash", "ünï", "span.x", "service.name", "back\\slash", "a.event", "_k9"];
const REGEXES = ["", ".*", "a.*", "POST .*", "[a-z]+", "(?i)get.*", "x|y", "\\d+", 'q"u', "a\\\\b"];
const TEXT = fc.string({ unit: fc.constantFrom("a", "Z", " ", '"', "\\", "`", "{", "}", "é", "\n", "\t", "😀"), maxLength: 8 });
const ORDERED = ["=", "!=", ">", ">=", "<", "<="] as const;

const intrinsic = (name: TraceqlIntrinsic): TraceqlField => ({ kind: "intrinsic", name });
const attribute = fc.record({ kind: fc.constant("attribute" as const), scope: fc.constantFrom("any" as const, "span" as const, "resource" as const), key: fc.constantFrom(...KEYS) });
const field: fc.Arbitrary<TraceqlField> = fc.oneof(fc.constantFrom(...(["name", "status", "kind", "duration", "statusMessage"] as const).map(intrinsic)), attribute);
const text = TEXT.map((value): TraceqlStatic => ({ type: "string", value }));
const regex = fc.constantFrom(...REGEXES).map((value): TraceqlStatic => ({ type: "string", value }));
const numeric = fc
  .oneof(fc.integer({ min: -1e9, max: 1e9 }), fc.double({ noNaN: true, noDefaultInfinity: true }))
  .filter((value) => !Object.is(value, -0))
  .map((value): TraceqlStatic => ({ type: "number", value }));
const duration = fc
  .tuple(fc.integer({ min: -1e6, max: 1e6 }), fc.constantFrom(1, 1e3, 1e6, 1e9, 60e9, 3600e9))
  .map(([count, unit]) => count * unit)
  .filter((value) => Number.isSafeInteger(value) && !Object.is(value, -0))
  .map((value): TraceqlStatic => ({ type: "duration", value }));
const compare = (fields: fc.Arbitrary<TraceqlField>, ops: readonly TraceqlCompareOp[], values: fc.Arbitrary<TraceqlStatic>): fc.Arbitrary<TraceqlCondition> =>
  fc.record({ field: fields, compare: fc.constantFrom(...ops), value: values }).map((c): TraceqlCondition => ({ op: "compare", ...c }));

/** A comparison of each type that the compile accepts */
const comparison: fc.Arbitrary<TraceqlCondition> = fc.oneof(
  compare(fc.constantFrom(intrinsic("name"), intrinsic("statusMessage")), ORDERED, text),
  compare(fc.constantFrom(intrinsic("name"), intrinsic("statusMessage")), ["=~", "!~"], regex),
  compare(fc.constant(intrinsic("status")), ["=", "!="], fc.constantFrom("unset", "ok", "error").map((value) => ({ type: "status", value }) as TraceqlStatic)),
  compare(fc.constant(intrinsic("kind")), ["=", "!="], fc.constantFrom("unspecified", "internal", "server", "client", "producer", "consumer").map((value) => ({ type: "kind", value }) as TraceqlStatic)),
  compare(fc.constant(intrinsic("duration")), ORDERED, duration),
  compare(attribute, ORDERED, fc.oneof(text, numeric)),
  compare(attribute, ["=~", "!~"], regex),
  compare(attribute, ["=", "!="], fc.oneof(fc.boolean().map((value): TraceqlStatic => ({ type: "boolean", value })), fc.constant<TraceqlStatic>({ type: "nil" }))),
);

const conditions = (leaf: fc.Arbitrary<TraceqlCondition>) =>
  fc.letrec<{ condition: TraceqlCondition }>((tie) => ({
    condition: fc.oneof(
      { depthSize: "small", withCrossShrink: true },
      leaf,
      fc.boolean().map((value): TraceqlCondition => ({ op: "const", value })),
      tie("condition").map((operand): TraceqlCondition => ({ op: "not", operand })),
      fc.record({ op: fc.constantFrom("and" as const, "or" as const), left: tie("condition"), right: tie("condition") }),
    ),
  })).condition;

const spansets = (condition: fc.Arbitrary<TraceqlCondition>) =>
  fc.letrec<{ set: TraceqlSpanset }>((tie) => ({
    set: fc.oneof(
      { depthSize: "small", withCrossShrink: true },
      condition.map((where): TraceqlSpanset => ({ op: "filter", where })),
      fc.record({ op: fc.constantFrom("and" as const, "or" as const, "child" as const, "pipe" as const), left: tie("set"), right: tie("set") }),
    ),
  })).set;

const plans: fc.Arbitrary<TraceqlPlan> = fc.record({
  spans: spansets(conditions(comparison)),
  select: fc.uniqueArray(field, { maxLength: 3, selector: (f) => JSON.stringify(f) }),
});

describe("the text of a plan", () => {
  it("compiles to the same plan", () => {
    for (const seed of SEEDS)
      fc.assert(
        fc.property(plans, (plan) => {
          expect(compileTraceql(traceqlText(plan))).toEqual(plan);
        }),
        { seed, numRuns: 500 },
      );
  });
});

// The laws of the evaluation, as metamorphic relations

/** A span of a generated trace, with the index of its parent */
interface GeneratedSpan extends TraceqlSpan {
  readonly parent: number | null;
}

const NAMES = ["GET /", "POST /a", "charge", "SELECT"];

/** A trace of 1 to 7 spans. The parent of a span is an earlier span, or none. */
const trace: fc.Arbitrary<GeneratedSpan[]> = fc
  .array(
    fc.record({
      parentPick: fc.option(fc.nat(), { nil: null }),
      service: fc.constantFrom("api", "db", "pay"),
      name: fc.constantFrom(...NAMES),
      kind: fc.integer({ min: 0, max: 5 }),
      status: fc.integer({ min: 0, max: 2 }),
      statusMessage: fc.constantFrom("", "bad"),
      durationNs: fc.constantFrom(0, 1e6, 5e8, 2e9),
      attributes: fc.dictionary(fc.constantFrom("a", "a.b", "http.route"), fc.oneof(fc.constantFrom("x", "y"), fc.constantFrom(1, 2.5), fc.boolean()), {
        maxKeys: 3,
        noNullPrototype: true,
      }),
      resource: fc.dictionary(fc.constantFrom("a", "env"), fc.constantFrom("x", "prod"), { maxKeys: 2, noNullPrototype: true }),
    }),
    { minLength: 1, maxLength: 7 },
  )
  .map((list) =>
    list.map(({ parentPick, ...span }, i): GeneratedSpan => {
      const parent = i === 0 || parentPick === null ? null : parentPick % i;
      return { ...span, parent, spanId: `s${i}`, parentId: parent === null ? null : `s${parent}` };
    }),
  );

/** Comparisons that the generated spans often match */
const lawLeaf: fc.Arbitrary<TraceqlCondition> = fc.oneof(
  compare(fc.constant(intrinsic("name")), ["=", "!="], fc.constantFrom(...NAMES).map((value): TraceqlStatic => ({ type: "string", value }))),
  compare(fc.constant(intrinsic("name")), ["=~"], fc.constantFrom("S.*", "(GET|POST) .*").map((value): TraceqlStatic => ({ type: "string", value }))),
  compare(fc.constant(intrinsic("status")), ["=", "!="], fc.constantFrom("unset", "ok", "error").map((value) => ({ type: "status", value }) as TraceqlStatic)),
  compare(fc.constant(intrinsic("kind")), ["=", "!="], fc.constantFrom("server", "client", "internal").map((value) => ({ type: "kind", value }) as TraceqlStatic)),
  compare(fc.constant(intrinsic("duration")), [">", "<="], fc.constantFrom(0, 1e6, 6e8).map((value): TraceqlStatic => ({ type: "duration", value }))),
  compare(
    fc.constantFrom<TraceqlField>({ kind: "attribute", scope: "span", key: "a" }, { kind: "attribute", scope: "any", key: "a" }, { kind: "attribute", scope: "resource", key: "a" }),
    ["=", "!="],
    fc.constantFrom<TraceqlStatic>({ type: "string", value: "x" }, { type: "number", value: 1 }, { type: "boolean", value: true }, { type: "nil" }),
  ),
  compare(fc.constantFrom<TraceqlField>({ kind: "attribute", scope: "span", key: "a.b" }), [">", "<"], fc.constantFrom<TraceqlStatic>({ type: "number", value: 2 })),
  compare(fc.constantFrom<TraceqlField>({ kind: "attribute", scope: "resource", key: "env" }), ["="], fc.constantFrom<TraceqlStatic>({ type: "string", value: "prod" })),
);

interface LawInput {
  readonly set: TraceqlSpanset;
  readonly spans: readonly GeneratedSpan[];
}

const lawInputs: fc.Arbitrary<LawInput> = fc.record({ set: spansets(conditions(lawLeaf)), spans: trace });

/** The ids of the span set, sorted: the output that each law keeps */
const spanSetIds = (input: LawInput): string[] => traceqlSpans(input.set, input.spans).map((span) => span.spanId).sort();

type SetRewrite = (set: TraceqlSpanset) => TraceqlSpanset | undefined;
type ConditionRewrite = (condition: TraceqlCondition) => TraceqlCondition | undefined;

const setSites = (set: TraceqlSpanset, rewrite: SetRewrite): number =>
  (rewrite(set) === undefined ? 0 : 1) + (set.op === "filter" ? 0 : setSites(set.left, rewrite) + setSites(set.right, rewrite));

/** This function applies a rewrite at one node of the expression where it applies: the node `k` modulo their count. */
const rewriteSetAt = (set: TraceqlSpanset, rewrite: SetRewrite, k: number): TraceqlSpanset => {
  const count = setSites(set, rewrite);
  if (count === 0) return set;
  const target = k % count;
  let seen = 0;
  const go = (node: TraceqlSpanset): TraceqlSpanset => {
    const changed = rewrite(node);
    if (changed !== undefined && seen++ === target) return changed;
    return node.op === "filter" ? node : { ...node, left: go(node.left), right: go(node.right) };
  };
  return go(set);
};

const conditionSites = (condition: TraceqlCondition, rewrite: ConditionRewrite): number =>
  (rewrite(condition) === undefined ? 0 : 1) +
  (condition.op === "and" || condition.op === "or"
    ? conditionSites(condition.left, rewrite) + conditionSites(condition.right, rewrite)
    : condition.op === "not"
      ? conditionSites(condition.operand, rewrite)
      : 0);

const setConditionSites = (set: TraceqlSpanset, rewrite: ConditionRewrite): number =>
  set.op === "filter" ? conditionSites(set.where, rewrite) : setConditionSites(set.left, rewrite) + setConditionSites(set.right, rewrite);

/** This function applies a rewrite at one condition of the filters where it applies: the condition `k` modulo their count. */
const rewriteConditionAt = (set: TraceqlSpanset, rewrite: ConditionRewrite, k: number): TraceqlSpanset => {
  const count = setConditionSites(set, rewrite);
  if (count === 0) return set;
  const target = k % count;
  let seen = 0;
  const goCondition = (node: TraceqlCondition): TraceqlCondition => {
    const changed = rewrite(node);
    if (changed !== undefined && seen++ === target) return changed;
    if (node.op === "and" || node.op === "or") return { ...node, left: goCondition(node.left), right: goCondition(node.right) };
    return node.op === "not" ? { ...node, operand: goCondition(node.operand) } : node;
  };
  const goSet = (node: TraceqlSpanset): TraceqlSpanset =>
    node.op === "filter" ? { ...node, where: goCondition(node.where) } : { ...node, left: goSet(node.left), right: goSet(node.right) };
  return goSet(set);
};

const setLaw = (name: string, rewrite: SetRewrite): Relation<LawInput, string[], unknown> =>
  invariant<LawInput, string[], number>(name, { param: fc.nat(), change: (input, k) => ({ ...input, set: rewriteSetAt(input.set, rewrite, k) }) }) as Relation<
    LawInput,
    string[],
    unknown
  >;

const conditionLaw = (name: string, rewrite: ConditionRewrite): Relation<LawInput, string[], unknown> =>
  invariant<LawInput, string[], number>(name, { param: fc.nat(), change: (input, k) => ({ ...input, set: rewriteConditionAt(input.set, rewrite, k) }) }) as Relation<
    LawInput,
    string[],
    unknown
  >;

const filter = (where: TraceqlCondition): TraceqlSpanset => ({ op: "filter", where });

/** The laws of the span sets: `&&` and `||` between sets, `>` and `|` */
const SET_LAWS = [
  setLaw("&& of sets commutes", (s) => (s.op === "and" ? { op: "and", left: s.right, right: s.left } : undefined)),
  setLaw("|| of sets commutes", (s) => (s.op === "or" ? { op: "or", left: s.right, right: s.left } : undefined)),
  setLaw("&& of sets associates", (s) =>
    s.op === "and" && s.left.op === "and" ? { op: "and", left: s.left.left, right: { op: "and", left: s.left.right, right: s.right } } : undefined,
  ),
  setLaw("|| of sets associates", (s) =>
    s.op === "or" && s.left.op === "or" ? { op: "or", left: s.left.left, right: { op: "or", left: s.left.right, right: s.right } } : undefined,
  ),
  setLaw("&& of sets is idempotent", (s) => ({ op: "and", left: s, right: s })),
  setLaw("|| of sets is idempotent", (s) => ({ op: "or", left: s, right: s })),
  setLaw("&& of sets distributes over ||", (s) =>
    s.op === "and" && s.right.op === "or"
      ? { op: "or", left: { op: "and", left: s.left, right: s.right.left }, right: { op: "and", left: s.left, right: s.right.right } }
      : undefined,
  ),
  setLaw("{ P || Q } is { P } || { Q }", (s) =>
    s.op === "filter" && s.where.op === "or" ? { op: "or", left: filter(s.where.left), right: filter(s.where.right) } : undefined,
  ),
  setLaw("{ P && Q } is { P } | { Q }", (s) =>
    s.op === "filter" && s.where.op === "and" ? { op: "pipe", left: filter(s.where.left), right: filter(s.where.right) } : undefined,
  ),
  setLaw("> distributes over || on the right", (s) =>
    s.op === "child" && s.right.op === "or"
      ? { op: "or", left: { op: "child", left: s.left, right: s.right.left }, right: { op: "child", left: s.left, right: s.right.right } }
      : undefined,
  ),
  setLaw("> distributes over || on the left", (s) =>
    s.op === "child" && s.left.op === "or"
      ? { op: "or", left: { op: "child", left: s.left.left, right: s.right }, right: { op: "child", left: s.left.right, right: s.right } }
      : undefined,
  ),
  setLaw("| distributes over || on the right", (s) =>
    s.op === "pipe" && s.right.op === "or"
      ? { op: "or", left: { op: "pipe", left: s.left, right: s.right.left }, right: { op: "pipe", left: s.left, right: s.right.right } }
      : undefined,
  ),
];

/** The laws of the conditions on one span: a Boolean algebra */
const CONDITION_LAWS = [
  conditionLaw("&& commutes", (c) => (c.op === "and" ? { op: "and", left: c.right, right: c.left } : undefined)),
  conditionLaw("|| commutes", (c) => (c.op === "or" ? { op: "or", left: c.right, right: c.left } : undefined)),
  conditionLaw("&& associates", (c) =>
    c.op === "and" && c.left.op === "and" ? { op: "and", left: c.left.left, right: { op: "and", left: c.left.right, right: c.right } } : undefined,
  ),
  conditionLaw("|| associates", (c) =>
    c.op === "or" && c.left.op === "or" ? { op: "or", left: c.left.left, right: { op: "or", left: c.left.right, right: c.right } } : undefined,
  ),
  conditionLaw("&& distributes over ||", (c) =>
    c.op === "and" && c.right.op === "or"
      ? { op: "or", left: { op: "and", left: c.left, right: c.right.left }, right: { op: "and", left: c.left, right: c.right.right } }
      : undefined,
  ),
  conditionLaw("|| distributes over &&", (c) =>
    c.op === "or" && c.right.op === "and"
      ? { op: "and", left: { op: "or", left: c.left, right: c.right.left }, right: { op: "or", left: c.left, right: c.right.right } }
      : undefined,
  ),
  conditionLaw("De Morgan for &&", (c) =>
    c.op === "not" && c.operand.op === "and" ? { op: "or", left: { op: "not", operand: c.operand.left }, right: { op: "not", operand: c.operand.right } } : undefined,
  ),
  conditionLaw("De Morgan for ||", (c) =>
    c.op === "not" && c.operand.op === "or" ? { op: "and", left: { op: "not", operand: c.operand.left }, right: { op: "not", operand: c.operand.right } } : undefined,
  ),
  conditionLaw("double negation", (c) => ({ op: "not", operand: { op: "not", operand: c } })),
  conditionLaw("absorption", (c) => (c.op === "and" ? { op: "or", left: c, right: { op: "and", left: c, right: c.left } } : undefined)),
];

const PERMUTATION = invariant<LawInput, string[], number[]>("the order of the spans", {
  param: (input) => fc.shuffledSubarray([...input.spans.keys()], { minLength: input.spans.length, maxLength: input.spans.length }),
  change: (input, order) => ({ ...input, spans: order.map((i) => input.spans[i]!) }),
}) as Relation<LawInput, string[], unknown>;

describe("the laws of the evaluation", () => {
  it("holds the laws of && and || between span sets and in a span set", () => {
    for (const seed of SEEDS) checkRelations(spanSetIds, [...SET_LAWS, ...CONDITION_LAWS, PERMUTATION], lawInputs, { numRuns: 200, parameters: { seed } });
  });

  it("gives only spans that match a leaf of the expression: the walk of the store reads no other trace", () => {
    for (const seed of SEEDS)
      fc.assert(
        fc.property(lawInputs, ({ set, spans }) => {
          const leaves = traceqlLeaves(set);
          expect(traceqlSpans(set, spans).every((span) => leaves.some((leaf) => traceqlHolds(leaf, span)))).toBe(true);
        }),
        { seed, numRuns: 300 },
      );
  });

  it("finds in the store the traces that the evaluation in memory finds", () => {
    const stores = fc.record({ set: spansets(conditions(lawLeaf)), traces: fc.array(trace, { minLength: 1, maxLength: 4 }) });
    for (const seed of SEEDS)
      fc.assert(
        fc.property(stores, ({ set, traces: generated }) => {
          const number = (t: number, i: number): number => (t + 1) * 100 + i + 1;
          const specs = generated.flatMap((spans, t) =>
            spans.map(
              (span, i): SpanSpec => ({
                trace: t + 1,
                span: number(t, i),
                ...(span.parent === null ? {} : { parent: number(t, span.parent) }),
                service: span.service,
                name: span.name,
                kind: span.kind,
                statusCode: span.status,
                ...(span.statusMessage === "" ? {} : { statusMessage: span.statusMessage }),
                startMs: T0 + t * 1000 + i * 10,
                durationMs: span.durationNs / 1e6,
                bare: true,
                values: span.attributes as { readonly [key: string]: string | number | boolean },
                resource: span.resource as { readonly [key: string]: string },
              }),
            ),
          );
          // The same spans in memory, with the ids of the store
          const inMemory = generated.map((spans, t) =>
            spans.map((span, i): TraceqlSpan => ({
              ...span,
              spanId: spanId(number(t, i)),
              parentId: span.parent === null ? null : spanId(number(t, span.parent)),
              resource: { "service.name": span.service, ...span.resource },
            })),
          );
          const expected = inMemory
            .map((spans, t) => ({ trace: t + 1, set: traceqlSpans(set, spans) }))
            .filter((match) => match.set.length > 0)
            .reverse()
            .map((match) => [traceId(match.trace), match.set.length, match.set.slice(0, 3).map((span) => span.spanId)]);
          const store = seeded(specs);
          try {
            const answer = traceql(store.db, { ...ALL, query: traceqlText({ spans: set, select: [] }) });
            expect(answer.traces.map((view) => [view.traceId, view.matched, view.spanSet.map((span) => span.spanId)])).toEqual(expected);
          } finally {
            store.close();
          }
        }),
        { seed, numRuns: 60 },
      );
  });
});

describe("the telemetry of a query", () => {
  it("makes one client span with the names of the database conventions, and an error record for a refused query", async () => {
    const capture = captureTelemetry();
    const unregister = capture.register();
    const store = seeded();
    try {
      traceql(store.db, { ...ALL, query: "{ status = error }" });
      expect(() => traceql(store.db, { ...ALL, query: "{ status > error }" })).toThrow(TraceqlError);
      const spans = (await capture.spans()).filter((span) => span.name === "traceql spans");
      expect(
        spans.map((span) => [
          span.kind,
          span.attributes["db.system.name"],
          span.attributes["db.operation.name"],
          span.attributes["db.collection.name"],
          span.attributes["db.query.summary"],
          span.attributes["otel_sink.traceql.traces"],
          span.attributes["otel_sink.traceql.complete"],
          span.attributes["error.type"],
          span.status.code,
          span.events.map((event) => event.name),
        ]),
      ).toEqual([
        [SpanKind.CLIENT, "sqlite", "traceql", "spans", "traceql spans", 1, true, undefined, SpanStatusCode.UNSET, []],
        [SpanKind.CLIENT, "sqlite", "traceql", "spans", "traceql spans", undefined, undefined, "TraceqlError", SpanStatusCode.ERROR, ["exception"]],
      ]);
    } finally {
      store.close();
      unregister();
      await capture.shutdown();
    }
  });
});
