/**
 * The profiles view: the flame graph of the CPU profiles or the heap profiles of the time range and the service. The root is at the top, and
 * each row below holds the functions that the row above starts. A click on a function fills the width with it. The
 * layout comes from `flameLayout` in `profiles.ts`. Below the graph, the view lists the spans that ran during the
 * profiles of the function, with the precision of that list. A click on a span opens its trace. The view can also have
 * the samples of one span only: a button of a span in the traces view opens it that way.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { Button, EmptyState, RadioButtonGroup } from "@grafana/ui";
import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { DownloadButtons } from "./download-buttons.tsx";
import { flameTable } from "./download.ts";
import type { SinkQuery, TimeRange } from "./model.ts";
import {
  flameLayout,
  flameParams,
  flameSpansParams,
  flameSpansText,
  frameHue,
  functionAt,
  readFlame,
  readFlameSpans,
  shareText,
  PROFILE_KINDS,
  type FlameGraph,
  type FlameNode,
  type FlameRect,
  type FlameSpans,
  profileKindOf,
  type ProfileKind,
  type ProfileKindId,
} from "./profiles.ts";
import { colorsOf, useLoad, useTimeText, useWidth } from "./shared.ts";
import { LoadProblem } from "./too-old-view.tsx";
import { durationText } from "./traces.ts";
import { profileValueText } from "./units.ts";

interface ProfilesProps {
  readonly query: SinkQuery;
  readonly range: TimeRange;
  readonly service: string;
  readonly theme: GrafanaTheme2;
  readonly reload: number;
  /** The span whose samples the graph has, or undefined for the samples of the time range */
  readonly span?: string | undefined;
  /** This function opens a trace with one of its spans. */
  readonly onTrace: (trace: string, span?: string) => void;
}

/** The spans that ran during the profiles of one function: the precision of the list, and one row for each span */
const FunctionSpans = ({ node, kind, query, range, service, theme, reload, span: only, onTrace }: ProfilesProps & { readonly node: FlameNode; readonly kind: ProfileKind }): ReactNode => {
  const load = useLoad(async (): Promise<FlameSpans> => {
    const found = readFlameSpans(await query("flame/spans", flameSpansParams(node, range, service, kind, only)));
    if (found === undefined) throw new Error("The answer of the sink is not a list of spans.");
    return found;
  }, [query, node.name, node.file, range.fromMs, range.toMs, service, reload, kind, only], "spans of a function");
  const timeText = useTimeText();
  const c = colorsOf(theme);
  const exact = load.state === "done" && load.data.precision === "exact";
  const cell = { padding: "2px 12px 2px 0", borderTop: `1px solid ${c.border}`, whiteSpace: "nowrap" } as const;
  return (
    <section aria-label={`Spans of ${node.name}`} data-testid="function-spans" style={{ marginTop: 16, fontSize: 13 }}>
      <h3 style={{ margin: "0 0 4px", fontSize: 14, overflowWrap: "anywhere" }}>{exact ? "Spans of" : "Spans at the time of"} {node.name}</h3>
      {load.state === "loading" ? <span aria-live="polite">Loading…</span> : null}
      {load.state === "failed" ? <LoadProblem tab="The spans of a function" title="The spans of the function are not available" severity="warning" load={load} theme={theme} /> : null}
      {load.state === "done" ? (
        <p data-testid="function-spans-precision" style={{ margin: "0 0 8px", color: c.muted }}>
          {flameSpansText(load.data)}
        </p>
      ) : null}
      {load.state === "done" && load.data.spans.length === 0 ? <p style={{ margin: 0 }}>{exact ? "The sink has none of the spans of these samples." : "No span of the service ran during these profiles."}</p> : null}
      {load.state === "done" && load.data.spans.length > 0 ? (
        <div style={{ overflowX: "auto" }}>
          <table style={{ borderCollapse: "collapse", fontVariantNumeric: "tabular-nums" }}>
            <thead>
              <tr style={{ textAlign: "left", color: c.muted }}>
                <th style={cell}>Span</th>
                <th style={cell}>Service</th>
                <th style={cell}>Start</th>
                <th style={cell}>Duration</th>
                <th style={cell} title="The time that the span shares with the profiles of the function">
                  Overlap
                </th>
                {exact ? (
                  <th style={cell} title="The sum of the samples of the function that ran in the span">
                    In the function
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {load.data.spans.map((span) => (
                <tr key={`${span.traceId}/${span.spanId}`}>
                  <td style={cell}>
                    <Button size="sm" fill="text" onClick={() => onTrace(span.traceId, span.spanId)} title="Open the trace of this span">
                      {span.name}
                    </Button>
                  </td>
                  <td style={cell}>{span.service}</td>
                  <td style={cell}>{timeText(span.startMs)}</td>
                  <td style={cell}>{durationText(span.durationMs)}</td>
                  <td style={cell}>{durationText(span.overlapMs)}</td>
                  {exact ? <td style={cell}>{profileValueText(span.total ?? 0, kind.unit)}</td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
};

/** The height of one row of the flame graph, in pixels */
const ROW = 22;

/** The choices of the kind of profile, for the switch of the view */
const KIND_OPTIONS = PROFILE_KINDS.map(({ id, label, description }) => ({ value: id, label, description }));

/** This function gives the text of the tooltip of a rectangle: the function, its file, and its self and total values. */
const tipOf = (rect: FlameRect, graph: FlameGraph): string => {
  const { node } = rect;
  const unit = graph.sampleUnit;
  return [
    node.name,
    ...(node.file === "" ? [] : [node.file]),
    `total: ${profileValueText(node.total, unit)} (${shareText(node.total, graph.root.total)})`,
    `self: ${profileValueText(node.self, unit)} (${shareText(node.self, graph.root.total)})`,
  ].join("\n");
};

/** The properties of the profiles view: the page holds the kind of profile, so its link has it. */
interface ProfilesViewProps extends ProfilesProps {
  readonly kind: ProfileKindId;
  /** This function gets the kind of profile that a person chose */
  readonly onKind: (kind: ProfileKindId) => void;
  /** This function changes the graph from the samples of one span to the samples of the time range. */
  readonly onAllSamples: () => void;
}

/** The profiles view: the count of the profiles, the total, the flame graph, and the spans of the function in focus */
export const ProfilesView = ({ query, range, service, theme, reload, kind: kindId, onKind, span, onAllSamples, onTrace }: ProfilesViewProps): ReactNode => {
  const [ref, width] = useWidth();
  const [focus, setFocus] = useState<readonly number[]>([]);
  const kind = profileKindOf(kindId);
  const load = useLoad(async (): Promise<FlameGraph> => {
    const graph = readFlame(await query("flame", flameParams(range, service, kind, span)));
    if (graph === undefined) throw new Error("The answer of the sink is not a flame graph.");
    return graph;
  }, [query, range.fromMs, range.toMs, service, reload, kind, span], "flame graph");
  // A new graph starts with no focus: a path into the old graph can name another function.
  useEffect(() => setFocus([]), [range.fromMs, range.toMs, service, reload, kind, span]);
  const c = colorsOf(theme);
  const graph = load.state === "done" ? load.data : null;
  // A rectangle narrower than one pixel is not drawn.
  const rects = graph === null ? [] : flameLayout(graph.root, focus, width > 0 ? 1 / width : undefined);
  const rows = rects.reduce((most, rect) => Math.max(most, rect.depth + 1), 0);
  const hot = graph === null ? undefined : functionAt(graph.root, focus);
  const open = (rect: FlameRect): void => setFocus(rect.path);
  const key = (event: KeyboardEvent, rect: FlameRect): void => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      open(rect);
    }
  };
  return (
    <div ref={ref} style={{ marginTop: 12 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12, minHeight: 32, color: c.muted, fontSize: 13 }}>
        <RadioButtonGroup aria-label="Kind of profile" options={KIND_OPTIONS} value={kindId} onChange={onKind} size="sm" />
        <span aria-live="polite">
          {load.state === "loading"
            ? "Loading…"
            : graph !== null
              ? `${graph.profiles} ${graph.profiles === 1 ? "profile" : "profiles"} · ${profileValueText(graph.root.total, graph.sampleUnit)} of ${graph.sampleType || "values"}`
              : ""}
        </span>
        {span === undefined ? null : (
          <span data-testid="flame-span" style={{ display: "inline-flex", alignItems: "center", gap: 8, color: c.text }}>
            Only the samples of the span {span}
            <Button size="sm" variant="secondary" onClick={onAllSamples} title="Show the samples of all the spans of the time range">
              All samples
            </Button>
          </span>
        )}
        {focus.length > 0 ? (
          <Button size="sm" variant="secondary" onClick={() => setFocus([])}>
            Show all
          </Button>
        ) : null}
      </div>
      {load.state === "failed" ? <LoadProblem tab="Profiles" title="The profiles query failed" load={load} theme={theme} /> : null}
      {graph !== null && graph.root.total === 0 ? (
        <div style={{ marginTop: 24 }}>
          <EmptyState variant="not-found" message={span === undefined ? "No profiles in the time range" : "No samples of the span"}>
            {span !== undefined
              ? "The span ran on no sample, or the samples have no span ids. The option spans: true of startNodeProfiles of @mark1russell7/otel-ts/node/profile puts the span id on each CPU sample."
              : kindId === "cpu"
                ? "A Node.js service sends its CPU profiles with startNodeProfiles of @mark1russell7/otel-ts/node/profile."
                : `A Node.js service sends these profiles with startNodeProfiles of @mark1russell7/otel-ts/node/profile and the option ${kindId === "alloc" ? "heap: true" : 'heap: { kind: "inuse" }'}.`}
          </EmptyState>
        </div>
      ) : null}
      {graph !== null && graph.root.total > 0 ? <DownloadButtons name="profile" table={() => flameTable(graph)} json={() => graph} /> : null}
      {graph !== null && graph.root.total > 0 ? (
        <div role="tree" aria-label="Flame graph" style={{ position: "relative", height: rows * ROW, marginTop: 8, overflow: "hidden" }}>
          {rects.map((rect) => (
            <div
              key={rect.path.join(".")}
              role="treeitem"
              aria-level={rect.depth + 1}
              aria-selected={rect.focus && rect.path.length === focus.length}
              tabIndex={0}
              title={tipOf(rect, graph)}
              onClick={() => open(rect)}
              onKeyDown={(event) => key(event, rect)}
              style={{
                position: "absolute",
                top: rect.depth * ROW,
                left: `${rect.x * 100}%`,
                width: `${rect.width * 100}%`,
                height: ROW - 2,
                padding: "0 4px",
                overflow: "hidden",
                whiteSpace: "nowrap",
                textOverflow: "ellipsis",
                fontSize: 12,
                lineHeight: `${ROW - 2}px`,
                cursor: "pointer",
                // The parents of the focused node are gray, with the text color of the theme.
                color: rect.depth < focus.length ? c.text : "#1b1b1b",
                background: rect.depth < focus.length ? c.border : `hsl(${frameHue(rect.node.name)} 85% ${rect.focus ? 62 : 70}%)`,
                borderRight: `1px solid ${c.canvas}`,
              }}
            >
              {rect.node.name}
            </div>
          ))}
        </div>
      ) : null}
      {hot === undefined ? null : <FunctionSpans node={hot} kind={kind} span={span} query={query} range={range} service={service} theme={theme} reload={reload} onTrace={onTrace} />}
    </div>
  );
};
