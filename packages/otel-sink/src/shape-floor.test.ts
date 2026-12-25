import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { TraceShape, TraceShapeView } from "./shape.ts";
import { CROSS_SERVICE_TRACES, TRACE_SHAPE_FLOOR_MEASURES, traceShapeBreaks, traceShapeGains, type TraceShapeFloor } from "./shape-floor.ts";

const share = (count: number, of: number) => ({ count, share: of === 0 ? 0 : count / of });

/** The links of the spans of a service: the linked spans, their links and the links to a span that is not in the store */
interface LinkCounts {
  readonly linked: number;
  readonly links: number;
  readonly dangling: number;
}

const NO_LINKS: LinkCounts = { linked: 0, links: 0, dangling: 0 };

/** A row of a service with `traces` traces, of which `deep` have 2 or more spans */
const view = (
  service: string,
  traces: number,
  deep: number,
  crosses: number,
  orphans: number,
  spans: number,
  links: LinkCounts = NO_LINKS,
  errors: { readonly failed: number; readonly untyped: number } = { failed: 0, untyped: 0 },
): TraceShapeView => ({
  service,
  spans,
  traces,
  spansPerTrace: { p50: deep * 2 > traces ? 2 : 1, p90: deep > 0 ? 2 : 1 },
  deep: share(deep, traces),
  crossService: share(crosses, traces),
  orphans: share(orphans, spans),
  conventions: share(spans, spans),
  secrets: 0,
  linked: share(links.linked, spans),
  danglingLinks: share(links.dangling, links.links),
  untypedErrors: share(errors.untyped, errors.failed),
});

/**
 * The shape of a fixture: front makes 4 traces, each with a call to back, and back has 1 orphan. 2 spans of front have
 * a link each, and 1 of these links names a span that is not in the store. 4 spans of front failed, and 1 of them has no
 * `error.type`.
 */
const SHAPE: TraceShape = {
  traces: 4,
  crossService: 4,
  services: [view("back", 4, 4, 4, 1, 8), view("front", 4, 4, 4, 0, 12, { linked: 2, links: 2, dangling: 1 }, { failed: 4, untyped: 1 })],
};

describe("traceShapeBreaks", () => {
  it("passes a shape at or above each floor", () => {
    const floors: TraceShapeFloor[] = [
      { service: "front", measure: "deep.share", limit: 1 },
      { service: "back", measure: "deep.share", limit: 1 },
      { service: "back", measure: "orphans.count", limit: 1 },
      { service: "front", measure: "orphans.count", limit: 0 },
      { service: "front", measure: "cross_service.count", limit: 4 },
    ];
    expect(traceShapeBreaks(SHAPE, { crossService: 4, services: floors })).toEqual([]);
  });

  it("gives each value that is worse than its floor, with the floor of the traces across services first", () => {
    const breaks = traceShapeBreaks(SHAPE, {
      services: [
        { service: "back", measure: "orphans.count", limit: 0 },
        { service: "front", measure: "deep.count", limit: 5 },
        { service: "front", measure: "orphans.share", limit: 0 },
      ],
      crossService: 5,
    });
    expect(breaks).toEqual([
      { service: null, measure: CROSS_SERVICE_TRACES, better: "higher", limit: 5, value: 4 },
      { service: "back", measure: "orphans.count", better: "lower", limit: 0, value: 1 },
      { service: "front", measure: "deep.count", better: "higher", limit: 5, value: 4 },
    ]);
  });

  it("breaks each floor of a service with no spans in the window, with the value null", () => {
    const breaks = traceShapeBreaks(SHAPE, {
      services: [
        { service: "cart", measure: "orphans.count", limit: 0 },
        { service: "cart", measure: "deep.share", limit: 0 },
      ],
    });
    // A floor of `lower` at 0 passes each real value, but a silent service is not a pass
    expect(breaks).toEqual([
      { service: "cart", measure: "orphans.count", better: "lower", limit: 0, value: null },
      { service: "cart", measure: "deep.share", better: "higher", limit: 0, value: null },
    ]);
  });

  it("throws for a floor with an unknown measure or a limit that is not finite", () => {
    expect(() => traceShapeBreaks(SHAPE, { services: [{ service: "front", measure: "deep.shares", limit: 1 }] })).toThrow(RangeError);
    expect(() => traceShapeBreaks(SHAPE, { services: [{ service: "front", measure: "deep.share", limit: Number.NaN }] })).toThrow(RangeError);
    expect(() => traceShapeBreaks(SHAPE, { crossService: Number.POSITIVE_INFINITY })).toThrow(RangeError);
  });

  it("passes an empty shape with no floors, and fails it on the floor of the traces across services", () => {
    const empty: TraceShape = { traces: 0, crossService: 0, services: [] };
    expect(traceShapeBreaks(empty, {})).toEqual([]);
    expect(traceShapeBreaks(empty, { crossService: 1 })).toHaveLength(1);
  });

  it("names each measure one time, with the counts that a ratchet does not read", () => {
    const ids = TRACE_SHAPE_FLOOR_MEASURES.map((measure) => measure.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(
      expect.arrayContaining(["deep.share", "deep.count", "cross_service.count", "orphans.count", "orphans.share", "linked.count", "dangling_links.count", "untyped_errors.count", "untyped_errors.share"]),
    );
  });

  it("reads the failed spans with no error.type, and passes a service with no failed span", () => {
    const floors = (service: string): TraceShapeFloor[] => [
      { service, measure: "untyped_errors.count", limit: 0 },
      { service, measure: "untyped_errors.share", limit: 0.2 },
    ];
    expect(traceShapeBreaks(SHAPE, { services: [...floors("back"), ...floors("front")] })).toEqual([
      { service: "front", measure: "untyped_errors.count", better: "lower", limit: 0, value: 1 },
      { service: "front", measure: "untyped_errors.share", better: "lower", limit: 0.2, value: 0.25 },
    ]);
  });

  it("reads the linked spans and the dangling links of a service", () => {
    const breaks = traceShapeBreaks(SHAPE, {
      services: [
        { service: "front", measure: "linked.count", limit: 3 },
        { service: "front", measure: "dangling_links.count", limit: 0 },
        { service: "back", measure: "linked.count", limit: 0 },
        { service: "back", measure: "dangling_links.count", limit: 0 },
      ],
    });
    expect(breaks).toEqual([
      { service: "front", measure: "linked.count", better: "higher", limit: 3, value: 2 },
      { service: "front", measure: "dangling_links.count", better: "lower", limit: 0, value: 1 },
    ]);
  });
});

describe("traceShapeGains", () => {
  it("gives no gain when each value is at its floor", () => {
    const floors: TraceShapeFloor[] = [
      { service: "front", measure: "deep.share", limit: 1 },
      { service: "front", measure: "linked.count", limit: 2 },
      { service: "back", measure: "orphans.count", limit: 1 },
    ];
    expect(traceShapeGains(SHAPE, { crossService: 4, services: floors })).toEqual([]);
  });

  it("gives each value that is better than its floor, in the direction of its measure, with the floor of the traces across services first", () => {
    const gains = traceShapeGains(SHAPE, {
      services: [
        { service: "front", measure: "linked.count", limit: 1 },
        { service: "back", measure: "orphans.count", limit: 2 },
        { service: "front", measure: "deep.count", limit: 5 },
      ],
      crossService: 3,
    });
    expect(gains).toEqual([
      { service: null, measure: CROSS_SERVICE_TRACES, better: "higher", limit: 3, value: 4 },
      { service: "front", measure: "linked.count", better: "higher", limit: 1, value: 2 },
      { service: "back", measure: "orphans.count", better: "lower", limit: 2, value: 1 },
    ]);
  });

  it("gives no gain for a service with no spans, and throws for a floor that traceShapeBreaks refuses", () => {
    expect(traceShapeGains(SHAPE, { services: [{ service: "cart", measure: "orphans.count", limit: 5 }] })).toEqual([]);
    expect(() => traceShapeGains(SHAPE, { services: [{ service: "front", measure: "deep.shares", limit: 1 }] })).toThrow(RangeError);
    expect(() => traceShapeGains(SHAPE, { crossService: Number.NaN })).toThrow(RangeError);
  });
});

const SEEDS = seedsFrom(process.env["SEED"], [seedOf("shape-floor"), seedOf("shape-floor-2")]);

/** A shape of 1 to 4 services with counts that agree */
const shapes: fc.Arbitrary<TraceShape> = fc
  .uniqueArray(
    fc
      .record({ traces: fc.integer({ min: 1, max: 40 }), spansEach: fc.integer({ min: 1, max: 6 }) })
      .chain(({ traces, spansEach }) =>
        fc.record({
          traces: fc.constant(traces),
          deep: fc.integer({ min: 0, max: traces }),
          crosses: fc.integer({ min: 0, max: traces }),
          spans: fc.constant(traces * spansEach),
          orphans: fc.integer({ min: 0, max: traces * spansEach }),
          links: fc
            .integer({ min: 0, max: traces * spansEach })
            .chain((linked) => fc.integer({ min: linked, max: 2 * linked }).chain((links) => fc.record({ linked: fc.constant(linked), links: fc.constant(links), dangling: fc.integer({ min: 0, max: links }) }))),
          name: fc.constantFrom("a", "b", "c", "d"),
        }),
      ),
    { minLength: 1, maxLength: 4, selector: (row) => row.name },
  )
  .map((rows) => {
    const services = rows.map((row) => view(row.name, row.traces, row.deep, row.crosses, row.orphans, row.spans, row.links));
    return { traces: Math.max(...rows.map((row) => row.traces)), crossService: Math.max(...rows.map((row) => row.crosses)), services };
  });

/** A service of a shape and a measure that a floor can name */
const pick = (shape: TraceShape) =>
  fc.record({ view: fc.constantFrom(...shape.services), measure: fc.constantFrom(...TRACE_SHAPE_FLOOR_MEASURES) });

describe("traceShapeBreaks: properties", () => {
  it("passes a floor at the value of the shape, and a floor that is worse than the value", () => {
    for (const seed of SEEDS)
      fc.assert(
        fc.property(
          shapes.chain((shape) => fc.tuple(fc.constant(shape), pick(shape), fc.double({ min: 0, max: 5, noNaN: true }))),
          ([shape, { view, measure }, slack]) => {
            const value = measure.read(view);
            const worseLimit = measure.better === "higher" ? value - slack : value + slack;
            const floors = [
              { service: view.service, measure: measure.id, limit: value },
              { service: view.service, measure: measure.id, limit: worseLimit },
            ];
            expect(traceShapeBreaks(shape, { services: floors, crossService: shape.crossService })).toEqual([]);
          },
        ),
        { seed, numRuns: 200 },
      );
  });

  it("breaks a floor that is better than the value, with the value and the direction of the measure", () => {
    for (const seed of SEEDS)
      fc.assert(
        fc.property(
          shapes.chain((shape) => fc.tuple(fc.constant(shape), pick(shape), fc.double({ min: 0.001, max: 5, noNaN: true }))),
          ([shape, { view, measure }, step]) => {
            const value = measure.read(view);
            const limit = measure.better === "higher" ? value + step : value - step;
            expect(traceShapeBreaks(shape, { services: [{ service: view.service, measure: measure.id, limit }] })).toEqual([
              { service: view.service, measure: measure.id, better: measure.better, limit, value },
            ]);
          },
        ),
        { seed, numRuns: 200 },
      );
  });

  it("gives each floor of a service with spans as a break, as a gain, or as neither when the floor equals the value", () => {
    for (const seed of SEEDS)
      fc.assert(
        fc.property(
          shapes.chain((shape) => fc.tuple(fc.constant(shape), pick(shape), fc.double({ min: -1, max: 50, noNaN: true }), fc.boolean())),
          ([shape, { view, measure }, other, atValue]) => {
            const value = measure.read(view);
            const limit = atValue ? value : other;
            const floors = { services: [{ service: view.service, measure: measure.id, limit }] };
            const breaks = traceShapeBreaks(shape, floors);
            const gains = traceShapeGains(shape, floors);
            const delta = measure.better === "higher" ? value - limit : limit - value;
            expect([breaks.length, gains.length]).toEqual(delta === 0 ? [0, 0] : delta < 0 ? [1, 0] : [0, 1]);
          },
        ),
        { seed, numRuns: 200 },
      );
  });

  it("gives the breaks of a list of floors as the breaks of each floor alone, in the order of the list", () => {
    for (const seed of SEEDS)
      fc.assert(
        fc.property(
          shapes.chain((shape) =>
            fc.tuple(
              fc.constant(shape),
              fc.array(
                pick(shape).chain(({ view, measure }) =>
                  fc.record({ service: fc.constant(view.service), measure: fc.constant(measure.id), limit: fc.double({ min: -1, max: 50, noNaN: true }) }),
                ),
                { maxLength: 8 },
              ),
            ),
          ),
          ([shape, floors]) => {
            const alone = floors.flatMap((floor) => traceShapeBreaks(shape, { services: [floor] }));
            expect(traceShapeBreaks(shape, { services: floors })).toEqual(alone);
          },
        ),
        { seed, numRuns: 200 },
      );
  });
});
