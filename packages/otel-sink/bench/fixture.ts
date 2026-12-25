/**
 * The seeded rows of the benches of the store: spans and metric points in the order of their time, as a sink gets them.
 * The same seed gives the same rows on each computer. Thus the jobs of a gate differ only in their computers.
 */
import type { DatabaseSync } from "node:sqlite";
import { canonicalJson, random, sha256Hex } from "@mark1russell7/rigor-generators";
import { ID_COLUMNS } from "../src/ids.ts";
import type { LogRow, PointRow, ResourceRow, SpanRow } from "../src/otlp.ts";
import { MIGRATIONS } from "../src/store.ts";

/** The services of the rows. Each service has one resource. */
export const SERVICES = ["api", "web", "worker", "billing", "search", "auth"] as const;
const SPAN_NAMES = ["GET /items/{id}", "POST /orders", "SELECT items", "publish order", "render page", "cache get"] as const;
const SCOPES = [
  { name: "@opentelemetry/instrumentation-http", version: "0.301.2" },
  { name: "@opentelemetry/instrumentation-pg", version: "0.60.0" },
  { name: "@mark1russell7/otel-ts", version: "" },
] as const;
const METRIC_AREAS = ["http.server", "http.client", "db.client", "messaging.process", "process", "jobs"] as const;
const METRIC_MEASURES = ["duration", "calls", "errors", "bytes", "active", "lag"] as const;

/** The metric names of the points: 36 names, as many as a live sink had in 6 hours */
export const METRICS: readonly string[] = METRIC_AREAS.flatMap((area) => METRIC_MEASURES.map((measure) => `${area}.${measure}`));

/** The seeded draws of a fixture */
type Draw = ReturnType<typeof random>;

/** This function gives a text of hex digits from the draws. */
const hexOf =
  (draw: Draw) =>
  (digits: number): string => {
    let text = "";
    for (let index = 0; index < digits; index++) text += draw.below(16).toString(16);
    return text;
  };

/** This function gives the resource of each service. */
const resourcesOf = (): { readonly service: string; readonly resource: ResourceRow }[] =>
  SERVICES.map((service) => {
    const attributes = canonicalJson({ "host.name": `${service}-1`, "service.name": service, "service.version": "1.4.2" });
    return { service, resource: { hash: sha256Hex(attributes), attributes } };
  });

/** The index of the schema step that writes the ids as bytes */
export const ID_BYTES_STEP: number = MIGRATIONS.findIndex((step) => typeof step === "string" && step.includes("unhex("));

/**
 * This function takes a store back to the schema before the step of the ids as bytes: each id is a text of hex digits
 * again. Thus the next open of the store does the step. The step is the last one of the schema, or a later step must
 * also go back here.
 */
export function withTextIds(db: DatabaseSync): void {
  if (ID_BYTES_STEP !== MIGRATIONS.length - 1) throw new RangeError(`the schema has ${MIGRATIONS.length} steps, and the step of the ids has the index ${ID_BYTES_STEP}`);
  for (const [table, columns] of Object.entries(ID_COLUMNS)) {
    db.exec(`UPDATE ${table} SET ${columns.map((column) => `${column} = CASE typeof(${column}) WHEN 'blob' THEN lower(hex(${column})) ELSE ${column} END`).join(", ")}`);
  }
  db.exec(`PRAGMA user_version = ${ID_BYTES_STEP}`);
}

/** The rows of a fixture: the seed, the count, and the time of each index */
export interface RowFixture {
  readonly seed: string;
  readonly count: number;
  /** The time of the row of an index, in milliseconds since the epoch. The time does not go down when the index goes up. */
  readonly timeMs: (index: number) => number;
  /** The rows of one chunk. The default is 1000. */
  readonly chunk?: number;
}

/**
 * This function gives the spans of a fixture in chunks, in the order of their start, as a sink gets them. A trace has 1
 * to 12 spans, 2 % of the spans are errors, 10 % have a link and 20 % have an event. Each span has a resource of one of 6
 * services and one of 3 scopes.
 */
export function* seededSpans({ seed, count, timeMs, chunk = 1000 }: RowFixture): Generator<SpanRow[]> {
  const draw = random(seed);
  const hex = hexOf(draw);
  const resources = resourcesOf();
  let rows: SpanRow[] = [];
  let traceId = "";
  let left = 0;
  let parentId: string | null = null;
  for (let index = 0; index < count; index++) {
    const startMs = timeMs(index);
    if (left === 0) {
      traceId = hex(32);
      left = draw.int(1, 12);
      parentId = null;
    }
    left--;
    const spanId = hex(16);
    const { service, resource } = draw.pick(resources);
    const status = draw.chance(0.02) ? 2 : draw.chance(0.3) ? 1 : 0;
    const startNs = BigInt(Math.floor(startMs)) * 1_000_000n + BigInt(draw.below(1_000_000));
    const attributes = { "http.request.method": "GET", "url.path": `/items/${hex(8)}`, "http.response.status_code": status === 2 ? 500 : 200, "server.address": `${service}.internal`, "request.id": hex(16) };
    rows.push({
      traceId,
      spanId,
      parentId,
      service,
      name: draw.pick(SPAN_NAMES),
      kind: draw.int(1, 5),
      startNs,
      endNs: startNs + BigInt(draw.int(1_000, 50_000_000)),
      status,
      attributes: JSON.stringify(attributes),
      statusMessage: status === 2 ? "the call failed" : null,
      events: draw.chance(0.2) ? JSON.stringify([{ timeNs: String(startNs), name: "exception", attributes: { "exception.message": "the call failed" } }]) : null,
      links: draw.chance(0.1) ? [{ traceId: hex(32), spanId: hex(16), attributes: "{}" }] : undefined,
      resource,
      scope: draw.pick(SCOPES),
    });
    parentId = spanId;
    if (rows.length === chunk) {
      yield rows;
      rows = [];
    }
  }
  if (rows.length > 0) yield rows;
}

/**
 * This function gives the metric points of a fixture in chunks, in the order of their time, as a sink gets them. Each
 * point has one of the 36 `METRICS` and a resource of one of 6 services. 10 % of the points are histograms.
 */
export function* seededPoints({ seed, count, timeMs, chunk = 1000 }: RowFixture): Generator<PointRow[]> {
  const draw = random(seed);
  const resources = resourcesOf();
  let rows: PointRow[] = [];
  for (let index = 0; index < count; index++) {
    const { service, resource } = draw.pick(resources);
    const histogram = draw.chance(0.1);
    const total = draw.int(1, 500);
    rows.push({
      timeNs: BigInt(Math.floor(timeMs(index))) * 1_000_000n + BigInt(draw.below(1_000_000)),
      service,
      metric: draw.pick(METRICS),
      attributes: JSON.stringify({ "http.route": `/items/${draw.below(20)}`, "http.response.status_code": draw.chance(0.05) ? 500 : 200 }),
      value: histogram ? total * 4.5 : draw.int(0, 10_000),
      histogram: histogram ? JSON.stringify({ count: total, explicitBounds: [5, 10, 25, 50, 100], bucketCounts: [total, 0, 0, 0, 0, 0] }) : null,
      resource,
      scope: draw.pick(SCOPES),
    });
    if (rows.length === chunk) {
      yield rows;
      rows = [];
    }
  }
  if (rows.length > 0) yield rows;
}

const LOG_TEXTS = [
  "request completed in the time of its budget",
  "cache miss, the value comes from the database",
  "retry of the call after a timeout of the upstream service",
  "the job took a lease and starts its work",
  "configuration read again after a change of the file",
  "the pool gave a connection to the query",
] as const;

/** The text that 1 log record of 10 has */
export const COMMON_TEXT = "slow response";
/** The text that 1 log record of 10,000 has */
export const RARE_TEXT = "checksum mismatch";

/**
 * This function gives the log records of a fixture in chunks, in the order of their time, as a sink gets them. Each body
 * has one of 6 texts, a path and an id, thus approximately 110 characters. The index of a record decides if its body has
 * `COMMON_TEXT` or `RARE_TEXT`. Thus a store of a given count has a known count of matches.
 */
export function* seededLogs({ seed, count, timeMs, chunk = 1000 }: RowFixture): Generator<LogRow[]> {
  const draw = random(seed);
  const hex = hexOf(draw);
  const resources = resourcesOf();
  let rows: LogRow[] = [];
  for (let index = 0; index < count; index++) {
    const { service, resource } = draw.pick(resources);
    const found = index % 10_000 === 5000 ? ` ${RARE_TEXT}` : index % 10 === 1 ? ` ${COMMON_TEXT}` : "";
    const inTrace = draw.chance(0.7);
    rows.push({
      timeNs: BigInt(Math.floor(timeMs(index))) * 1_000_000n + BigInt(draw.below(1_000_000)),
      service,
      severity: draw.chance(0.02) ? 17 : 9,
      body: `GET /items/${hex(8)}: ${draw.pick(LOG_TEXTS)}${found} (request ${hex(16)})`,
      traceId: inTrace ? hex(32) : null,
      spanId: inTrace ? hex(16) : null,
      attributes: JSON.stringify({ "http.route": `/items/${draw.below(20)}`, "server.address": `${service}.internal` }),
      eventName: null,
      resource,
      scope: draw.pick(SCOPES),
    });
    if (rows.length === chunk) {
      yield rows;
      rows = [];
    }
  }
  if (rows.length > 0) yield rows;
}

/** The plan of one statement */
export interface StatementPlan {
  readonly statement: string;
  /** The detail of each step of the plan, for example `SEARCH spans USING INDEX spans_trace (trace_id=?)` */
  readonly steps: readonly string[];
  /**
   * The steps that read each row of a table or of an index of the store: a `SCAN`, not a `SEARCH`. A scan of a table
   * that the statement makes (a `MATERIALIZE` step or a subquery) reads only the rows of the statement, so it is not here.
   */
  readonly scans: readonly string[];
}

/** This function gives the plan of a statement on a connection, from `EXPLAIN QUERY PLAN`. */
export function statementPlan(db: DatabaseSync, statement: string, sql: string, params: readonly unknown[] = []): StatementPlan {
  const steps = db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...(params as never[]))
    .map((row) => String(row["detail"]));
  const made = new Set(steps.flatMap((step) => (step.startsWith("MATERIALIZE ") ? [step.slice("MATERIALIZE ".length)] : [])));
  const target = (step: string): string => step.slice("SCAN ".length).split(" ")[0] ?? "";
  const scans = steps.filter((step) => step.startsWith("SCAN ") && !step.startsWith("SCAN (subquery-") && !made.has(target(step)));
  return { statement, steps, scans };
}
