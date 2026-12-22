/**
 * The newest points of one metric, in the metrics view. A series of PromQL has only labels, so this list reads the
 * route `points`, which gives the full record of each point: its value, its scope, its attributes and its resource.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { useState, type ReactNode } from "react";
import { Pairs, RecordBlocks, RecordButton, type Pair } from "./details.tsx";
import { bucketsText, POINT_LIMIT, pointParams, pointText, readPoints, type PointRow } from "./metrics.ts";
import { scopeText, valueText, type SinkQuery, type TimeRange } from "./model.ts";
import { colorsOf, useLoad, useTimeText } from "./shared.ts";

interface PointsProps {
  readonly metric: string;
  readonly query: SinkQuery;
  readonly range: TimeRange;
  readonly service: string;
  readonly theme: GrafanaTheme2;
  readonly narrow: boolean;
  readonly reload: number;
  /** True for the first list of the view: the details of its newest point are open first */
  readonly first: boolean;
}

/** The newest points of a metric. Each one is a button that opens the details of the point. */
export const PointsList = ({ metric, query, range, service, theme, narrow, reload, first }: PointsProps): ReactNode => {
  const load = useLoad(async () => readPoints(await query("points", pointParams(metric, range, service))), [query, metric, range.fromMs, range.toMs, service, reload], "metric points");
  const c = colorsOf(theme);
  const points = load.state === "done" ? load.data : [];
  return (
    <section data-testid="points" style={{ marginTop: 16, fontSize: theme.typography.bodySmall.fontSize }}>
      <h3 style={{ margin: "0 0 4px", fontSize: theme.typography.h5.fontSize, overflowWrap: "anywhere" }}>Newest points of {metric}</h3>
      {load.state === "loading" ? <span style={{ color: c.muted }}>Loading…</span> : null}
      {load.state === "failed" ? <p role="alert">The sink gave no points: {load.problem}</p> : null}
      {load.state === "done" && points.length === 0 ? <span style={{ color: c.muted }}>No points in this range.</span> : null}
      {points.length >= POINT_LIMIT ? <span style={{ color: c.muted }}>The newest {POINT_LIMIT} points of the range</span> : null}
      <ol aria-label={`Points of ${metric}`} style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {points.map((point, i) => (
          <PointLine key={`${point.timeMs}-${i}`} point={point} firstOpen={first && i === 0} theme={theme} narrow={narrow} />
        ))}
      </ol>
    </section>
  );
};

interface PointProps {
  readonly point: PointRow;
  readonly theme: GrafanaTheme2;
  readonly narrow: boolean;
}

const PointLine = ({ point, firstOpen, theme, narrow }: PointProps & { readonly firstOpen: boolean }): ReactNode => {
  const at = useTimeText();
  const [open, setOpen] = useState(firstOpen);
  const c = colorsOf(theme);
  return (
    <li data-point={point.metric} style={{ padding: "4px 8px", borderBottom: `1px solid ${c.border}` }}>
      <RecordButton open={open} onToggle={() => setOpen(!open)} theme={theme}>
        <span style={{ color: c.muted }}>{at(point.timeMs)}</span>
        <span style={{ color: c.muted, overflowWrap: "anywhere" }}>{point.service}</span>
        <span>{pointText(point)}</span>
      </RecordButton>
      {open ? <PointDetails point={point} theme={theme} narrow={narrow} /> : null}
    </li>
  );
};

/**
 * The details of one metric point: its time, service and value, its scope, its attributes and its resource. A point from
 * a sink before 0.4.10 has no resource and no scope.
 */
const PointDetails = ({ point, theme, narrow }: PointProps): ReactNode => {
  const at = useTimeText();
  const { histogram, scope, value } = point;
  const pairs: Pair[] = [
    ["Time", at(point.timeMs)],
    ["Service", point.service],
    [histogram === null ? "Value" : "Sum", value === null ? "none" : String(value)],
    ...(histogram === null ? [] : ([["Count", valueText(histogram.count)], ["Buckets", bucketsText(histogram)]] as const)),
    ...(scope === null ? [] : [["Scope", scopeText(scope)] as const]),
  ];
  return (
    <div data-testid="point-details" style={{ display: "grid", gap: 8, padding: "4px 0 8px" }}>
      <Pairs pairs={pairs} theme={theme} narrow={narrow} label="Details of the point" />
      <RecordBlocks attributes={point.attributes} resource={point.resource} theme={theme} narrow={narrow} />
    </div>
  );
};
