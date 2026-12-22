/**
 * The model of the view "Service graph" of the traces tab. The route `service-graph` of the sink gives the services and the
 * calls between them. The model decodes the answer and gives the place of each service and each edge in a drawing.
 */
import { arrayOf, booleanOf, numberOf, textOf } from "@mark1russell7/optional/read";
import { layers, layout } from "ireko";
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

/** The place of one service in the drawing: the top left corner of its box */
export interface PlacedNode extends GraphNode {
  readonly x: number;
  readonly y: number;
  /** The column of the box, from 0 on the left */
  readonly column: number;
}

/** The drawing of the graph: the boxes of the services, the edges and the size */
export interface GraphLayout {
  readonly nodes: readonly PlacedNode[];
  readonly edges: readonly GraphEdge[];
  readonly width: number;
  readonly height: number;
}

/** The sizes of the drawing, in pixels */
export const GRAPH_BOX = { width: 150, height: 48, columnGap: 90, rowGap: 28, margin: 16 } as const;

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * This function gives the drawing of a graph. The strategy `layers` of ireko gives the place of each box: a call goes
 * from a column to a later one, and only a call that closes a loop goes back. The order in a column has few crossings.
 * The order of the services in the answer has no effect.
 */
export const graphLayout = (graph: ServiceGraphView): GraphLayout => {
  if (graph.nodes.length === 0) return { nodes: [], edges: graph.edges, width: 0, height: 0 };
  const nodes = graph.nodes.toSorted((a, b) => byText(a.service, b.service));
  // The id of a box is its index, so no name of a service can be the id of the root.
  const ids = new Map(nodes.map((node, index) => [node.service, String(index)]));
  const calls = graph.edges
    .flatMap(({ client, server }) => {
      const source = ids.get(client);
      const target = ids.get(server);
      return source === undefined || target === undefined || source === target ? [] : [{ source, target }];
    })
    .toSorted((a, b) => Number(a.source) - Number(b.source) || Number(a.target) - Number(b.target));
  const { nodes: boxes, bounds } = layout(
    {
      root: layers.nested(
        "services",
        { side: "right", distance: GRAPH_BOX.columnGap, gap: GRAPH_BOX.rowGap, padding: GRAPH_BOX.margin },
        ...ids.values(),
      ),
      edges: calls,
    },
    { nodeSize: { width: GRAPH_BOX.width, height: GRAPH_BOX.height }, header: 0, audit: false },
  );
  const places = new Map(boxes.map((box) => [box.id, box]));
  const columns = [...new Set(nodes.map((_, index) => places.get(String(index))?.x ?? 0))].toSorted((a, b) => a - b);
  return {
    nodes: nodes
      .map((node, index): PlacedNode => {
        const { x = 0, y = 0 } = places.get(String(index)) ?? {};
        return { ...node, column: columns.indexOf(x), x, y };
      })
      .toSorted((a, b) => a.column - b.column || a.y - b.y),
    edges: graph.edges,
    width: bounds.width,
    // The last row gap below the boxes holds the curves of the edges back to an earlier column.
    height: bounds.height + GRAPH_BOX.rowGap,
  };
};

/** This function gives the text of a rate, for example `0.05/s` or `12/s`. */
export const rateText = (ratePerS: number): string => {
  if (!Number.isFinite(ratePerS) || ratePerS <= 0) return "0/s";
  if (ratePerS < 0.01) return `${Number((ratePerS * 60).toPrecision(2))}/min`;
  if (ratePerS < 10) return `${Number(ratePerS.toPrecision(2))}/s`;
  return `${Math.round(ratePerS)}/s`;
};

/** This function gives the text of an error share as a percent, for example `33.3%`. */
export const errorShareText = (share: number): string => (share <= 0 ? "0%" : `${Number((share * 100).toFixed(1))}%`);

/**
 * This function gives the SVG path of an edge from the right side of the client box to the left side of the server
 * box. An edge in one column curves to the right of the boxes. An edge back to an earlier column curves below the boxes.
 * The routers of `@mark1russell7/highways` add 0.2 MB to the bundle after gzip, so the path of these curves stays here.
 */
export const edgePath = (from: PlacedNode, to: PlacedNode): string => {
  const y1 = from.y + GRAPH_BOX.height / 2;
  const y2 = to.y + GRAPH_BOX.height / 2;
  if (to.column > from.column) {
    const x1 = from.x + GRAPH_BOX.width;
    const x2 = to.x;
    const bend = (x2 - x1) / 2;
    return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
  }
  if (to.column === from.column) {
    const x = from.x + GRAPH_BOX.width;
    const bulge = GRAPH_BOX.columnGap / 2;
    return `M ${x} ${y1} C ${x + bulge} ${y1}, ${x + bulge} ${y2}, ${x} ${y2}`;
  }
  const x1 = from.x + GRAPH_BOX.width / 2;
  const x2 = to.x + GRAPH_BOX.width / 2;
  const below = Math.max(from.y, to.y) + GRAPH_BOX.height + GRAPH_BOX.rowGap;
  return `M ${x1} ${from.y + GRAPH_BOX.height} C ${x1} ${below}, ${x2} ${below}, ${x2} ${to.y + GRAPH_BOX.height}`;
};

/** This function gives the middle of an edge: the place of its label. */
export const edgeMiddle = (from: PlacedNode, to: PlacedNode): { readonly x: number; readonly y: number } =>
  to.column > from.column
    ? { x: (from.x + GRAPH_BOX.width + to.x) / 2, y: (from.y + to.y + GRAPH_BOX.height) / 2 }
    : to.column === from.column
      ? { x: from.x + GRAPH_BOX.width + (GRAPH_BOX.columnGap * 3) / 8, y: (from.y + to.y + GRAPH_BOX.height) / 2 }
      : { x: (from.x + to.x + GRAPH_BOX.width) / 2, y: Math.max(from.y, to.y) + GRAPH_BOX.height + (GRAPH_BOX.rowGap * 3) / 4 };
