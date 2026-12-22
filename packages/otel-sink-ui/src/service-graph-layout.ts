/**
 * The drawing of the view "Service graph": the place of each service and the path of each edge. The layout engine loads
 * with this file only, so the reader of the answer (`service-graph.ts`) stays free of it for the catalog.
 */
import { layers, layout } from "ireko";
import type { GraphEdge, GraphNode, ServiceGraphView } from "./service-graph.ts";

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
