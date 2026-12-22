/**
 * The saved view "Service graph" of the traces tab. It draws the services as boxes and the calls between them as arrows. The
 * width of an arrow follows its rate, and an arrow with errors is red. A table under the drawing gives the rate, the
 * errors and the p95 of each edge. A note under the count tells when the graph shows only the last 24 hours of the range,
 * or only the edges with the most calls.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { EmptyState } from "@grafana/ui";
import type { CSSProperties, ReactNode } from "react";
import type { SinkQuery, TimeRange } from "./model.ts";
import { edgeLabels, edgePath, GRAPH_BOX, graphLayout } from "./service-graph-layout.ts";
import { errorShareText, graphRangeClipped, rateText, readServiceGraph, serviceGraphParams, type GraphEdge } from "./service-graph.ts";
import { colorsOf, useLoad } from "./shared.ts";
import { LoadProblem } from "./too-old-view.tsx";
import { durationText } from "./traces.ts";

/** The text on an edge: its rate, and the share of its errors when it has one */
const edgeText = (edge: GraphEdge): string => `${rateText(edge.ratePerS)}${edge.errors > 0 ? ` · ${errorShareText(edge.errorShare)}` : ""}`;

interface ServiceGraphProps {
  readonly query: SinkQuery;
  readonly range: TimeRange;
  readonly service: string;
  readonly theme: GrafanaTheme2;
  readonly reload: number;
  readonly narrow: boolean;
}

const edgeKey = (edge: GraphEdge): string => `${edge.client}>${edge.server}`;

/** The saved view of the service graph: the drawing and the table of the edges */
export const ServiceGraphPanel = ({ query, range, service, theme, reload, narrow }: ServiceGraphProps): ReactNode => {
  const load = useLoad(async () => readServiceGraph(await query("service-graph", serviceGraphParams(range, service))), [query, range.fromMs, range.toMs, service, reload], "service graph");
  const c = colorsOf(theme);
  if (load.state === "loading") return <p style={{ color: c.muted }}>Loading…</p>;
  if (load.state === "failed") {
    return <LoadProblem tab="Service graph" title="The service graph failed" load={load} theme={theme} />;
  }
  const graph = load.data;
  if (graph.edges.length === 0) {
    return (
      <section data-view="service-graph" aria-label="Service graph">
        <EmptyState variant="not-found" message="No calls between services" hideImage={narrow}>
          A call is a span whose parent span has another service. Each service must export its spans with the trace context.
        </EmptyState>
      </section>
    );
  }
  const layout = graphLayout(graph);
  const places = new Map(layout.nodes.map((node) => [node.service, node]));
  const labels = edgeLabels(layout, edgeText);
  const most = Math.max(...layout.edges.map((edge) => edge.calls));
  const red = theme.visualization.getColorByName("red");
  const line = theme.visualization.getColorByName("blue");
  const small = theme.typography.bodySmall.fontSize;
  const cell: CSSProperties = { fontFamily: theme.typography.fontFamilyMonospace, textAlign: "right", padding: "4px 0 4px 8px" };
  return (
    <section data-view="service-graph" aria-label="Service graph">
      <p style={{ color: c.muted, margin: "12px 0" }} data-testid="graph-summary">
        {graph.nodes.length === 1 ? "1 service" : `${graph.nodes.length} services`}, {graph.edges.length === 1 ? "1 edge" : `${graph.edges.length} edges`}
        {graph.truncated ? ` (the ${graph.edges.length} with the most calls)` : ""}
        {graphRangeClipped(range) ? ". The range is longer than 24 hours: the graph shows its last 24 hours" : ""}
      </p>
      <div style={{ overflowX: "auto" }}>
        <svg width={layout.width} height={layout.height} viewBox={`0 0 ${layout.width} ${layout.height}`} role="img" aria-label="The calls between the services">
          <defs>
            <marker id="graph-arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke" />
            </marker>
          </defs>
          {layout.edges.map((edge) => {
            const from = places.get(edge.client);
            const to = places.get(edge.server);
            if (from === undefined || to === undefined) return null;
            const label = labels.get(edge);
            const color = edge.errors > 0 ? red : line;
            return (
              <g key={edgeKey(edge)} data-edge={edgeKey(edge)}>
                <title>
                  {`${edge.client} → ${edge.server}: ${rateText(edge.ratePerS)}, ${errorShareText(edge.errorShare)} errors, p95 ${durationText(edge.p95Ms)}`}
                </title>
                <path d={edgePath(from, to)} fill="none" stroke={color} strokeWidth={1 + (3 * edge.calls) / most} markerEnd="url(#graph-arrow)" opacity={0.85} />
                <text x={label?.x} y={label?.y} textAnchor="middle" fontSize={11} fill={edge.errors > 0 ? red : c.muted}>
                  {edgeText(edge)}
                </text>
              </g>
            );
          })}
          {layout.nodes.map((node) => (
            <g key={node.service} data-node={node.service} transform={`translate(${node.x} ${node.y})`}>
              <rect width={GRAPH_BOX.width} height={GRAPH_BOX.height} rx={6} fill={c.canvas} stroke={node.errors > 0 ? red : c.border} strokeWidth={node.errors > 0 ? 2 : 1} />
              <text x={GRAPH_BOX.width / 2} y={20} textAnchor="middle" fontSize={13} fill={c.text}>
                {node.service.length > 20 ? `${node.service.slice(0, 19)}…` : node.service}
              </text>
              <text x={GRAPH_BOX.width / 2} y={37} textAnchor="middle" fontSize={11} fill={c.muted}>
                {node.spans.toLocaleString("en-US")} spans{node.errors > 0 ? ` · ${node.errors.toLocaleString("en-US")} errors` : ""}
              </text>
            </g>
          ))}
        </svg>
      </div>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: small, marginTop: 12 }} data-testid="graph-edges">
        <thead>
          <tr style={{ color: c.muted, textAlign: "left" }}>
            <th style={{ fontWeight: "normal" }}>Call</th>
            <th style={{ fontWeight: "normal", textAlign: "right" }}>Rate</th>
            <th style={{ fontWeight: "normal", textAlign: "right" }}>Errors</th>
            {narrow ? null : <th style={{ fontWeight: "normal", textAlign: "right" }}>p50</th>}
            <th style={{ fontWeight: "normal", textAlign: "right" }}>p95</th>
          </tr>
        </thead>
        <tbody>
          {graph.edges.map((edge) => (
            <tr key={edgeKey(edge)} data-row={edgeKey(edge)} style={{ borderTop: `1px solid ${c.border}` }}>
              <td style={{ padding: "4px 0" }}>
                {edge.client} → {edge.server}
              </td>
              <td style={cell} title={`${edge.calls.toLocaleString("en-US")} calls`}>
                {rateText(edge.ratePerS)}
              </td>
              <td style={{ ...cell, color: edge.errors > 0 ? red : undefined }}>{errorShareText(edge.errorShare)}</td>
              {narrow ? null : <td style={cell}>{durationText(edge.p50Ms)}</td>}
              <td style={cell} title={edge.sampled < edge.calls ? `the newest ${edge.sampled.toLocaleString("en-US")} of ${edge.calls.toLocaleString("en-US")} calls` : undefined}>
                {durationText(edge.p95Ms)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
};
