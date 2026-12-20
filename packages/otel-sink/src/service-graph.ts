/**
 * The service graph of a window: the services are the nodes, and the calls between two services are the edges. A call
 * is a span whose parent span is in the store and has another service. The parent service is the client, and the
 * service of the span is the server. Each edge has its count of calls, its rate, its errors and the quantiles of the
 * durations of its calls. The view "Graph" of the traces tab reads this answer.
 */
import type { DatabaseSync } from "node:sqlite";
import { quantileSorted } from "@mark1russell7/rigor-statistics";
import { readTransaction } from "@mark1russell7/sqlite";
import type { Window } from "./query.ts";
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
  /** The median of the durations of the child spans, in milliseconds (linear quantile) */
  readonly p50Ms: number;
  /** The 0.95 quantile of the durations of the child spans, in milliseconds (linear quantile) */
  readonly p95Ms: number;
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
}

/** The filter of the end of the window on the column `column` */
const untilFilter = (window: Window, column: string): string => (window.untilMs === undefined ? "" : ` AND ${column} < ?`);
const untilParam = (window: Window): bigint[] => (window.untilMs === undefined ? [] : [nanosOf(window.untilMs)]);

/** One call between two services */
interface CallRow {
  readonly client: string;
  readonly server: string;
  readonly ms: number;
  readonly failed: boolean;
}

/**
 * The calls of the window: each child span that starts in the window, with a parent span of another service in the
 * store. The parent can start before the window. The join reads the parent through the index on the trace.
 */
const callRows = (db: DatabaseSync, window: Window): CallRow[] =>
  db
    .prepare(
      `SELECT p.service AS client, c.service AS server, (c.end_ns - c.start_ns) / 1e6 AS ms, (c.status = 2 OR p.status = 2) AS failed
       FROM spans c JOIN spans p ON p.trace_id = c.trace_id AND p.span_id = c.parent_id
       WHERE c.start_ns >= ?${untilFilter(window, "c.start_ns")} AND c.parent_id IS NOT NULL AND p.service <> c.service
       ${window.service === undefined ? "" : "AND (p.service = ? OR c.service = ?)"}`,
    )
    .all(sinceNs(window), ...untilParam(window), ...(window.service === undefined ? [] : [window.service, window.service]))
    .map((row) => ({ client: String(row["client"]), server: String(row["server"]), ms: Number(row["ms"]), failed: Number(row["failed"]) === 1 }));

/** The spans and the errors of each service that starts a span in the window */
const nodeRows = (db: DatabaseSync, window: Window): ServiceGraphNode[] =>
  db
    .prepare(
      `SELECT +service AS service, COUNT(*) AS spans, SUM(status = 2) AS errors FROM spans
       WHERE start_ns >= ?${untilFilter(window, "start_ns")} GROUP BY +service`,
    )
    .all(sinceNs(window), ...untilParam(window))
    .map((row) => ({ service: String(row["service"]), spans: Number(row["spans"]), errors: Number(row["errors"] ?? 0) }));

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * This function gives the service graph of the window. An edge goes from the service of a parent span to the
 * service of a child span, when the two services are different. A span whose parent is not in the store makes no edge.
 *
 * - **The window.** A call counts when its child span starts in the window. The rate divides the calls by the
 *   duration of the window: from `sinceMs` to `untilMs`, or to `nowMs` when the window has no end.
 * - **The errors.** A call fails when the child span or the parent span has the status error, as in the service
 *   graph of Tempo.
 * - **The durations** are the durations of the child spans: the time that the server took.
 * - **The service filter.** With `service`, the graph has only the edges to and from that service, and the nodes of
 *   that service and of its neighbours.
 * - **The limit.** `limit` is the most edges, the most calls first. The nodes are the services of the window and of
 *   the edges that the answer keeps.
 *
 * The two queries read one snapshot.
 */
export const serviceGraph = (db: DatabaseSync, window: Window, nowMs: number): ServiceGraph => {
  const { calls, nodes } = readTransaction(db, () => ({ calls: callRows(db, window), nodes: nodeRows(db, window) }));
  const untilMs = window.untilMs ?? nowMs;
  const seconds = Math.max(0, untilMs - window.sinceMs) / 1000;
  const groups = new Map<string, CallRow[]>();
  for (const call of calls) {
    const key = JSON.stringify([call.client, call.server]);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [call]);
    else group.push(call);
  }
  const edges = [...groups.values()]
    .map((group): ServiceGraphEdge => {
      const durations = group.map((call) => call.ms).sort((a, b) => a - b);
      const errors = group.filter((call) => call.failed).length;
      const first = group[0] as CallRow;
      return {
        client: first.client,
        server: first.server,
        calls: group.length,
        ratePerS: seconds === 0 ? 0 : group.length / seconds,
        errors,
        errorShare: errors / group.length,
        p50Ms: quantileSorted(durations, 0.5),
        p95Ms: quantileSorted(durations, 0.95),
      };
    })
    .sort((a, b) => b.calls - a.calls || byText(a.client, b.client) || byText(a.server, b.server))
    .slice(0, window.limit);
  const onEdges = new Set(edges.flatMap((edge) => [edge.client, edge.server]));
  const kept = nodes.filter((node) => (window.service === undefined ? true : node.service === window.service || onEdges.has(node.service)));
  // A client span can start before the window: its service is then on an edge with no span in the window.
  const known = new Set(kept.map((node) => node.service));
  const quiet = [...onEdges].filter((service) => !known.has(service)).map((service) => ({ service, spans: 0, errors: 0 }));
  return { sinceMs: window.sinceMs, untilMs, nodes: [...kept, ...quiet].sort((a, b) => byText(a.service, b.service)), edges };
};
