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

interface Point {
  readonly x: number;
  readonly y: number;
}

/**
 * This function gives the four points of the cubic curve of an edge, from the right side of the client box to the left
 * side of the server box. An edge in one column curves to the right of the boxes. An edge back to an earlier column
 * curves below the boxes. The routers of `@mark1russell7/highways` add 0.2 MB to the bundle after gzip, so the path of
 * these curves stays here.
 */
const edgeCurve = (from: PlacedNode, to: PlacedNode): readonly [Point, Point, Point, Point] => {
  const y1 = from.y + GRAPH_BOX.height / 2;
  const y2 = to.y + GRAPH_BOX.height / 2;
  if (to.column > from.column) {
    const x1 = from.x + GRAPH_BOX.width;
    const x2 = to.x;
    const bend = (x2 - x1) / 2;
    return [{ x: x1, y: y1 }, { x: x1 + bend, y: y1 }, { x: x2 - bend, y: y2 }, { x: x2, y: y2 }];
  }
  if (to.column === from.column) {
    const x = from.x + GRAPH_BOX.width;
    const bulge = GRAPH_BOX.columnGap / 2;
    return [{ x, y: y1 }, { x: x + bulge, y: y1 }, { x: x + bulge, y: y2 }, { x, y: y2 }];
  }
  const x1 = from.x + GRAPH_BOX.width / 2;
  const x2 = to.x + GRAPH_BOX.width / 2;
  const below = Math.max(from.y, to.y) + GRAPH_BOX.height + GRAPH_BOX.rowGap;
  return [{ x: x1, y: from.y + GRAPH_BOX.height }, { x: x1, y: below }, { x: x2, y: below }, { x: x2, y: to.y + GRAPH_BOX.height }];
};

/** This function gives the SVG path of an edge. */
export const edgePath = (from: PlacedNode, to: PlacedNode): string => {
  const [start, first, second, end] = edgeCurve(from, to);
  return `M ${start.x} ${start.y} C ${first.x} ${first.y}, ${second.x} ${second.y}, ${end.x} ${end.y}`;
};

/** This function gives the point of the curve of an edge at a share of its parameter: 0 at the client and 1 at the server. */
const pointAt = (from: PlacedNode, to: PlacedNode, share: number): Point => {
  const [start, first, second, end] = edgeCurve(from, to);
  const rest = 1 - share;
  const mix = (a: number, b: number, c: number, d: number): number => rest ** 3 * a + 3 * rest ** 2 * share * b + 3 * rest * share ** 2 * c + share ** 3 * d;
  return { x: mix(start.x, first.x, second.x, end.x), y: mix(start.y, first.y, second.y, end.y) };
};

/** This function gives the middle of an edge. A label at this place can be on a box: `edgeLabels` gives a free place. */
export const edgeMiddle = (from: PlacedNode, to: PlacedNode): { readonly x: number; readonly y: number } =>
  to.column > from.column
    ? { x: (from.x + GRAPH_BOX.width + to.x) / 2, y: (from.y + to.y + GRAPH_BOX.height) / 2 }
    : to.column === from.column
      ? { x: from.x + GRAPH_BOX.width + (GRAPH_BOX.columnGap * 3) / 8, y: (from.y + to.y + GRAPH_BOX.height) / 2 }
      : { x: (from.x + to.x + GRAPH_BOX.width) / 2, y: Math.max(from.y, to.y) + GRAPH_BOX.height + (GRAPH_BOX.rowGap * 3) / 4 };

/** The text of a label: its size, the width of its widest usual character, the space around it, and its two places at a line */
const LABEL = { fontSize: 11, character: 6.6, space: 1, above: -4, below: 13 } as const;

/** The shares of the curve that a label tries, from the middle to the two ends */
const LABEL_SHARES: readonly number[] = Array.from({ length: 97 }, (_, index) => 0.5 + (index % 2 === 0 ? -1 : 1) * Math.ceil(index / 2) * 0.01);

interface Area {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

const overlap = (a: Area, b: Area): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/**
 * This function gives the place of the label of each edge: the middle of its text and its baseline. A long edge crosses
 * the columns between its two boxes, so a label in its middle can be on a box. Thus each label takes the place nearest
 * to the middle of its curve, above the line or below it, that is on no box and on no other label. The short edges
 * choose first, because they have the least space. An edge with no free place keeps its middle.
 */
export const edgeLabels = (layout: GraphLayout, textOf: (edge: GraphEdge) => string): ReadonlyMap<GraphEdge, { readonly x: number; readonly y: number }> => {
  const boxes = new Map(layout.nodes.map((node) => [node.service, node]));
  const taken: Area[] = layout.nodes.map(({ x, y }) => ({ left: x, right: x + GRAPH_BOX.width, top: y, bottom: y + GRAPH_BOX.height }));
  const drawn = layout.edges
    .flatMap((edge) => {
      const from = boxes.get(edge.client);
      const to = boxes.get(edge.server);
      return from === undefined || to === undefined ? [] : [{ edge, from, to, columns: Math.abs(to.column - from.column) }];
    })
    .toSorted((a, b) => a.columns - b.columns);
  const labels = new Map<GraphEdge, Point>();
  for (const { edge, from, to } of drawn) {
    const half = (textOf(edge).length * LABEL.character) / 2 + LABEL.space;
    const areaOf = ({ x, y }: Point): Area => ({ left: x - half, right: x + half, top: y - LABEL.fontSize - LABEL.space, bottom: y + LABEL.space + 2 });
    const places = LABEL_SHARES.flatMap((share) => {
      const { x, y } = pointAt(from, to, share);
      return [{ x, y: y + LABEL.above }, { x, y: y + LABEL.below }];
    });
    const middle = pointAt(from, to, 0.5);
    const place = places.find((each) => !taken.some((area) => overlap(areaOf(each), area))) ?? { x: middle.x, y: middle.y + LABEL.above };
    taken.push(areaOf(place));
    labels.set(edge, place);
  }
  return labels;
};
