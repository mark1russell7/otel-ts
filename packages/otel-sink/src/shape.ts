/**
 * The shape of the traces of each service: how deep the traces are, how many spans name a parent that is not in the
 * store, how many traces cross two or more services, how many spans follow the semantic conventions, and how many
 * strings of the attributes hold the shape of a token. It also counts the spans with a link to a cause, the links that
 * name a span that is not in the store, and the failed spans with no `error.type`. A gate on a live store reads these measures. Each measure has the
 * direction of a gain, so a ratchet or a floor can hold it.
 */
import type { DatabaseSync } from "node:sqlite";
import { ATTR_DB_SYSTEM_NAME, ATTR_ERROR_TYPE, ATTR_HTTP_REQUEST_METHOD, ATTR_MESSAGING_SYSTEM, ATTR_RPC_METHOD } from "@mark1russell7/otel-ts/semconv";
import { quantileSorted } from "@mark1russell7/rigor-statistics";
import { readTransaction } from "@mark1russell7/sqlite";
import { findSecretShapesInValue, SECRET_SHAPES, type SecretShape } from "@mark1russell7/text/redact";
import type { Window } from "./query.ts";
import { containsOf, jsonPathOf, nanosOf, serviceFilter, serviceParam, sinceNs } from "./tables.ts";

/** A count of records, and that count divided by the count of all the records of its kind, from 0 to 1 */
export interface ShapeCount {
  readonly count: number;
  readonly share: number;
}

/** The shape of the traces of one service in a window */
export interface TraceShapeView {
  readonly service: string;
  /** The count of the spans of the service in the window. It is 1 or more. */
  readonly spans: number;
  /** The count of the traces with a span of the service in the window */
  readonly traces: number;
  /** The count of the spans of each of these traces in the window, of all services: the median and the 0.9 quantile (linear) */
  readonly spansPerTrace: { readonly p50: number; readonly p90: number };
  /** The traces of the service with 2 or more spans in the window, of all services */
  readonly deep: ShapeCount;
  /** The traces of the service with spans of 2 or more services in the window */
  readonly crossService: ShapeCount;
  /** The spans of the service that name a parent that is not in the store. The share is of the spans of the service. */
  readonly orphans: ShapeCount;
  /** The spans of the service with an attribute in a namespace of `CONVENTION_NAMESPACES`. The share is of the spans of the service. */
  readonly conventions: ShapeCount;
  /** The count of the strings (keys and values) of the attributes of the spans of the service that hold the shape of a token */
  readonly secrets: number;
  /** The spans of the service with 1 or more links to a cause: a job, a batch or a tick. The share is of the spans of the service. */
  readonly linked: ShapeCount;
  /** The links of the spans of the service that name a span that is not in the store. The share is of the links of the service. */
  readonly danglingLinks: ShapeCount;
  /** The spans of the service with the status error and with no `error.type`. The share is of the failed spans of the service. */
  readonly untypedErrors: ShapeCount;
}

/** The shape of the traces of a window */
export interface TraceShape {
  /** The count of the traces in the window with a span of a service of the window, also of a service past `limit` */
  readonly traces: number;
  /** The count of these traces with spans of 2 or more services */
  readonly crossService: number;
  /** One row for each service with spans in the window, in the order of the names. `limit` is the most rows. */
  readonly services: readonly TraceShapeView[];
}

/**
 * The namespaces of the attributes of the semantic conventions for HTTP, RPC, databases and messaging. A span with an
 * attribute in one of them follows the conventions. The names come from the entry `/semconv` of otel-ts.
 */
export const CONVENTION_NAMESPACES: readonly string[] = [ATTR_HTTP_REQUEST_METHOD, ATTR_RPC_METHOD, ATTR_DB_SYSTEM_NAME, ATTR_MESSAGING_SYSTEM].map(
  (name) => name.slice(0, name.indexOf(".")),
);

/**
 * The anchors of a list of shapes, or null when a shape has no anchor. An anchor is a text that each match of the
 * shape contains (`anchors` of `SecretShape`). SQLite keeps only the spans whose attributes contain an anchor, and
 * then the shapes examine each string of those spans. LIKE ignores the case of A to Z, so the filter keeps more spans
 * and misses none. A shape with no anchor turns the filter off, so the count stays correct for each shape.
 */
const anchorsOf = (shapes: readonly SecretShape[]): string[] | null => {
  const anchors = new Set<string>();
  for (const shape of shapes) {
    if (shape.anchors === undefined || shape.anchors.length === 0) return null;
    for (const anchor of shape.anchors) anchors.add(anchor);
  }
  return [...anchors];
};

/**
 * The test of a span with an attribute in a namespace: a key of the top level of the attributes starts with the
 * namespace and a dot. A key in a value (a map of OTLP) is not a match, and a value that holds the text of a key is
 * not a match.
 */
const conventionTest = (namespaces: readonly string[]): string =>
  namespaces.length === 0
    ? "0"
    : `EXISTS (SELECT 1 FROM json_each(spans.attributes) WHERE substr(key, 1, instr(key, '.')) IN (${namespaces.map(() => "?").join(", ")}))`;
const conventionParams = (namespaces: readonly string[]): string[] => namespaces.map((namespace) => `${namespace}.`);

/** The filter of the end of the window, without the filter of the service */
const untilFilter = (window: Window): string => (window.untilMs === undefined ? "" : " AND start_ns < ?");
const untilParam = (window: Window): bigint[] => (window.untilMs === undefined ? [] : [nanosOf(window.untilMs)]);

/** The traces of each service by their size: `service` is null on the row of the totals */
interface TraceRow {
  readonly service: string | null;
  readonly spans: number;
  readonly crosses: number;
  readonly traces: number;
}

/**
 * The traces of each service, grouped by their count of spans and by the flag of 2 or more services. The last row has
 * no service: it has the count of the traces and of the traces across services, each trace one time. The spans of a
 * trace count when they start in the window, of all services, also with the filter of a service.
 *
 * `+service` stops SQLite from a scan of all the index on the service and the time to get the order of `DISTINCT`.
 * Thus the query reads only the spans of the window.
 */
const traceRows = (db: DatabaseSync, window: Window): TraceRow[] =>
  db
    .prepare(
      `WITH mine AS MATERIALIZED (SELECT DISTINCT +service AS service, trace_id FROM spans WHERE start_ns >= ?${serviceFilter(window)}),
       shape AS MATERIALIZED (
         SELECT trace_id, COUNT(*) AS spans, COUNT(DISTINCT service) AS services FROM spans
         WHERE trace_id IN (SELECT trace_id FROM mine) AND start_ns >= ?${untilFilter(window)} GROUP BY trace_id)
       SELECT mine.service AS service, shape.spans AS spans, shape.services >= 2 AS crosses, COUNT(*) AS traces
         FROM mine JOIN shape USING (trace_id) GROUP BY mine.service, shape.spans, shape.services >= 2
       UNION ALL SELECT NULL, NULL, SUM(services >= 2), COUNT(*) FROM shape`,
    )
    .all(sinceNs(window), ...serviceParam(window), sinceNs(window), ...untilParam(window))
    .map((row) => ({
      service: row["service"] === null ? null : String(row["service"]),
      spans: Number(row["spans"]),
      crosses: Number(row["crosses"] ?? 0),
      traces: Number(row["traces"]),
    }));

/** The counts of the spans of one service */
interface SpanRow {
  readonly spans: number;
  readonly orphans: number;
  readonly conventional: number;
  /** The count of the spans with the status error */
  readonly failed: number;
  /** The count of the failed spans with no `error.type` */
  readonly untyped: number;
}

/**
 * The spans of each service, the spans that name a parent that is not in the store, the spans with an attribute of the
 * conventions, and the failed spans with and without `error.type`. An empty `error.type` is no type. A parent counts when it is in the store, also before the window. The join reads the spans of
 * each trace one time, with no scan of a trace for each of its spans. Thus a trace with many spans costs a time that
 * grows as its count of spans, not as the square of that count.
 */
const spanRows = (db: DatabaseSync, window: Window, namespaces: readonly string[]): Map<string, SpanRow> => {
  const rows = db
    .prepare(
      `WITH w AS MATERIALIZED (
         SELECT trace_id, parent_id, service, ${conventionTest(namespaces)} AS conventional, status = 2 AS failed,
           status = 2 AND COALESCE(json_extract(attributes, ?), '') = '' AS untyped FROM spans WHERE start_ns >= ?${serviceFilter(window)}),
       known AS MATERIALIZED (
         SELECT DISTINCT trace_id, span_id FROM spans WHERE trace_id IN (SELECT trace_id FROM w WHERE parent_id IS NOT NULL))
       SELECT w.service AS service, COUNT(*) AS spans, SUM(w.parent_id IS NOT NULL AND known.span_id IS NULL) AS orphans,
         SUM(w.conventional) AS conventional, SUM(w.failed) AS failed, SUM(w.untyped) AS untyped
       FROM w LEFT JOIN known ON known.trace_id = w.trace_id AND known.span_id = w.parent_id GROUP BY w.service`,
    )
    .all(...conventionParams(namespaces), jsonPathOf(ATTR_ERROR_TYPE), sinceNs(window), ...serviceParam(window));
  return new Map(
    rows.map((row) => [
      String(row["service"]),
      {
        spans: Number(row["spans"]),
        orphans: Number(row["orphans"]),
        conventional: Number(row["conventional"]),
        failed: Number(row["failed"]),
        untyped: Number(row["untyped"]),
      },
    ]),
  );
};

/**
 * The count of the strings of the attributes that hold the shape of a token, for each service. A string with two
 * matches counts one time. SQLite keeps only the spans with an anchor of the shapes, so the shapes examine few spans.
 */
const secretCounts = (db: DatabaseSync, window: Window, shapes: readonly SecretShape[]): Map<string, number> => {
  const counts = new Map<string, number>();
  if (shapes.length === 0) return counts;
  const anchors = anchorsOf(shapes);
  const filter = anchors === null ? "" : ` AND (${anchors.map(() => "attributes LIKE ? ESCAPE '\\'").join(" OR ")})`;
  const rows = db
    .prepare(`SELECT service, attributes FROM spans WHERE start_ns >= ?${serviceFilter(window)}${filter}`)
    .all(sinceNs(window), ...serviceParam(window), ...(anchors ?? []).map(containsOf));
  for (const row of rows) {
    const matches = findSecretShapesInValue(JSON.parse(String(row["attributes"])) as unknown, shapes);
    if (matches.length === 0) continue;
    const strings = new Set(matches.map((match) => JSON.stringify([match.inKey, ...match.path])));
    const service = String(row["service"]);
    counts.set(service, (counts.get(service) ?? 0) + strings.size);
  }
  return counts;
};

/** The links of the spans of one service */
interface LinkRow {
  /** The count of the spans with 1 or more links */
  readonly linked: number;
  /** The count of the links of these spans */
  readonly links: number;
  /** The count of the links that name a span with no row in the store */
  readonly dangling: number;
}

/**
 * The spans of each service with a link, their links, and the links that name a span that is not in the store. The
 * query starts at the table of the links, so its cost follows the count of the links, not the count of the spans of the
 * window. The linked span counts when it is in the store, also before the window.
 */
const linkRows = (db: DatabaseSync, window: Window): Map<string, LinkRow> => {
  const rows = db
    .prepare(
      `WITH linked AS MATERIALIZED (
         SELECT DISTINCT s.service AS service, l.trace_id AS trace_id, l.span_id AS span_id
         FROM span_links l JOIN spans s ON s.trace_id = l.trace_id AND s.span_id = l.span_id
         WHERE s.start_ns >= ?${serviceFilter(window, "s.start_ns")})
       SELECT linked.service AS service, COUNT(DISTINCT hex(linked.trace_id) || ' ' || hex(linked.span_id)) AS linked, COUNT(*) AS links,
         SUM(NOT EXISTS (SELECT 1 FROM spans t WHERE t.trace_id = l.linked_trace_id AND t.span_id = l.linked_span_id)) AS dangling
       FROM linked JOIN span_links l ON l.trace_id = linked.trace_id AND l.span_id = linked.span_id GROUP BY linked.service`,
    )
    .all(sinceNs(window), ...serviceParam(window));
  return new Map(
    rows.map((row) => [String(row["service"]), { linked: Number(row["linked"]), links: Number(row["links"]), dangling: Number(row["dangling"]) }]),
  );
};

/** The options of `traceShape` */
export interface TraceShapeOptions {
  /** The namespaces of the conventions. The default is `CONVENTION_NAMESPACES`. */
  readonly namespaces?: readonly string[] | undefined;
  /** The token shapes. The default is `SECRET_SHAPES` of `@mark1russell7/text/redact`. */
  readonly shapes?: readonly SecretShape[] | undefined;
}

const shareOf = (count: number, of: number): ShapeCount => ({ count, share: of === 0 ? 0 : count / of });

/**
 * This function gives the shape of the traces of the window: one row for each service with spans in the window, and
 * the count of the traces and of the traces across services. `limit` is the most services, in the order of their
 * names. The totals count each trace one time, also when it has spans of a service past the limit.
 *
 * - **A trace of a service** has a span of the service that starts in the window. Its size is the count of its spans
 *   that start in the window, of all services. A trace at an edge of the window thus counts only its part in the window.
 * - **An orphan** is a span that names a parent with no row in the store. The parent can start before the window. A
 *   caller that does not export its spans makes orphans. The spans of the last seconds can name a parent that its
 *   sender did not export yet, so a gate reads a window that ended a few minutes before.
 * - **The conventions.** A span follows them when it has an attribute in a namespace of `CONVENTION_NAMESPACES`.
 * - **The secrets** are the strings of the attributes (keys and values) that match a token shape. The answer gives
 *   the count only, never the token.
 * - **The links.** A linked span has 1 or more links to a cause. A dangling link names a span with no row in the store,
 *   also before the window. A cause that does not export its spans makes dangling links, as a caller makes orphans.
 * - **The errors with no type.** A failed span has the status error. A query cannot group a failed span that has no
 *   `error.type`. `failSpan()` of the entry `/error-kind` of otel-ts sets it. A service with no failed span has 0.
 *
 * SQLite reads the spans of the window through the index on the time, and the spans of each trace through the index
 * on the trace. The four queries read one snapshot.
 */
export const traceShape = (db: DatabaseSync, window: Window, options: TraceShapeOptions = {}): TraceShape => {
  const namespaces = options.namespaces ?? CONVENTION_NAMESPACES;
  const shapes = options.shapes ?? SECRET_SHAPES;
  const { traces, spans, secrets, links } = readTransaction(db, () => ({
    traces: traceRows(db, window),
    spans: spanRows(db, window, namespaces),
    secrets: secretCounts(db, window, shapes),
    links: linkRows(db, window),
  }));
  const totals = traces.find((row) => row.service === null);
  const sizes = new Map<string, TraceRow[]>();
  for (const row of traces) if (row.service !== null) sizes.set(row.service, [...(sizes.get(row.service) ?? []), row]);
  const views = [...spans.keys()]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, window.limit)
    .map((service): TraceShapeView => {
      const counts = spans.get(service) as SpanRow;
      const rows = (sizes.get(service) ?? []).toSorted((a, b) => a.spans - b.spans);
      const all = rows.flatMap((row) => Array.from({ length: row.traces }, () => row.spans));
      const count = all.length;
      const sum = (test: (row: TraceRow) => boolean): number => rows.reduce((total, row) => total + (test(row) ? row.traces : 0), 0);
      return {
        service,
        spans: counts.spans,
        traces: count,
        spansPerTrace: count === 0 ? { p50: 0, p90: 0 } : { p50: quantileSorted(all, 0.5), p90: quantileSorted(all, 0.9) },
        deep: shareOf(sum((row) => row.spans >= 2), count),
        crossService: shareOf(sum((row) => row.crosses === 1), count),
        orphans: shareOf(counts.orphans, counts.spans),
        conventions: shareOf(counts.conventional, counts.spans),
        secrets: secrets.get(service) ?? 0,
        linked: shareOf(links.get(service)?.linked ?? 0, counts.spans),
        danglingLinks: shareOf(links.get(service)?.dangling ?? 0, links.get(service)?.links ?? 0),
        untypedErrors: shareOf(counts.untyped, counts.failed),
      };
    });
  return { traces: totals?.traces ?? 0, crossService: totals?.crosses ?? 0, services: views };
};

/** The direction of a gain of a measure */
export type ShapeDirection = "higher" | "lower";

/** A measure of the shape of the traces, with the direction of a gain and the margin of a practical effect */
export interface TraceShapeMeasure {
  /** The name of the measure in a reading, for example `orphans.share` */
  readonly id: string;
  /** The unit of the measure, in the form of UCUM that OpenTelemetry uses: `1` for a share, `{span}` for a count of spans */
  readonly unit: string;
  /** `higher` when a larger value is a gain, `lower` when a smaller value is a gain */
  readonly better: ShapeDirection;
  /** The least change that matters, in the unit of the measure. A ratchet does not fail a change below it. */
  readonly margin: number;
  /** This function reads the measure of one service. */
  readonly read: (view: TraceShapeView) => number;
}

/**
 * The measures of the shape of the traces, each with the direction of its gain. A share has a margin of 0.01: a change
 * of less than one point does not matter. A count of spans or of secrets has no margin.
 */
export const TRACE_SHAPE_MEASURES: readonly TraceShapeMeasure[] = [
  { id: "spans_per_trace.p50", unit: "{span}", better: "higher", margin: 0, read: (view) => view.spansPerTrace.p50 },
  { id: "spans_per_trace.p90", unit: "{span}", better: "higher", margin: 0, read: (view) => view.spansPerTrace.p90 },
  { id: "deep.share", unit: "1", better: "higher", margin: 0.01, read: (view) => view.deep.share },
  { id: "cross_service.share", unit: "1", better: "higher", margin: 0.01, read: (view) => view.crossService.share },
  { id: "orphans.share", unit: "1", better: "lower", margin: 0.01, read: (view) => view.orphans.share },
  { id: "conventions.share", unit: "1", better: "higher", margin: 0.01, read: (view) => view.conventions.share },
  { id: "secrets.count", unit: "{string}", better: "lower", margin: 0, read: (view) => view.secrets },
];

/** One measure of one service: a row of a record of readings */
export interface TraceShapeReading {
  readonly service: string;
  /** The `id` of a measure of `TRACE_SHAPE_MEASURES` */
  readonly measure: string;
  readonly value: number;
}

/**
 * This function gives the readings of a shape: one row for each service and each measure, in the order of the services
 * and then of `TRACE_SHAPE_MEASURES`. A record of these rows over time is the input of a ratchet.
 */
export const traceShapeReadings = (shape: TraceShape, measures: readonly TraceShapeMeasure[] = TRACE_SHAPE_MEASURES): TraceShapeReading[] =>
  shape.services.flatMap((view) => measures.map((measure) => ({ service: view.service, measure: measure.id, value: measure.read(view) })));
