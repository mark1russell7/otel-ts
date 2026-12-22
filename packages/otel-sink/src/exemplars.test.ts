import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import { embeddedProcess, localDev } from "@mark1russell7/service";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freePort, metrics, nanos, spanId, traceId, traces } from "./fixtures.test-util.ts";
import { declare } from "./index.ts";
import { LINKS, linkTarget, type Link } from "./links.ts";
import { MAX_POINT_EXEMPLARS, OtlpShapeError, pointRows, type OtlpExemplar } from "./otlp.ts";
import { points, type ExemplarView, type PointView, type SpanView, type TraceDetail } from "./query.ts";
import { openStore } from "./store.ts";

const NOW = Date.UTC(2026, 11, 2, 18);
const HOUR = 3_600_000;

const exemplar = (trace: number, value: number, timeMs: number): OtlpExemplar => ({
  timeUnixNano: nanos(timeMs),
  asDouble: value,
  traceId: traceId(trace),
  spanId: spanId(1),
});

const toTraces = LINKS.find((link) => link.from === "metrics" && link.to === "traces") as Link & { from: "metrics" };

describe("the gate of the link by exemplar", () => {
  let port = 0;
  let life: Awaited<ReturnType<ReturnType<typeof declare>["run"]>> | undefined;
  const get = async <T,>(path: string): Promise<T> => {
    const response = await fetch(`http://127.0.0.1:${String(port)}${path}`);
    expect(response.status, path).toBe(200);
    return (await response.json()) as T;
  };
  const post = (path: string, body: unknown) =>
    fetch(`http://127.0.0.1:${String(port)}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  beforeAll(async () => {
    port = await freePort();
    life = await declare({ port, probePort: await freePort(), profile: localDev, path: ":memory:", now: () => NOW }).run({ process: embeddedProcess() });
    // The traces 2 and 3 are one hour before the metric point, so the window of the link by time cannot reach them.
    // The trace 1 is in the window, but no exemplar names it.
    await post("/v1/traces", traces([
      { trace: 1, span: 1, startMs: NOW - 10_000, durationMs: 300, name: "GET /near" },
      { trace: 2, span: 1, startMs: NOW - HOUR, durationMs: 900, name: "GET /slow" },
      { trace: 3, span: 1, startMs: NOW - HOUR, durationMs: 50, name: "GET /fast" },
    ]));
    await post("/v1/metrics", metrics(NOW - 5_000, [exemplar(3, 0.05, NOW - HOUR), exemplar(2, 0.9, NOW - HOUR)]));
  });

  afterAll(async () => {
    await life?.shutdown("the test ended");
  });

  const pointOf = async (metric: string): Promise<PointView> => (await get<PointView[]>(`/api/points?name=${metric}&since=0`))[0] as PointView;

  it("gives the exemplars of a point, with the ids, the values and the times", async () => {
    expect((await pointOf("duration")).exemplars).toEqual([
      { timeMs: NOW - HOUR, value: 0.05, traceId: traceId(3), spanId: spanId(1), attributes: {} },
      { timeMs: NOW - HOUR, value: 0.9, traceId: traceId(2), spanId: spanId(1), attributes: {} },
    ]);
    // A point with no exemplar has no field.
    expect(await pointOf("requests")).not.toHaveProperty("exemplars");
  });

  it("follows a point with exemplars to the trace of its largest value, and to no other trace", async () => {
    const target = linkTarget(toTraces, await pointOf("duration"));
    expect(target).toBe(`/api/trace?id=${traceId(2)}`);
    expect((await get<TraceDetail>(target as string)).spans.map((span) => span.name)).toEqual(["GET /slow"]);
  });

  it("follows a point with no exemplar by resource and time", async () => {
    const target = linkTarget(toTraces, await pointOf("requests"));
    expect((await get<SpanView[]>(target as string)).map((span) => span.name)).toEqual(["GET /near"]);
  });

  it("holds the link from metrics to traces as exact, with the key exemplar", () => {
    expect(toTraces).toMatchObject({ key: "exemplar", precision: "exact", state: "live", fallback: "resource and time" });
  });

  it("answers 400 to an exemplar with an id that is not hex", async () => {
    const response = await post("/v1/metrics", metrics(NOW, [{ traceId: "not hex" }]));
    expect(response.status).toBe(400);
  });
});

describe("the exemplars of a point", () => {
  it("keeps only the exemplars with a trace id, with their attributes and their integer values", () => {
    const store = openStore(":memory:");
    try {
      const rows = pointRows(metrics(NOW, [
        { timeUnixNano: nanos(NOW), asDouble: 1 },
        { timeUnixNano: nanos(NOW), asInt: "7", traceId: traceId(4).toUpperCase(), filteredAttributes: [{ key: "enduser.id", value: { stringValue: "u1" } }] },
      ]));
      store.insert({ points: rows });
      const [point] = points(store.db, { name: "duration", sinceMs: 0, limit: 10 });
      expect(point?.exemplars).toEqual([{ timeMs: NOW, value: 7, traceId: traceId(4), spanId: null, attributes: { "enduser.id": "u1" } }]);
      // The point keeps its unit next to its exemplars: each column of the row holds its own text.
      expect({ ...store.db.prepare("SELECT unit, exemplars FROM points WHERE metric = 'duration'").get() }).toEqual({ unit: "s", exemplars: rows[1]?.exemplars });
      // The size of the store counts the text of the exemplars.
      const plain = openStore(":memory:");
      plain.insert({ points: pointRows(metrics(NOW)) });
      expect(store.sizes().points.bytes - plain.sizes().points.bytes).toBe(Buffer.byteLength(rows[1]?.exemplars ?? ""));
      plain.close();
    } finally {
      store.close();
    }
  });

  it("keeps at most the cap of exemplars of a point: an even spread of the values, with the smallest and the largest", () => {
    const store = openStore(":memory:");
    try {
      // 100 exemplars with the values 0 to 99, in an order that is not the order of the values
      const given = Array.from({ length: 100 }, (_, index) => exemplar(index + 1, (index * 37) % 100, NOW - index));
      store.insert({ points: pointRows(metrics(NOW, given)) });
      const [point] = points(store.db, { name: "duration", sinceMs: 0, limit: 10 });
      const values = (point?.exemplars ?? []).map((each) => each.value as number);
      expect(values).toHaveLength(MAX_POINT_EXEMPLARS);
      expect(values.toSorted((a, b) => a - b)).toEqual(Array.from({ length: MAX_POINT_EXEMPLARS }, (_, step) => Math.round((step * 99) / (MAX_POINT_EXEMPLARS - 1))));
      // The kept exemplars stay in the order of the export.
      const order = (value: number): number => given.findIndex((each) => each.asDouble === value);
      expect(values.map(order)).toEqual(values.map(order).toSorted((a, b) => a - b));
      // The link follows the exemplar of the largest value, as with each exemplar.
      expect(linkTarget(toTraces, point as PointView)).toBe(`/api/trace?id=${traceId(given.findIndex((each) => each.asDouble === 99) + 1)}`);
      // A point with the cap of exemplars or fewer keeps each of them.
      const few = pointRows(metrics(NOW, given.slice(0, MAX_POINT_EXEMPLARS)));
      expect(JSON.parse(few[1]?.exemplars ?? "[]")).toHaveLength(MAX_POINT_EXEMPLARS);
    } finally {
      store.close();
    }
  });

  it("refuses exemplars that are not a list", () => {
    expect(() => pointRows(metrics(NOW, {} as never))).toThrow(OtlpShapeError);
  });

  const exemplarView = fc.record({
    timeMs: fc.integer({ min: 0, max: 5 }),
    value: fc.option(fc.integer({ min: -3, max: 3 })),
    traceId: fc.integer({ min: 1, max: 1000 }).map(traceId),
    spanId: fc.constant(null),
    attributes: fc.constant({}),
  });

  for (const seed of seedsFrom(process.env["SEED"], [seedOf("sink-exemplar-link")]))
    it(`follows an exemplar that no other one beats in the value, then in the time (seed ${seed})`, () => {
      fc.assert(
        fc.property(fc.array(exemplarView, { minLength: 1, maxLength: 8 }), (exemplars: ExemplarView[]) => {
          const target = linkTarget(toTraces, { timeMs: NOW, service: "api", exemplars } as unknown as PointView);
          const rank = (each: ExemplarView): number => each.value ?? -Infinity;
          const followed = exemplars.filter((each) => target === `/api/trace?id=${each.traceId}`);
          return followed.some((best) => exemplars.every((each) => rank(best) > rank(each) || (rank(best) === rank(each) && best.timeMs >= each.timeMs)));
        }),
        { seed, numRuns: 200 },
      );
    });
});
