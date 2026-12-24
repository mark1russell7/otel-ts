/**
 * The model of the view "Service graph" of the traces tab. The route `service-graph` of the sink gives the services and the
 * calls between them. The model decodes the answer. The file `service-graph-layout.ts` gives the drawing.
 */
import { arrayOf, booleanOf, numberOf, textOf } from "@mark1russell7/optional/read";
import { format, formatOnScale, quantity, type Scale } from "@mark1russell7/quantity";
import type { SinkParams, TimeRange } from "./model.ts";

/** One service of the graph */
export interface GraphNode {
  readonly service: string;
  /** The count of the spans of the service in the window */
  readonly spans: number;
  /** The count of these spans with the status error */
  readonly errors: number;
}

/** The calls from one service to another service */
export interface GraphEdge {
  readonly client: string;
  readonly server: string;
  readonly calls: number;
  /** The calls each second in the window */
  readonly ratePerS: number;
  readonly errors: number;
  /** The errors divided by the calls, from 0 to 1 */
  readonly errorShare: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  /** The count of the newest calls that give the quantiles. A sink with no sample gives each call. */
  readonly sampled: number;
}

/** The service graph of a time range */
export interface ServiceGraphView {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  /** True when the range has more edges than the answer: the answer has the edges with the most calls */
  readonly truncated: boolean;
}

/** The most edges of one graph */
export const GRAPH_EDGE_LIMIT = 200;

/** The longest range of a service graph: 24 hours, the longest window of the route `service-graph` of the sink */
export const GRAPH_MAX_RANGE_MS: number = 24 * 60 * 60 * 1000;

/** This function tells if a time range is longer than `GRAPH_MAX_RANGE_MS`, so the graph shows only its end. */
export const graphRangeClipped = (range: TimeRange): boolean => range.toMs - range.fromMs > GRAPH_MAX_RANGE_MS;

/**
 * This function gives the parameters of the route `service-graph` for a time range and a service. A range longer than
 * `GRAPH_MAX_RANGE_MS` gives its last `GRAPH_MAX_RANGE_MS`.
 */
export const serviceGraphParams = (range: TimeRange, service = ""): SinkParams => ({
  since: Math.floor(graphRangeClipped(range) ? range.toMs - GRAPH_MAX_RANGE_MS : range.fromMs),
  until: Math.ceil(range.toMs),
  limit: GRAPH_EDGE_LIMIT,
  ...(service === "" ? {} : { service }),
});

const readNode = (value: unknown): GraphNode | undefined => {
  const service = textOf(value, "service");
  if (service === undefined) return undefined;
  return { service, spans: numberOf(value, "spans") ?? 0, errors: numberOf(value, "errors") ?? 0 };
};

const readEdge = (value: unknown): GraphEdge | undefined => {
  const client = textOf(value, "client");
  const server = textOf(value, "server");
  const calls = numberOf(value, "calls");
  if (client === undefined || server === undefined || calls === undefined) return undefined;
  const errors = numberOf(value, "errors") ?? 0;
  return {
    client,
    server,
    calls,
    ratePerS: numberOf(value, "ratePerS") ?? 0,
    errors,
    errorShare: numberOf(value, "errorShare") ?? (calls === 0 ? 0 : errors / calls),
    p50Ms: numberOf(value, "p50Ms") ?? 0,
    p95Ms: numberOf(value, "p95Ms") ?? 0,
    sampled: numberOf(value, "sampled") ?? calls,
  };
};

/**
 * This function decodes the answer of the route `service-graph`. It skips a node with no service and an edge with no
 * client, no server or no count of calls. A service of an edge with no node gets a node with no spans. An answer with
 * no field `truncated` is not truncated.
 */
export const readServiceGraph = (answer: unknown): ServiceGraphView => {
  const nodes = arrayOf(answer, "nodes", readNode) ?? [];
  const edges = arrayOf(answer, "edges", readEdge) ?? [];
  const known = new Set(nodes.map((node) => node.service));
  const missing = [...new Set(edges.flatMap((edge) => [edge.client, edge.server]))].filter((service) => !known.has(service));
  return { nodes: [...nodes, ...missing.map((service) => ({ service, spans: 0, errors: 0 }))], edges, truncated: booleanOf(answer, "truncated") ?? false };
};

/** The scale of a rate: a rate per minute under one per second, else a rate per second, with 2 digits */
const RATE_SCALE: Scale = {
  steps: [
    { unit: "/min", digits: 2, significant: 2 },
    { unit: "/s", digits: 1, significant: 2 },
  ],
};

/**
 * This function gives the text of a rate, for example `3/min` or `12/s`. The text comes from `formatOnScale` of
 * `@mark1russell7/quantity`, with no space before the unit, because the label of an edge has little room. A rate that
 * is not a positive number gives `0/s`.
 */
export const rateText = (ratePerS: number): string =>
  Number.isFinite(ratePerS) && ratePerS > 0 ? formatOnScale(quantity(ratePerS, "/s"), RATE_SCALE).replace(" /", "/") : "0/s";

/** This function gives the text of an error share as a percent, for example `33.3%`. */
export const errorShareText = (share: number): string => format(quantity(Math.max(0, share) * 100, "%"), { digits: 1 });
