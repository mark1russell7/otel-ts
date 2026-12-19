/**
 * The floor of the shape of the traces of a fixture. A CI test makes the traces of a fixture with the real
 * instrumentation, reads their shape, and compares each reading with a floor that the repository keeps. The floor is a
 * ratchet in the repository: a worse reading fails the test, and a better reading also fails it until the floor gets
 * the new value. Thus each gain of the shape stays, and a change that adds a shape also adds its floor.
 */
import { type ShapeDirection, TRACE_SHAPE_MEASURES, type TraceShapeMeasure, type TraceShapeReading } from "./shape.ts";

/** The kind of a difference between the readings and the floor */
export type TraceShapeFloorKind =
  /** The reading is worse than the floor: a loss */
  | "below"
  /** The reading is better than the floor: raise the floor to the reading */
  | "above"
  /** The floor has a value, and the readings have no value: a service or a measure stopped */
  | "missing"
  /** The readings have a value, and the floor has no value: add the reading to the floor */
  | "unfloored";

/** One difference between the readings and the floor */
export interface TraceShapeFloorMiss {
  readonly kind: TraceShapeFloorKind;
  readonly service: string;
  /** The `id` of a measure of `TRACE_SHAPE_MEASURES` */
  readonly measure: string;
  readonly better: ShapeDirection;
  /** The value of the floor, or null for the kind `unfloored` */
  readonly floor: number | null;
  /** The value of the reading, or null for the kind `missing` */
  readonly value: number | null;
}

/** The largest difference that is not a change: the error of the arithmetic of the shares */
export const SHAPE_FLOOR_TOLERANCE = 1e-9;

const keyOf = (row: TraceShapeReading): string => JSON.stringify([row.service, row.measure]);

/** This function gives the rows of a list by their service and measure. It refuses a list with two rows of one key. */
const byKey = (rows: readonly TraceShapeReading[], name: string): Map<string, TraceShapeReading> => {
  const map = new Map<string, TraceShapeReading>();
  for (const row of rows) {
    if (!Number.isFinite(row.value)) throw new RangeError(`traceShapeFloor: the ${name} has the value ${row.value} for ${row.measure} of ${row.service}.`);
    if (map.has(keyOf(row))) throw new RangeError(`traceShapeFloor: the ${name} has two rows of ${row.measure} for ${row.service}.`);
    map.set(keyOf(row), row);
  }
  return map;
};

/**
 * This function compares the readings of a fixture with its floor. It gives each difference, in the order of the
 * services and then of `measures`. An empty list is a pass. Each kind fails the gate:
 *
 * - `below`: the reading is worse than the floor in the direction of the measure.
 * - `above`: the reading is better than the floor. Write the reading into the floor.
 * - `missing`: the floor has a row, and the readings have no row of that service and measure.
 * - `unfloored`: the readings have a row, and the floor has no row of that service and measure.
 *
 * A difference of `SHAPE_FLOOR_TOLERANCE` or less is not a change. A row of a measure that is not in `measures` has no
 * check. The function refuses a list with two rows of one service and measure, and a value that is not finite.
 */
export const traceShapeFloor = (
  readings: readonly TraceShapeReading[],
  floor: readonly TraceShapeReading[],
  measures: readonly TraceShapeMeasure[] = TRACE_SHAPE_MEASURES,
): TraceShapeFloorMiss[] => {
  const read = byKey(readings, "readings");
  const kept = byKey(floor, "floor");
  const services = [...new Set([...readings, ...floor].map((row) => row.service))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return services.flatMap((service) =>
    measures.flatMap((measure): TraceShapeFloorMiss[] => {
      const key = JSON.stringify([service, measure.id]);
      const value = read.get(key)?.value ?? null;
      const base = kept.get(key)?.value ?? null;
      const miss = (kind: TraceShapeFloorKind): TraceShapeFloorMiss[] => [{ kind, service, measure: measure.id, better: measure.better, floor: base, value }];
      if (value === null && base === null) return [];
      if (value === null) return miss("missing");
      if (base === null) return miss("unfloored");
      const gain = measure.better === "higher" ? value - base : base - value;
      if (gain < -SHAPE_FLOOR_TOLERANCE) return miss("below");
      if (gain > SHAPE_FLOOR_TOLERANCE) return miss("above");
      return [];
    }),
  );
};
