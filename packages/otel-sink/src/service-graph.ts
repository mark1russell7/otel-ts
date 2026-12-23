/**
 * The service graph of a window: the services are the nodes, and the calls between two services are the edges. A call
 * is a span whose parent span is in the store and has another service. The parent service is the client, and the
 * service of the span is the server. Each edge has its count of calls, its rate, its errors and the quantiles of the
 * durations of its calls. The view "Service graph" of the traces tab reads this answer.
 */
import type { DatabaseSync } from "node:sqlite";
import { quantileSorted } from "@mark1russell7/rigor-statistics";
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

/** The filter of a service: the calls to and from that service */
const serviceFilter = (window: Window): string => (window.service === undefined ? "" : " AND (client = ? OR service = ?)");
const serviceParams = (window: Window): string[] => (window.service === undefined ? [] : [window.service, window.service]);

/**
 * This function gives the one statement of the service graph. It reads the spans of the window one time, and each row
 * of its answer is one of three kinds (the column `kind`):
 *
 * - `node`: a service of the window, with its spans (`calls`) and its `errors`.
 * - `edge`: a pair of a client and a server, with its `calls` and its `errors`. The edges with the most calls come
 *   first, and the statement gives `limit + 1` edges, so the caller knows that the window has more edges.
 * - `sample`: the duration `ms` of one of the newest `SERVICE_GRAPH_SAMPLE` calls of one of the first `limit` edges.
 *
 * The table `win` holds the spans that start in the window, from the index on the start. A call is a span of `win`
 * whose parent span has another service. The table `kids` finds each parent in `win` first, with an index that SQLite
 * makes for the statement. Only a parent that does not start in the window comes from the table of the spans, in one step
 * of the index on the trace and the span id. Thus the cost of the statement comes from the window. It does not grow with
 * the store: a step in the index of a larger store reads more pages from the disk. SQLite counts the calls and ranks the calls of each edge, so the answer holds at most `SERVICE_GRAPH_SAMPLE` rows of each edge.
 */
export const serviceGraphQuery = (window: Window): SqlPart => ({
  sql: `WITH win AS MATERIALIZED (
         SELECT trace_id, span_id, parent_id, service, status, start_ns, end_ns FROM spans WHERE start_ns >= ?${untilFilter(window, "start_ns")}
       ),
       kids AS MATERIALIZED (
         SELECT win.trace_id, win.parent_id, win.service, win.status, win.start_ns, win.end_ns, parent.service AS client, parent.status AS client_status
         FROM win LEFT JOIN win parent ON parent.trace_id = win.trace_id AND parent.span_id = win.parent_id
         WHERE win.parent_id IS NOT NULL
       ),
       pairs AS (
         SELECT client, client_status, service, status, start_ns, end_ns FROM kids WHERE client IS NOT NULL
         UNION ALL
         SELECT p.service, p.status, kids.service, kids.status, kids.start_ns, kids.end_ns
         FROM kids CROSS JOIN spans p ON p.trace_id = kids.trace_id AND p.span_id = kids.parent_id WHERE kids.client IS NULL
       ),
       calls AS MATERIALIZED (
         SELECT client, service AS server, start_ns, (end_ns - start_ns) / 1e6 AS ms, (status = 2 OR client_status = 2) AS failed
         FROM pairs WHERE client <> service${serviceFilter(window)}
       ),
       edges AS MATERIALIZED (
         SELECT client, server, COUNT(*) AS calls, SUM(failed) AS errors FROM calls
         GROUP BY client, server ORDER BY calls DESC, client, server LIMIT ?
       )
     SELECT 'node' AS kind, service AS client, NULL AS server, COUNT(*) AS calls, SUM(status = 2) AS errors, NULL AS ms FROM win GROUP BY service
     UNION ALL
     SELECT 'edge', client, server, calls, errors, NULL FROM edges
     UNION ALL
     SELECT 'sample', client, server, NULL, NULL, ms FROM (
       SELECT client, server, ms, ROW_NUMBER() OVER (PARTITION BY client, server ORDER BY start_ns DESC) AS position FROM calls
       WHERE (client, server) IN (SELECT client, server FROM edges ORDER BY calls DESC, client, server LIMIT ?)
     ) WHERE position <= ?`,
  params: [sinceNs(window), ...untilParam(window), ...serviceParams(window), window.limit + 1, window.limit, SERVICE_GRAPH_SAMPLE],
});

/** The count of the calls and of the failed calls of one edge */
interface EdgeCount {
  readonly client: string;
  readonly server: string;
  readonly calls: number;
  readonly errors: number;
}

/** The rows of the statement of the service graph, by their kind */
interface GraphRows {
  readonly nodes: ServiceGraphNode[];
  readonly counts: EdgeCount[];
  readonly samples: Map<string, number[]>;
}

const edgeKey = (client: string, server: string): string => JSON.stringify([client, server]);

/** This function sorts the rows of the statement of the service graph by their kind. */
const graphRows = (rows: readonly Record<string, unknown>[]): GraphRows => {
  const nodes: ServiceGraphNode[] = [];
  const counts: EdgeCount[] = [];
  const samples = new Map<string, number[]>();
  for (const row of rows) {
    const client = String(row["client"]);
    if (row["kind"] === "node") nodes.push({ service: client, spans: Number(row["calls"]), errors: Number(row["errors"] ?? 0) });
    else if (row["kind"] === "edge") counts.push({ client, server: String(row["server"]), calls: Number(row["calls"]), errors: Number(row["errors"] ?? 0) });
    else {
      const key = edgeKey(client, String(row["server"]));
      const sample = samples.get(key);
      if (sample === undefined) samples.set(key, [Number(row["ms"])]);
      else sample.push(Number(row["ms"]));
    }
  }
  // A compound statement gives no order of its rows: the order of the edges is the order of their calls.
  counts.sort((a, b) => b.calls - a.calls || byText(a.client, b.client) || byText(a.server, b.server));
  return { nodes, counts, samples };
};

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
 * One statement (`serviceGraphQuery`) reads the spans of the window one time, so it reads one snapshot. SQLite counts
 * the calls and the errors. The memory of the answer grows with the edges and the sample, not with the spans of the
 * window. SQLite holds the spans and the calls of the window in temporary tables while the statement runs.
 */
export const serviceGraph = (db: DatabaseSync, window: Window, nowMs: number): ServiceGraph => {
  const { counts, samples, nodes } = graphRows(db.prepare(serviceGraphQuery(window).sql).all(...serviceGraphQuery(window).params));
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
