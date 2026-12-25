/**
 * The floors of the shape of the traces: the worst value of each measure that a gate accepts. A ratchet reads a record
 * of runs and fails a value that is worse than its own level. A floor is a fixed limit, so it reads one shape with no
 * record. A gate in CI reads the shape of a fixture against its floors: the fixture makes its traces through the real
 * spans, exporters and receiver, so a change that makes each trace one span, or that drops the context between two
 * services, breaks a floor before the change gets to a live store.
 *
 * A floor of a fixture is also a ratchet in the repository: `traceShapeGains` gives each value that is better than its
 * floor, and a gate fails on a gain too. Thus a change that adds a span or a link to the traces of the fixture raises
 * the floor in the same change, and the gain stays.
 */
import { type ShapeDirection, TRACE_SHAPE_MEASURES, type TraceShape, type TraceShapeMeasure } from "./shape.ts";

/** The `measure` of a break of the floor `crossService` of `TraceShapeFloors` */
export const CROSS_SERVICE_TRACES = "cross_service.traces";

/**
 * The measures that a floor can name: each measure of `TRACE_SHAPE_MEASURES`, and the counts of the deep traces, of
 * the traces across services, of the orphans, of the linked spans and of the dangling links of a service. A ratchet
 * does not read the counts, because a count follows the load of the service. A floor on a fixture with a known load
 * can read them. The count and the share of the failed spans with no `error.type` are for a floor only too: most
 * windows have few failed spans, so the share moves too much for a ratchet.
 */
export const TRACE_SHAPE_FLOOR_MEASURES: readonly TraceShapeMeasure[] = [
  ...TRACE_SHAPE_MEASURES,
  { id: "deep.count", unit: "{trace}", better: "higher", margin: 0, read: (view) => view.deep.count },
  { id: "cross_service.count", unit: "{trace}", better: "higher", margin: 0, read: (view) => view.crossService.count },
  { id: "orphans.count", unit: "{span}", better: "lower", margin: 0, read: (view) => view.orphans.count },
  { id: "linked.count", unit: "{span}", better: "higher", margin: 0, read: (view) => view.linked.count },
  { id: "dangling_links.count", unit: "{link}", better: "lower", margin: 0, read: (view) => view.danglingLinks.count },
  { id: "untyped_errors.count", unit: "{span}", better: "lower", margin: 0, read: (view) => view.untypedErrors.count },
  { id: "untyped_errors.share", unit: "1", better: "lower", margin: 0.01, read: (view) => view.untypedErrors.share },
];

/** The floor of one measure of one service */
export interface TraceShapeFloor {
  /** The name of the service. A service with no spans in the window breaks each of its floors. */
  readonly service: string;
  /** The `id` of a measure of `TRACE_SHAPE_FLOOR_MEASURES`, for example `deep.share` or `orphans.count` */
  readonly measure: string;
  /** The least value of a measure with the direction `higher`, or the most value of a measure with the direction `lower` */
  readonly limit: number;
}

/** The floors of one shape */
export interface TraceShapeFloors {
  /** The floors of the measures of each service */
  readonly services?: readonly TraceShapeFloor[] | undefined;
  /** The least count of the traces of the window with spans of 2 or more services */
  readonly crossService?: number | undefined;
}

/** A value of a shape that is worse or better than its floor */
export interface TraceShapeBreak {
  /** The name of the service, or null for the floor `crossService` of all the traces */
  readonly service: string | null;
  /** The `id` of the measure, or `CROSS_SERVICE_TRACES` for the floor `crossService` */
  readonly measure: string;
  readonly better: ShapeDirection;
  readonly limit: number;
  /** The value of the shape, or null when the service has no spans in the window */
  readonly value: number | null;
}

/** True when `value` is worse than `limit` in the direction `better` */
const worse = (value: number, limit: number, better: ShapeDirection): boolean => (better === "higher" ? value < limit : value > limit);

/** True when `value` is better than `limit` in the direction `better` */
const better = (value: number, limit: number, direction: ShapeDirection): boolean => worse(limit, value, direction);

const finiteLimit = (limit: number, of: string): number => {
  if (!Number.isFinite(limit)) throw new RangeError(`The limit of the floor ${of} is not a finite number: ${limit}`);
  return limit;
};

/** This function gives each value of `shape` that `test` keeps, with the floor `crossService` first. */
const compare = (
  shape: TraceShape,
  floors: TraceShapeFloors,
  measures: readonly TraceShapeMeasure[],
  test: (value: number | null, limit: number, direction: ShapeDirection) => boolean,
): TraceShapeBreak[] => {
  const found: TraceShapeBreak[] = [];
  if (floors.crossService !== undefined) {
    const limit = finiteLimit(floors.crossService, CROSS_SERVICE_TRACES);
    if (test(shape.crossService, limit, "higher")) found.push({ service: null, measure: CROSS_SERVICE_TRACES, better: "higher", limit, value: shape.crossService });
  }
  for (const floor of floors.services ?? []) {
    const measure = measures.find((candidate) => candidate.id === floor.measure);
    if (measure === undefined) throw new RangeError(`The floor of ${floor.service} names the measure ${floor.measure}, which is not a measure of the shape`);
    const limit = finiteLimit(floor.limit, `${floor.service} ${floor.measure}`);
    const view = shape.services.find((candidate) => candidate.service === floor.service);
    const value = view === undefined ? null : measure.read(view);
    if (test(value, limit, measure.better)) found.push({ service: floor.service, measure: measure.id, better: measure.better, limit, value });
  }
  return found;
};

/**
 * This function gives each value of `shape` that is worse than its floor, in the order of the floors, with the floor
 * `crossService` first. An empty list is a pass.
 *
 * - A measure with the direction `higher` breaks its floor below the limit, and a measure with `lower` above it. A value
 *   equal to the limit is a pass.
 * - A service with no row in the shape breaks each of its floors with the value null. Thus a service that stops its
 *   spans fails the gate, and the gate does not read the silence as a pass.
 * - A floor that names a measure that is not in `measures`, or that has a limit that is not finite, is an error of the
 *   gate. The function then throws a `RangeError`, because a gate with a typing error in a floor must not pass.
 *
 * @param shape - The shape of a window, from `traceShape`.
 * @param floors - The floors of the gate.
 * @param measures - The measures that a floor can name. The default is `TRACE_SHAPE_FLOOR_MEASURES`.
 */
export const traceShapeBreaks = (
  shape: TraceShape,
  floors: TraceShapeFloors,
  measures: readonly TraceShapeMeasure[] = TRACE_SHAPE_FLOOR_MEASURES,
): TraceShapeBreak[] => compare(shape, floors, measures, (value, limit, direction) => value === null || worse(value, limit, direction));

/**
 * This function gives each value of `shape` that is better than its floor, in the order of `traceShapeBreaks`. A gate
 * on a fixture fails on a gain too, so that the change that makes the gain also raises the floor to the new value. An
 * empty list means that no value is better than its floor.
 *
 * - A value equal to the limit is not a gain.
 * - A service with no row in the shape gives no gain. `traceShapeBreaks` gives its floors as breaks.
 * - A floor with an unknown measure or a limit that is not finite throws a `RangeError`, as in `traceShapeBreaks`.
 *
 * @param shape - The shape of a window, from `traceShape`.
 * @param floors - The floors of the gate.
 * @param measures - The measures that a floor can name. The default is `TRACE_SHAPE_FLOOR_MEASURES`.
 */
export const traceShapeGains = (
  shape: TraceShape,
  floors: TraceShapeFloors,
  measures: readonly TraceShapeMeasure[] = TRACE_SHAPE_FLOOR_MEASURES,
): TraceShapeBreak[] => compare(shape, floors, measures, (value, limit, direction) => value !== null && better(value, limit, direction));
