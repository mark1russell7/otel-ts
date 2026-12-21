/**
 * The service graph of a window: the services are the nodes, and the calls between two services are the edges. A call
 * is a span whose parent span is in the store and has another service. The parent service is the client, and the
 * service of the span is the server. Each edge has its count of calls, its rate, its errors and the quantiles of the
 * durations of its calls. The view "Service graph" of the traces tab reads this answer.
 */
import type { DatabaseSync } from "node:sqlite";
import { quantileSorted } from "@mark1russell7/rigor-statistics";
import { readTransaction } from "@mark1russell7/sqlite";
import type { SqlPart } from "./logql.ts";
import { windowProblems, type Window } from "./query.ts";
import { nanosOf, sinceNs } from "./tables.ts";

/** One service of the graph */
export interface ServiceGraphNode {
  readonly service: string;
  /** The count of the spans of the service that start in the window */
  readonly spans: number;
  /** The count of these spans with the status error */
  readonly errors: number;
}

/** The calls from one service to another service in the window */
export interface ServiceGraphEdge {
  /** The service of the parent span */
  readonly client: string;
  /** The service of the child span */
  readonly server: string;
  /** The count of the child spans that start in the window */
  readonly calls: number;
  /** The calls divided by the duration of the window, in calls each second */
  readonly ratePerS: number;
  /** The count of the calls with the status error on the child span or on the parent span */
  readonly errors: number;
  /** The errors divided by the calls, from 0 to 1 */
  readonly errorShare: number;
  /** The median of the durations of the child spans, in milliseconds (linear quantile of the sample) */
  readonly p50Ms: number;
  /** The 0.95 quantile of the durations of the child spans, in milliseconds (linear quantile) */
  readonly p95Ms: number;
  /** The count of the newest calls that give the quantiles: the calls, up to `SERVICE_GRAPH_SAMPLE` */
  readonly sampled: number;
}

/** The service graph of a window */
export interface ServiceGraph {
  /** The start of the window, in milliseconds since the epoch */
  readonly sinceMs: number;
  /** The end of the window, in milliseconds since the epoch: `until`, or the time of the query */
  readonly untilMs: number;
  /** The services, in the order of their names */
  readonly nodes: readonly ServiceGraphNode[];
  /** The edges with the most calls first, then in the order of the client and the server. `limit` is the most edges. */
  readonly edges: readonly ServiceGraphEdge[];
  /** True when the window has more edges than `limit`, so the answer does not hold each edge */
  readonly truncated: boolean;
}

/** The longest window of a service graph: 24 hours. A longer window reads too many spans for one answer. */
export const MAX_SERVICE_GRAPH_MS: number = 24 * 60 * 60 * 1000;

/** The most calls of each edge that give its quantiles: the newest calls of the edge in the window */
export const SERVICE_GRAPH_SAMPLE: number = 1000;

/**
 * This function gives the problems of a window of the service graph: the problems of each window, and a window longer
 * than `MAX_SERVICE_GRAPH_MS`. A window with no end ends at `nowMs`.
 */
export const serviceGraphWindowProblems = (window: Window, nowMs: number): string[] => {
  const problems = windowProblems(window);
  if (problems.length > 0) return problems;
  const untilMs = window.untilMs ?? nowMs;
  return untilMs - window.sinceMs > MAX_SERVICE_GRAPH_MS ? [`the window from since to until must be at most ${MAX_SERVICE_GRAPH_MS / 3_600_000} hours`] : [];
};

/** The filter of the end of the window on the column `column` */
const untilFilter = (window: Window, column: string): string => (window.untilMs === undefined ? "" : ` AND ${column} < ?`);
const untilParam = (window: Window): bigint[] => (window.untilMs === undefined ? [] : [nanosOf(window.untilMs)]);

/**
 * The join of a call: the child span `c` that starts in the window, and its parent span `p` of another service. The
 * CROSS JOIN keeps the child spans as the outer loop, so the window index finds them, and each parent is one lookup
 * of the index on the trace.
 */
const CALLS = "FROM spans c CROSS JOIN spans p ON p.trace_id = c.trace_id AND p.span_id = c.parent_id";

/**
 * This function gives the statement of the edges: the count of the calls and of the failed calls of each pair of a
 * client and a server, the most calls first. SQLite counts the calls, so the memory of the query does not grow with
 * the spans of the window. The statement gives `limit + 1` edges, so the caller knows that the window has more edges.
 */
export const serviceGraphEdgesQuery = (window: Window): SqlPart => ({
  sql: `SELECT p.service AS client, c.service AS server, COUNT(*) AS calls, SUM(c.status = 2 OR p.status = 2) AS errors
       ${CALLS}
       WHERE c.start_ns >= ?${untilFilter(window, "c.start_ns")} AND c.parent_id IS NOT NULL AND p.service <> c.service
       ${window.service === undefined ? "" : "AND (p.service = ? OR c.service = ?)"}
       GROUP BY p.service, c.service ORDER BY calls DESC, client, server LIMIT ?`,
  params: [sinceNs(window), ...untilParam(window), ...(window.service === undefined ? [] : [window.service, window.service]), window.limit + 1],
});

/**
 * This function gives the statement of the samples of the edges: the durations of the newest `SERVICE_GRAPH_SAMPLE`
 * calls of each edge of `edges`, in milliseconds. It reads the calls of the window one more time, and only the calls of
 * the given edges. SQLite ranks the calls of each edge, so the answer holds at most `SERVICE_GRAPH_SAMPLE` rows of each edge.
 */
export const serviceGraphSampleQuery = (window: Window, edges: readonly { readonly client: string; readonly server: string }[]): SqlPart => ({
  sql: `SELECT client, server, ms FROM (
         SELECT p.service AS client, c.service AS server, (c.end_ns - c.start_ns) / 1e6 AS ms,
           ROW_NUMBER() OVER (PARTITION BY p.service, c.service ORDER BY c.start_ns DESC) AS position
         ${CALLS}
         WHERE c.start_ns >= ?${untilFilter(window, "c.start_ns")} AND c.parent_id IS NOT NULL AND p.service <> c.service
         AND (p.service, c.service) IN (SELECT value ->> 0, value ->> 1 FROM json_each(?))
       ) WHERE position <= ?`,
  params: [sinceNs(window), ...untilParam(window), JSON.stringify(edges.map((edge) => [edge.client, edge.server])), SERVICE_GRAPH_SAMPLE],
});

/** The count of the calls and of the failed calls of one edge */
interface EdgeCount {
  readonly client: string;
  readonly server: string;
  readonly calls: number;
  readonly errors: number;
}

const run = (db: DatabaseSync, part: SqlPart): Record<string, unknown>[] => db.prepare(part.sql).all(...part.params);

/** The spans and the errors of each service that starts a span in the window */
const nodeRows = (db: DatabaseSync, window: Window): ServiceGraphNode[] =>
  db
    .prepare(
      `SELECT +service AS service, COUNT(*) AS spans, SUM(status = 2) AS errors FROM spans
       WHERE start_ns >= ?${untilFilter(window, "start_ns")} GROUP BY +service`,
    )
    .all(sinceNs(window), ...untilParam(window))
    .map((row) => ({ service: String(row["service"]), spans: Number(row["spans"]), errors: Number(row["errors"] ?? 0) }));

const edgeKey = (client: string, server: string): string => JSON.stringify([client, server]);

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * This function gives the service graph of the window. An edge goes from the service of a parent span to the
 * service of a child span, when the two services are different. A span whose parent is not in the store makes no edge.
 *
 * - **The window.** A call counts when its child span starts in the window. The rate divides the calls by the
 *   duration of the window: from `sinceMs` to `untilMs`, or to `nowMs` when the window has no end. The route refuses a
 *   window longer than `MAX_SERVICE_GRAPH_MS` (`serviceGraphWindowProblems`).
 * - **The errors.** A call fails when the child span or the parent span has the status error, as in the service
 *   graph of Tempo.
 * - **The durations** are the durations of the child spans: the time that the server took. The quantiles come from
 *   the newest `SERVICE_GRAPH_SAMPLE` calls of each edge, and `sampled` gives their count.
 * - **The service filter.** With `service`, the graph has only the edges to and from that service, and the nodes of
 *   that service and of its neighbours.
 * - **The limit.** `limit` is the most edges, the most calls first. `truncated` tells that the window has more edges.
 *   The nodes are the services of the window and of the edges that the answer keeps.
 *
 * SQLite counts the calls and the errors. The memory of the answer grows with the edges and the sample, not with the
 * spans of the window. The queries read one snapshot.
 */
export const serviceGraph = (db: DatabaseSync, window: Window, nowMs: number): ServiceGraph => {
  const { counts, samples, nodes } = readTransaction(db, () => {
    const counts = run(db, serviceGraphEdgesQuery(window)).map(
      (row): EdgeCount => ({ client: String(row["client"]), server: String(row["server"]), calls: Number(row["calls"]), errors: Number(row["errors"] ?? 0) }),
    );
    const kept = counts.slice(0, window.limit);
    const samples = new Map<string, number[]>();
    for (const row of kept.length === 0 ? [] : run(db, serviceGraphSampleQuery(window, kept))) {
      const key = edgeKey(String(row["client"]), String(row["server"]));
      const sample = samples.get(key);
      if (sample === undefined) samples.set(key, [Number(row["ms"])]);
      else sample.push(Number(row["ms"]));
    }
    return { counts, samples, nodes: nodeRows(db, window) };
  });
  const untilMs = window.untilMs ?? nowMs;
  const seconds = Math.max(0, untilMs - window.sinceMs) / 1000;
  const edges = counts
    .slice(0, window.limit)
    .map((edge): ServiceGraphEdge => {
      const durations = (samples.get(edgeKey(edge.client, edge.server)) ?? []).toSorted((a, b) => a - b);
      return {
        client: edge.client,
        server: edge.server,
        calls: edge.calls,
        ratePerS: seconds === 0 ? 0 : edge.calls / seconds,
        errors: edge.errors,
        errorShare: edge.errors / edge.calls,
        p50Ms: quantileSorted(durations, 0.5),
        p95Ms: quantileSorted(durations, 0.95),
        sampled: durations.length,
      };
    })
    // SQLite sorts the text by its bytes. This sort gives the order of the code units, as each other answer of the sink.
    .sort((a, b) => b.calls - a.calls || byText(a.client, b.client) || byText(a.server, b.server));
  const onEdges = new Set(edges.flatMap((edge) => [edge.client, edge.server]));
  const kept = nodes.filter((node) => (window.service === undefined ? true : node.service === window.service || onEdges.has(node.service)));
  // A client span can start before the window: its service is then on an edge with no span in the window.
  const known = new Set(kept.map((node) => node.service));
  const quiet = [...onEdges].filter((service) => !known.has(service)).map((service) => ({ service, spans: 0, errors: 0 }));
  return {
    sinceMs: window.sinceMs,
    untilMs,
    nodes: [...kept, ...quiet].sort((a, b) => byText(a.service, b.service)),
    edges,
    truncated: counts.length > window.limit,
  };
};
