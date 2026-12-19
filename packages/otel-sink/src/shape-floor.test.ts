import { readFileSync } from "node:fs";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { trace as traceDetail } from "./query.ts";
import { FIXTURE_ORDERS, shapeFixture } from "./shape-fixture.test-util.ts";
import { SHAPE_FLOOR_TOLERANCE, traceShapeFloor } from "./shape-floor.ts";
import { TRACE_SHAPE_MEASURES, type TraceShapeReading } from "./shape.ts";
import type { Store } from "./store.ts";

/**
 * The floor of the fixture. A worse reading fails the gate. A better reading also fails it: copy the readings of the
 * message of the failure into this file.
 */
const FLOOR = JSON.parse(readFileSync(new URL("../test/shape-floor.json", import.meta.url), "utf8")) as { readonly readings: TraceShapeReading[] };

const stores: Store[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const row = (service: string, measure: string, value: number): TraceShapeReading => ({ service, measure, value });

describe("traceShapeFloor", () => {
  it("gives no difference when each reading equals its floor", () => {
    const floor = [row("api", "deep.share", 0.5), row("api", "orphans.share", 0.1)];
    expect(traceShapeFloor(floor, floor)).toEqual([]);
  });

  it("fails a reading that is worse than its floor, in the direction of its measure", () => {
    const floor = [row("api", "deep.share", 0.5), row("api", "orphans.share", 0.1)];
    const misses = traceShapeFloor([row("api", "deep.share", 0.4), row("api", "orphans.share", 0.2)], floor);
    expect(misses).toEqual([
      { kind: "below", service: "api", measure: "deep.share", better: "higher", floor: 0.5, value: 0.4 },
      { kind: "below", service: "api", measure: "orphans.share", better: "lower", floor: 0.1, value: 0.2 },
    ]);
  });

  it("fails a reading that is better than its floor, so that the floor goes up with each gain", () => {
    const misses = traceShapeFloor([row("api", "deep.share", 0.6), row("api", "orphans.share", 0)], [row("api", "deep.share", 0.5), row("api", "orphans.share", 0.1)]);
    expect(misses.map((miss) => [miss.kind, miss.measure])).toEqual([
      ["above", "deep.share"],
      ["above", "orphans.share"],
    ]);
  });

  it("fails a floor with no reading, and a reading with no floor", () => {
    const misses = traceShapeFloor([row("web", "deep.share", 1)], [row("api", "deep.share", 1)]);
    expect(misses).toEqual([
      { kind: "missing", service: "api", measure: "deep.share", better: "higher", floor: 1, value: null },
      { kind: "unfloored", service: "web", measure: "deep.share", better: "higher", floor: null, value: 1 },
    ]);
  });

  it("ignores a difference within the tolerance, and a measure that it does not know", () => {
    const misses = traceShapeFloor(
      [row("api", "deep.share", 0.5 + SHAPE_FLOOR_TOLERANCE / 2), row("api", "unknown", 3)],
      [row("api", "deep.share", 0.5), row("api", "unknown", 1)],
    );
    expect(misses).toEqual([]);
  });

  it("refuses two rows of one service and measure, and a value that is not finite", () => {
    expect(() => traceShapeFloor([row("api", "deep.share", 1), row("api", "deep.share", 1)], [])).toThrow(RangeError);
    expect(() => traceShapeFloor([], [row("api", "deep.share", Number.NaN)])).toThrow(RangeError);
  });

  it("passes only a reading equal to its floor, for each measure and each pair of values (property)", () => {
    const measure = fc.constantFrom(...TRACE_SHAPE_MEASURES);
    const value = fc.double({ min: 0, max: 100, noNaN: true });
    fc.assert(
      fc.property(measure, value, value, (m, read, floor) => {
        const misses = traceShapeFloor([row("api", m.id, read)], [row("api", m.id, floor)]);
        const gain = m.better === "higher" ? read - floor : floor - read;
        const expected = Math.abs(gain) <= SHAPE_FLOOR_TOLERANCE ? [] : [gain > 0 ? "above" : "below"];
        expect(misses.map((miss) => miss.kind)).toEqual(expected);
      }),
      { seed: 20261219 },
    );
  });
});

describe("the floor of the shape of the fixture", () => {
  it("holds each reading of the fixture at its floor", async () => {
    const fixture = await shapeFixture();
    stores.push(fixture.store);
    const misses = traceShapeFloor(fixture.readings, FLOOR.readings);
    expect(misses, `the readings of the fixture are ${JSON.stringify(fixture.readings, null, 2)}`).toEqual([]);
  });

  it("gives one trace across the two services for each call, and a link from each job to its request", async () => {
    const fixture = await shapeFixture();
    stores.push(fixture.store);
    expect(fixture.shape.traces).toBe(2 * FIXTURE_ORDERS);
    expect(fixture.shape.crossService).toBe(2 * FIXTURE_ORDERS);
    const jobs = fixture.store.db.prepare("SELECT trace_id FROM spans WHERE name = 'process orders'").all();
    expect(jobs).toHaveLength(FIXTURE_ORDERS);
    for (const job of jobs) {
      const detail = traceDetail(fixture.store.db, String(job["trace_id"]));
      const [link] = detail.spans.find((span) => span.name === "process orders")!.links;
      expect(link).toBeDefined();
      const request = traceDetail(fixture.store.db, link!.traceId).spans.find((span) => span.spanId === link!.spanId);
      expect(request).toMatchObject({ name: "GET /order", service: "shop", parentId: null });
    }
  });

  it("fails the floor when the calls send no traceparent", async () => {
    const fixture = await shapeFixture({ propagate: false });
    stores.push(fixture.store);
    const below = traceShapeFloor(fixture.readings, FLOOR.readings).filter((miss) => miss.kind === "below");
    expect(below.map((miss) => `${miss.service} ${miss.measure}`)).toEqual(
      expect.arrayContaining(["shop cross_service.share", "stock cross_service.share", "shop spans_per_trace.p50", "stock spans_per_trace.p50"]),
    );
  });
});
