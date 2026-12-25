import { random, type Random } from "@mark1russell7/rigor-generators";
import { quantileSorted } from "@mark1russell7/rigor-statistics";
import { localDev } from "@mark1russell7/service";
import { findSecretShapesInValue, SECRET_SHAPES } from "@mark1russell7/text/redact";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { traces, type SpanSpec } from "./fixtures.test-util.ts";
import { declare } from "./index.ts";
import { spanRows } from "./otlp.ts";
import {
  CONVENTION_NAMESPACES,
  TRACE_SHAPE_MEASURES,
  traceShape,
  traceShapeReadings,
  type TraceShape,
  type TraceShapeView,
} from "./shape.ts";
import { openStore, type Store } from "./store.ts";
import { startSink } from "../test/sink.test-util.ts";

const T0 = 1_700_000_000_000;
const ALL = { sinceMs: 0, limit: 50 };
/** A text with the shape of a classic token of GitHub. It is not a real token. */
const TOKEN = `ghp_${"a".repeat(36)}`;

const count = (n: number, of: number) => ({ count: n, share: n / of });
/** A count of 0 of 0 records: its share is 0 */
const NONE = { count: 0, share: 0 };

/**
 * The spans of three services. Trace 1 has three spans of api and payments. Trace 2 has one span of api, with a
 * prefix of a token but no full token. Trace 3 has one span of api with an RPC attribute, and its parent is not in the
 * store. Trace 4 has two spans of web with no attribute of the conventions, and with a token in a value and in a key.
 */
const SPANS: readonly SpanSpec[] = [
  { trace: 1, span: 1, startMs: T0, durationMs: 900 },
  { trace: 1, span: 2, parent: 1, startMs: T0 + 100, durationMs: 50 },
  { trace: 1, span: 3, parent: 1, startMs: T0 + 200, durationMs: 700, service: "payments" },
  { trace: 2, span: 4, startMs: T0 + 2000, durationMs: 40, bare: true, attributes: { note: "ghp_short" } },
  { trace: 3, span: 5, parent: 99, startMs: T0 + 3000, durationMs: 1, bare: true, attributes: { "rpc.method": "Get" } },
  { trace: 4, span: 6, startMs: T0 + 4000, durationMs: 5, service: "web", bare: true, attributes: { note: `a ${TOKEN} and Bearer ${"x".repeat(24)}` } },
  {
    trace: 4,
    span: 7,
    parent: 6,
    startMs: T0 + 4001,
    durationMs: 1,
    service: "web",
    bare: true,
    attributes: { [`ghp_${"b".repeat(36)}`]: "a key", copy: ',"http.request.method":"GET"' },
  },
];

function seeded(spans: readonly SpanSpec[] = SPANS): Store {
  const store = openStore(":memory:");
  store.insert({ spans: spanRows(traces(spans)) });
  return store;
}

describe("traceShape", () => {
  it("gives the depth, the orphans, the traces across services, the conventions and the secrets of each service", () => {
    const store = seeded();
    try {
      const shape = traceShape(store.db, ALL);
      expect(shape.traces).toBe(4);
      expect(shape.crossService).toBe(1);
      expect(shape.services).toEqual([
        {
          service: "api",
          spans: 4,
          traces: 3,
          // The sizes are 1, 1 and 3: the 0.9 quantile is 1 + 0.8 × 2
          spansPerTrace: { p50: 1, p90: 2.6 },
          deep: count(1, 3),
          crossService: count(1, 3),
          orphans: count(1, 4),
          conventions: count(3, 4),
          secrets: 0,
          linked: count(0, 4),
          danglingLinks: NONE,
          untypedErrors: NONE,
        },
        {
          service: "payments",
          spans: 1,
          traces: 1,
          spansPerTrace: { p50: 3, p90: 3 },
          deep: count(1, 1),
          crossService: count(1, 1),
          orphans: count(0, 1),
          conventions: count(1, 1),
          secrets: 0,
          linked: count(0, 1),
          danglingLinks: NONE,
          untypedErrors: NONE,
        },
        {
          service: "web",
          spans: 2,
          traces: 1,
          spansPerTrace: { p50: 2, p90: 2 },
          deep: count(1, 1),
          crossService: count(0, 1),
          orphans: count(0, 2),
          conventions: count(0, 2),
          // One value with two tokens counts one time, and one key holds a token
          secrets: 2,
          linked: count(0, 2),
          danglingLinks: NONE,
          untypedErrors: NONE,
        },
      ]);
    } finally {
      store.close();
    }
  });

  it("counts the linked spans of each service, and the links that name a span that is not in the store", () => {
    // A request of api, a job of worker with a link to it and a link to a span that no exporter sent, and a job of
    // worker with one link and a child span with one link. The spans of worker start after the request.
    const store = seeded([
      { trace: 10, span: 10, startMs: T0, durationMs: 5 },
      { trace: 11, span: 11, startMs: T0 + 1000, durationMs: 5, service: "worker", links: [{ trace: 10, span: 10 }, { trace: 98, span: 99 }] },
      { trace: 12, span: 12, startMs: T0 + 1000, durationMs: 5, service: "worker", links: [{ trace: 10, span: 10 }] },
      { trace: 12, span: 13, parent: 12, startMs: T0 + 1002, durationMs: 1, service: "worker", links: [{ trace: 10, span: 10 }] },
    ]);
    try {
      const worker = { linked: count(3, 3), danglingLinks: count(1, 4) };
      const all = traceShape(store.db, ALL).services;
      expect(all.map((view) => [view.service, view.linked, view.danglingLinks])).toEqual([
        ["api", count(0, 1), NONE],
        ["worker", worker.linked, worker.danglingLinks],
      ]);
      // The request starts before the window, and its row in the store keeps the links to it known
      const late = traceShape(store.db, { sinceMs: T0 + 500, limit: 50 }).services;
      expect(late.map((view) => [view.service, view.linked, view.danglingLinks])).toEqual([["worker", worker.linked, worker.danglingLinks]]);
      // The end of the window holds the links too: the child span and its link start after it
      const early = traceShape(store.db, { ...ALL, service: "worker", untilMs: T0 + 1001 }).services;
      expect(early.map((view) => [view.service, view.linked, view.danglingLinks])).toEqual([["worker", count(2, 2), count(1, 3)]]);
    } finally {
      store.close();
    }
  });

  it("counts the failed spans with no error.type, as a share of the failed spans of the service", () => {
    const store = seeded([
      { trace: 1, span: 1, startMs: T0, durationMs: 5, error: true },
      { trace: 1, span: 2, parent: 1, startMs: T0 + 1, durationMs: 5, error: true, attributes: { "error.type": "busy" } },
      { trace: 1, span: 3, parent: 1, startMs: T0 + 2, durationMs: 5, error: true, attributes: { "error.type": "" } },
      // This span did not fail, so its missing type does not count
      { trace: 1, span: 4, parent: 1, startMs: T0 + 3, durationMs: 5 },
      { trace: 1, span: 5, parent: 1, startMs: T0 + 4, durationMs: 5, service: "typed", error: true, attributes: { "error.type": "timeout" } },
      { trace: 1, span: 6, parent: 1, startMs: T0 + 5, durationMs: 5, service: "well" },
    ]);
    try {
      const { services } = traceShape(store.db, ALL);
      expect(services.map((view) => [view.service, view.untypedErrors])).toEqual([
        ["api", count(2, 3)],
        ["typed", count(0, 1)],
        ["well", NONE],
      ]);
    } finally {
      store.close();
    }
  });

  it("counts a parent before the window as known, and only the spans of a trace in the window", () => {
    const store = seeded();
    try {
      const api = traceShape(store.db, { sinceMs: T0 + 50, limit: 50 }).services[0];
      expect(api?.service).toBe("api");
      expect(api?.spans).toBe(3);
      expect(api?.orphans).toEqual(count(1, 3));
      // Trace 1 has two spans in the window: span 2 of api and span 3 of payments
      expect(api?.spansPerTrace).toEqual({ p50: 1, p90: 1.8 });
    } finally {
      store.close();
    }
  });

  it("takes the service, the end of the window and the limit", () => {
    const store = seeded();
    try {
      const payments = traceShape(store.db, { ...ALL, service: "payments" });
      expect(payments.traces).toBe(1);
      expect(payments.crossService).toBe(1);
      expect(payments.services.map((view) => [view.service, view.spansPerTrace.p50])).toEqual([["payments", 3]]);
      const early = traceShape(store.db, { ...ALL, untilMs: T0 + 150 });
      expect(early.services.map((view) => [view.service, view.spans, view.traces, view.spansPerTrace.p50])).toEqual([["api", 2, 1, 2]]);
      const first = traceShape(store.db, { ...ALL, limit: 1 });
      expect(first.services.map((view) => view.service)).toEqual(["api"]);
      expect(first.traces).toBe(4);
      expect(traceShape(store.db, { ...ALL, service: "other" })).toEqual({ traces: 0, crossService: 0, services: [] });
    } finally {
      store.close();
    }
  });

  it("takes the namespaces and the shapes as options", () => {
    const store = seeded();
    try {
      const shape = traceShape(store.db, ALL, { namespaces: ["rpc"], shapes: [] });
      expect(shape.services.map((view) => [view.service, view.conventions.count, view.secrets])).toEqual([
        ["api", 1, 0],
        ["payments", 0, 0],
        ["web", 0, 0],
      ]);
      expect(traceShape(store.db, ALL, { namespaces: [] }).services.map((view) => view.conventions.count)).toEqual([0, 0, 0]);
    } finally {
      store.close();
    }
  });

  it("finds a token of a shape with no anchor, with no filter in SQLite", () => {
    const store = seeded();
    try {
      const shape = { id: "no-anchor", label: "a test shape", pattern: /short/ };
      expect(traceShape(store.db, ALL, { shapes: [shape] }).services.map((view) => view.secrets)).toEqual([1, 0, 0]);
    } finally {
      store.close();
    }
  });

  it("keeps in SQLite only the spans with an anchor of a shape, and reads the anchors from the shape", () => {
    const store = seeded();
    try {
      const secrets = (anchors: readonly string[]) =>
        traceShape(store.db, ALL, { shapes: [{ id: "with-anchors", label: "a test shape", pattern: /short/, anchors }] }).services.map((view) => view.secrets);
      expect(secrets(["SHORT"])).toEqual([1, 0, 0]);
      expect(secrets(["a text of no span"])).toEqual([0, 0, 0]);
      expect(secrets([])).toEqual([1, 0, 0]);
    } finally {
      store.close();
    }
  });

  it("reads the spans through an index, with no scan of all the spans", () => {
    const store = seeded();
    try {
      const statements: string[] = [];
      const db = new Proxy(store.db, {
        get: (target, key) => {
          if (key === "prepare")
            return (sql: string) => {
              statements.push(sql);
              return target.prepare(sql);
            };
          const value: unknown = Reflect.get(target, key);
          return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      });
      for (const window of [ALL, { ...ALL, service: "api" }, { ...ALL, untilMs: T0 + 150 }, { ...ALL, service: "api", untilMs: T0 + 150 }]) traceShape(db, window);
      expect(statements.length).toBeGreaterThanOrEqual(12);
      for (const sql of statements) {
        const params = Array.from({ length: (sql.match(/\?/g) ?? []).length }, () => "0");
        const plan = store.db
          .prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .all(...params)
          .map((row) => String(row["detail"]));
        expect(
          plan.filter((line) => /^SCAN spans\b/.test(line)),
          sql,
        ).toEqual([]);
      }
    } finally {
      store.close();
    }
  });

  it("has the namespaces of HTTP, RPC, databases and messaging", () => {
    expect(CONVENTION_NAMESPACES).toEqual(["http", "rpc", "db", "messaging"]);
  });
});

describe("the anchors of the catalog of shapes", () => {
  // One shape with no anchor turns the filter in SQLite off, and then the shapes examine each span of the window. The
  // home of the shapes tests that each match holds an anchor.
  it("has an anchor for each shape, so the filter stays on", () => {
    expect(SECRET_SHAPES.length).toBeGreaterThan(0);
    expect(SECRET_SHAPES.filter((shape) => (shape.anchors ?? []).length === 0).map((shape) => shape.id)).toEqual([]);
  });
});

/** The keys and the values of the attributes of the seeded spans */
const POOL: readonly (readonly [string, string])[] = [
  ["http.request.method", "GET"],
  ["rpc.method", "Get"],
  ["db.system.name", "sqlite"],
  ["messaging.system", "kafka"],
  ["note", "plain"],
  ["note", TOKEN],
  ["note", `Bearer ${"y".repeat(30)}`],
  ["note", ',"http.request.method":"GET"'],
  [TOKEN, "a key"],
  ["note", "ghp_short"],
];

/**
 * A store of seeded traces: some spans start before the window, some name a parent that is not in the store, and some
 * have links to earlier spans or to spans that are not in the store
 */
const drawSpans = (r: Random): SpanSpec[] => {
  const spans: SpanSpec[] = [];
  const earlier: { trace: number; span: number }[] = [];
  let id = 1;
  const traceCount = r.int(1, 12);
  for (let trace = 1; trace <= traceCount; trace += 1) {
    const ids: number[] = [];
    for (let n = r.int(1, 6); n > 0; n -= 1) {
      const span = id;
      id += 1;
      const parent = ids.length > 0 && r.chance(0.7) ? r.pick(ids) : r.chance(0.2) ? 100_000 + span : undefined;
      const attributes = Object.fromEntries(r.sample(POOL, r.int(0, 3)));
      // An empty type is no type, and a type on a span that did not fail does not count
      if (r.chance(0.4)) attributes["error.type"] = r.pick(["busy", "TypeError", ""]);
      const causes = r.chance(0.3) ? [...(earlier.length > 0 ? r.sample(earlier, r.int(0, Math.min(2, earlier.length))) : []), ...(r.chance(0.4) ? [{ trace: 900_000 + span, span }] : [])] : [];
      spans.push({
        trace,
        span,
        ...(parent === undefined ? {} : { parent }),
        startMs: T0 + r.int(-5, 20) * 1000,
        durationMs: 1,
        service: r.pick(["a", "b", "c"]),
        bare: true,
        attributes,
        statusCode: r.pick([0, 1, 2]),
        ...(causes.length === 0 ? {} : { links: causes }),
      });
      ids.push(span);
      earlier.push({ trace, span });
    }
  }
  return spans;
};

/** The shape of the seeded spans by a direct count in JavaScript, with no SQL */
const modelShape = (spans: readonly SpanSpec[], sinceMs: number): TraceShape => {
  const inWindow = spans.filter((span) => span.startMs >= sinceMs);
  const known = new Set(spans.map((span) => `${String(span.trace)}/${String(span.span)}`));
  const services = [...new Set(inWindow.map((span) => span.service ?? "api"))].toSorted();
  const traceIds = [...new Set(inWindow.map((span) => span.trace))];
  const sizeOf = (trace: number): number => inWindow.filter((span) => span.trace === trace).length;
  const crosses = (trace: number): boolean => new Set(inWindow.filter((span) => span.trace === trace).map((span) => span.service)).size >= 2;
  const views = services.map((service): TraceShapeView => {
    const mine = inWindow.filter((span) => span.service === service);
    const ids = [...new Set(mine.map((span) => span.trace))];
    const sizes = ids.map(sizeOf).toSorted((a, b) => a - b);
    const orphans = mine.filter((span) => span.parent !== undefined && !known.has(`${String(span.trace)}/${String(span.parent)}`)).length;
    const conventional = mine.filter((span) => Object.keys(span.attributes ?? {}).some((key) => CONVENTION_NAMESPACES.includes(key.split(".")[0] ?? ""))).length;
    const failed = mine.filter((span) => span.statusCode === 2);
    const untyped = failed.filter((span) => (span.attributes?.["error.type"] ?? "") === "").length;
    const links = mine.flatMap((span) => span.links ?? []);
    const dangling = links.filter((link) => !known.has(`${String(link.trace)}/${String(link.span)}`)).length;
    const secrets = mine.reduce(
      (total, span) => total + new Set(findSecretShapesInValue(span.attributes ?? {}).map((match) => JSON.stringify([match.inKey, ...match.path]))).size,
      0,
    );
    return {
      service,
      spans: mine.length,
      traces: ids.length,
      spansPerTrace: { p50: quantileSorted(sizes, 0.5), p90: quantileSorted(sizes, 0.9) },
      deep: count(sizes.filter((size) => size >= 2).length, ids.length),
      crossService: count(ids.filter(crosses).length, ids.length),
      orphans: count(orphans, mine.length),
      conventions: count(conventional, mine.length),
      secrets,
      linked: count(mine.filter((span) => (span.links ?? []).length > 0).length, mine.length),
      danglingLinks: links.length === 0 ? NONE : count(dangling, links.length),
      untypedErrors: failed.length === 0 ? NONE : count(untyped, failed.length),
    };
  });
  return { traces: traceIds.length, crossService: traceIds.filter(crosses).length, services: views };
};

describe("traceShape on seeded traces", () => {
  it("agrees with a direct count in JavaScript", () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      const r = random(`trace-shape/${String(seed)}`);
      const spans = drawSpans(r);
      const store = seeded(spans);
      try {
        expect(traceShape(store.db, ALL), `seed ${String(r.seed)}`).toEqual(modelShape(spans, 0));
        expect(traceShape(store.db, { sinceMs: T0, limit: 50 }), `seed ${String(r.seed)}`).toEqual(modelShape(spans, T0));
      } finally {
        store.close();
      }
    }
  });
});

describe("traceShapeReadings", () => {
  it("gives one reading for each service and each measure, with the direction of each gain in the catalog", () => {
    const store = seeded();
    try {
      const readings = traceShapeReadings(traceShape(store.db, ALL));
      expect(readings).toHaveLength(3 * TRACE_SHAPE_MEASURES.length);
      expect(readings.filter((reading) => reading.service === "api")).toEqual([
        { service: "api", measure: "spans_per_trace.p50", value: 1 },
        { service: "api", measure: "spans_per_trace.p90", value: 2.6 },
        { service: "api", measure: "deep.share", value: 1 / 3 },
        { service: "api", measure: "cross_service.share", value: 1 / 3 },
        { service: "api", measure: "orphans.share", value: 1 / 4 },
        { service: "api", measure: "conventions.share", value: 3 / 4 },
        { service: "api", measure: "secrets.count", value: 0 },
      ]);
      expect(TRACE_SHAPE_MEASURES.filter((measure) => measure.better === "lower").map((measure) => measure.id)).toEqual(["orphans.share", "secrets.count"]);
    } finally {
      store.close();
    }
  });
});

describe("GET /api/trace-shape", () => {
  const NOW = Date.UTC(2026, 11, 6, 12);
  let port = 0;
  let life: Awaited<ReturnType<ReturnType<typeof declare>["run"]>> | undefined;
  const url = (path: string): string => `http://127.0.0.1:${String(port)}${path}`;

  beforeAll(async () => {
    ({ life, port } = await startSink({ profile: localDev, path: ":memory:", now: () => NOW }));
    // A trace of two services in the last hour, and one span from before it
    await fetch(url("/v1/traces"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(
        traces([
          { trace: 1, span: 1, startMs: NOW - 10_000, durationMs: 300 },
          { trace: 1, span: 2, parent: 1, startMs: NOW - 9_900, durationMs: 100, service: "payments" },
          { trace: 2, span: 3, startMs: NOW - 2 * 3_600_000, durationMs: 100 },
        ]),
      ),
    });
  });

  afterAll(async () => {
    await life?.shutdown("the test ended");
  });

  it("gives the shape of the traces of the last hour", async () => {
    const response = await fetch(url("/api/trace-shape"));
    expect(response.status).toBe(200);
    const shape = (await response.json()) as TraceShape;
    expect(shape.traces).toBe(1);
    expect(shape.crossService).toBe(1);
    expect(shape.services.map((view) => [view.service, view.spans, view.spansPerTrace.p50, view.crossService.share])).toEqual([
      ["api", 1, 2, 1],
      ["payments", 1, 2, 1],
    ]);
  });

  it("takes the window and the service of the query string", async () => {
    const shape = (await (await fetch(url("/api/trace-shape?since=0&service=api"))).json()) as TraceShape;
    expect(shape.services.map((view) => [view.service, view.spans, view.traces])).toEqual([["api", 2, 2]]);
  });

  it("refuses bad parameters with a list of the problems", async () => {
    for (const path of ["/api/trace-shape?since=10&until=5", "/api/trace-shape?limit=0"]) {
      const response = await fetch(url(path));
      expect(response.status, path).toBe(400);
      expect(((await response.json()) as { problems: string[] }).problems.length, path).toBeGreaterThan(0);
    }
  });
});
