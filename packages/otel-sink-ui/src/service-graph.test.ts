import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { sampleServiceGraph } from "./sample.ts";
import { edgeLabels, edgePath, GRAPH_BOX, graphLayout, type GraphLayout } from "./service-graph-layout.ts";
import { errorShareText, GRAPH_EDGE_LIMIT, GRAPH_MAX_RANGE_MS, graphRangeClipped, rateText, readServiceGraph, serviceGraphParams } from "./service-graph.ts";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const HOUR = 60 * 60 * 1000;

const edge = (client: string, server: string, calls = 10) => ({ client, server, calls, ratePerS: calls / 3600, errors: 0, errorShare: 0, p50Ms: 5, p95Ms: 9 });

describe("the model of the service graph", () => {
  it("gives the parameters of a time range and a service", () => {
    const range = { fromMs: NOW - HOUR + 0.5, toMs: NOW - 0.5 };
    expect(serviceGraphParams(range)).toEqual({ since: NOW - HOUR, until: NOW, limit: GRAPH_EDGE_LIMIT });
    expect(serviceGraphParams(range, "api")).toEqual({ since: NOW - HOUR, until: NOW, limit: GRAPH_EDGE_LIMIT, service: "api" });
    expect(graphRangeClipped(range)).toBe(false);
  });

  it("asks for the last 24 hours of a longer range, the longest window of the sink", () => {
    const week = { fromMs: NOW - 7 * 24 * HOUR, toMs: NOW };
    expect(graphRangeClipped(week)).toBe(true);
    expect(serviceGraphParams(week)).toEqual({ since: NOW - GRAPH_MAX_RANGE_MS, until: NOW, limit: GRAPH_EDGE_LIMIT });
    const day = { fromMs: NOW - GRAPH_MAX_RANGE_MS, toMs: NOW };
    expect(graphRangeClipped(day)).toBe(false);
    expect(serviceGraphParams(day)["since"]).toBe(NOW - GRAPH_MAX_RANGE_MS);
  });

  it("reads the nodes and the edges, skips a bad row, and adds a node for each service of an edge", () => {
    const graph = readServiceGraph({
      nodes: [{ service: "api", spans: 4, errors: 1 }, { spans: 3 }],
      edges: [edge("web", "api"), { client: "web", calls: 3 }, { client: "api", server: "db", calls: 2, errors: 1 }],
    });
    expect(graph.nodes).toEqual([
      { service: "api", spans: 4, errors: 1 },
      { service: "web", spans: 0, errors: 0 },
      { service: "db", spans: 0, errors: 0 },
    ]);
    expect(graph.edges.map((e) => [e.client, e.server, e.errorShare])).toEqual([
      ["web", "api", 0],
      ["api", "db", 0.5],
    ]);
    // An edge with no `sampled` comes from a sink that read each call.
    expect(graph.edges.map((e) => e.sampled)).toEqual([10, 2]);
    expect(graph.truncated).toBe(false);
    expect(readServiceGraph({ nodes: [], edges: [{ ...edge("a", "b", 5000), sampled: 1000 }], truncated: true })).toMatchObject({ edges: [{ sampled: 1000 }], truncated: true });
    expect(readServiceGraph("not a graph")).toEqual({ nodes: [], edges: [], truncated: false });
  });

  it("puts each service in a column after the columns of its callers, and only the call that closes a loop goes back", () => {
    const nodes = ["web", "api", "db", "cache", "alone"].map((service) => ({ service, spans: 1, errors: 0 }));
    const edges = [edge("web", "api"), edge("api", "db"), edge("web", "cache"), edge("cache", "db"), edge("db", "api"), edge("web", "web")];
    const drawing = graphLayout(readServiceGraph({ nodes, edges }));
    const at = new Map(drawing.nodes.map((node) => [node.service, node]));
    expect([...at.values()].map((node) => [node.service, node.column])).toEqual([
      ["alone", 0],
      ["web", 0],
      ["api", 1],
      ["cache", 1],
      ["db", 2],
    ]);
    const step = GRAPH_BOX.width + GRAPH_BOX.columnGap;
    for (const node of drawing.nodes) expect(node.x, node.service).toBe(GRAPH_BOX.margin + node.column * step);
    expect(drawing.width).toBe(2 * GRAPH_BOX.margin + 3 * GRAPH_BOX.width + 2 * GRAPH_BOX.columnGap);
    expect(drawing.height).toBe(2 * GRAPH_BOX.margin + 2 * (GRAPH_BOX.height + GRAPH_BOX.rowGap));
    // The order of the services and of the edges in the answer has no effect.
    const other = graphLayout(readServiceGraph({ nodes: nodes.toReversed(), edges: edges.toReversed() }));
    expect(other.nodes).toEqual(drawing.nodes);
  });

  it("puts a loop of services with no first caller in columns from its first name", () => {
    const drawing = graphLayout(readServiceGraph({ nodes: [], edges: [edge("b", "a"), edge("a", "b")] }));
    expect(drawing.nodes.map((node) => [node.service, node.column])).toEqual([
      ["a", 0],
      ["b", 1],
    ]);
    const [a, b] = drawing.nodes;
    // The edge from b back to a curves below the boxes.
    expect(edgePath(b!, a!)).toMatch(/^M \d+ \d+ C /);
    expect(edgePath(a!, b!).startsWith(`M ${a!.x + GRAPH_BOX.width} `)).toBe(true);
    expect(graphLayout({ nodes: [], edges: [], truncated: false })).toEqual({ nodes: [], edges: [], width: 0, height: 0 });
  });

  it("crosses no two calls when an order of the services has no crossing", () => {
    // The order of the names crosses the two calls. The layout turns the second column.
    const drawing = graphLayout(readServiceGraph({ nodes: [], edges: [edge("a", "z"), edge("b", "y")] }));
    const y = (service: string): number => drawing.nodes.find((node) => node.service === service)?.y ?? Number.NaN;
    expect(Math.sign(y("a") - y("b"))).toBe(Math.sign(y("z") - y("y")));
  });

  it("gives each service its own box inside the drawing, for any graph and any names", () => {
    const name = fc.oneof(fc.constantFrom("0", "1", "services", "api", "__proto__"), fc.string({ minLength: 1, maxLength: 6 }));
    fc.assert(
      fc.property(fc.array(fc.tuple(name, name), { maxLength: 40 }), (pairs) => {
        const graph = readServiceGraph({ nodes: [], edges: pairs.map(([client, server]) => edge(client, server)) });
        const { nodes, width, height } = graphLayout(graph);
        expect(nodes.map((node) => node.service).toSorted()).toEqual(graph.nodes.map((node) => node.service).toSorted());
        for (const node of nodes) {
          expect(node.x >= 0 && node.y >= 0 && node.x + GRAPH_BOX.width <= width && node.y + GRAPH_BOX.height <= height).toBe(true);
          const over = nodes.filter((other) => other !== node && Math.abs(other.x - node.x) < GRAPH_BOX.width && Math.abs(other.y - node.y) < GRAPH_BOX.height);
          expect(over).toEqual([]);
        }
      }),
      { seed: 1222, numRuns: 100 },
    );
  });

  /** This function gives the count of the pairs of a label with a box, and of two labels, that are on each other. */
  const labelProblems = (drawing: GraphLayout, text: string): number => {
    const labels = [...edgeLabels(drawing, () => text).values()];
    const half = text.length * 3;
    const onBox = labels.flatMap(({ x, y }) =>
      drawing.nodes.filter((node) => x + half > node.x && x - half < node.x + GRAPH_BOX.width && y > node.y && y - 11 < node.y + GRAPH_BOX.height),
    );
    const onLabel = labels.flatMap((a, index) => labels.slice(index + 1).filter((b) => Math.abs(a.x - b.x) < 2 * half && Math.abs(a.y - b.y) < 11));
    return onBox.length + onLabel.length;
  };

  it("puts no label on a box and on no other label, when a call passes the box of a third service", () => {
    // The three boxes are in one row, so the call from a to c goes behind b and beside the two other calls.
    const box = (service: string, column: number) => ({ service, spans: 1, errors: 0, column, x: 16 + column * (GRAPH_BOX.width + GRAPH_BOX.columnGap), y: 16 });
    const graph = readServiceGraph({ nodes: [], edges: [edge("a", "c"), edge("a", "b"), edge("b", "c")] });
    const row: GraphLayout = { nodes: [box("a", 0), box("b", 1), box("c", 2)], edges: graph.edges, width: 662, height: 108 };
    expect(edgeLabels(row, () => "2.5/s").size).toBe(3);
    expect(labelProblems(row, "2.5/s")).toBe(0);
    expect(labelProblems(row, "2.5/s · 3.3%")).toBe(0);
    // A short edge has its label above its middle.
    expect(edgeLabels(row, () => "2.5/s").get(graph.edges[1]!)).toEqual({ x: 16 + GRAPH_BOX.width + GRAPH_BOX.columnGap / 2, y: 16 + GRAPH_BOX.height / 2 - 4 });
    expect(labelProblems(graphLayout(readServiceGraph(sampleServiceGraph({ since: NOW - HOUR, until: NOW }))), "2.5/s · 3.3%")).toBe(0);
  });

  it("gives the text of a rate and of an error share", () => {
    expect([0, 0.001, 0.05, 1 / 60, 0.9999, 2.345, 123.4, 1234.5, Number.NaN].map(rateText)).toEqual([
      "0/s",
      "0.06/min",
      "3/min",
      "1/min",
      "1/s",
      "2.3/s",
      "123/s",
      "1,235/s",
      "0/s",
    ]);
    expect([errorShareText(0), errorShareText(1 / 3), errorShareText(0.03)]).toEqual(["0%", "33.3%", "3%"]);
  });

  it("gives a sample graph with errors on one edge, and the edges of one service", () => {
    const graph = readServiceGraph(sampleServiceGraph({ since: NOW - HOUR, until: NOW }));
    expect(graph.nodes.map((node) => node.service)).toEqual(["checkout", "gateway", "inventory", "ledger", "payments"]);
    expect(graph.edges.filter((e) => e.errors > 0).map((e) => `${e.client}>${e.server}`)).toEqual(["gateway>checkout", "checkout>payments"]);
    expect(graph.edges[0]?.ratePerS).toBe(5400 / 3600);
    const one = readServiceGraph(sampleServiceGraph({ service: "ledger" }));
    expect(one.edges.map((e) => `${e.client}>${e.server}`)).toEqual(["payments>ledger"]);
  });
});
