/**
 * The saved view "Shape" of the traces tab. It shows the record of the daily checks of the shape of the traces. Each
 * measure of each service has its state, its newest value, its level and its limit. The view also shows the age, and
 * the retired services with their reasons.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { Alert, Badge, type BadgeColor, EmptyState } from "@grafana/ui";
import type { CSSProperties, ReactNode } from "react";
import { DownloadButtons } from "./download-buttons.tsx";
import { shapeTable } from "./download.ts";
import type { SinkQuery } from "./model.ts";
import { colorsOf, useLoad } from "./shared.ts";
import { readShapeRecord, shapeAge, shapeLosses, shapeServices, shapeValueText, type ShapeRetired, type ShapeState, type ShapeVerdict } from "./shape.ts";

/** The color and the text of each state */
const STATE_BADGE: Readonly<Record<ShapeState, { readonly color: BadgeColor; readonly text: string }>> = {
  loss: { color: "red" as BadgeColor, text: "loss" },
  hold: { color: "blue" as BadgeColor, text: "hold" },
  gain: { color: "green" as BadgeColor, text: "gain" },
  "too-few": { color: "orange" as BadgeColor, text: "too few runs" },
};

/** The badge of a quiet measure: the service stopped its traces. It fails the gate, as a loss does. */
const quietBadge = (silentRuns: number): { readonly color: BadgeColor; readonly text: string } => ({
  color: "red" as BadgeColor,
  text: silentRuns === 1 ? "quiet 1 run" : `quiet ${silentRuns} runs`,
});

const BADGE: CSSProperties = { lineHeight: "16px" };

interface ShapeViewProps {
  readonly query: SinkQuery;
  readonly theme: GrafanaTheme2;
  readonly reload: number;
  readonly now: () => number;
  readonly narrow: boolean;
}

/** The saved view of the shape: the record of the daily checks, the services with a loss first */
export const ShapeView = ({ query, theme, reload, now, narrow }: ShapeViewProps): ReactNode => {
  const load = useLoad(async () => readShapeRecord(await query("trace-shape/ratchet", {})), [query, reload], "trace shape");
  const c = colorsOf(theme);
  if (load.state === "loading") return <p style={{ color: c.muted }}>Loading…</p>;
  if (load.state === "failed") {
    return (
      <Alert severity="error" title="The record of the shape checks failed">
        {load.problem}. A sink before the daily check of the shape has no record.
      </Alert>
    );
  }
  const record = load.data;
  const age = shapeAge(record, now());
  const losses = shapeLosses(record).length;
  return (
    <section data-view="trace-shape" aria-label="Shape of the traces">
      <p style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", margin: "12px 0" }} data-testid="shape-summary">
        <Badge color={(losses > 0 ? "red" : "green") as BadgeColor} text={losses === 1 ? "1 loss" : `${losses} losses`} style={BADGE} />
        <span data-age={age.ms ?? ""}>Checked {age.text}</span>
        {age.stale && record.lastMs !== null ? <Badge color={"orange" as BadgeColor} text="stale" style={BADGE} /> : null}
        <span style={{ color: c.muted }}>{record.runs === 1 ? "1 daily run" : `${record.runs} daily runs`}</span>
      </p>
      {record.verdicts.length === 0 ? (
        <EmptyState variant="not-found" message="No shape checks yet" hideImage={narrow}>
          The sink checks the shape of the traces of each day. The first check comes 5 minutes after the first full day.
        </EmptyState>
      ) : null}
      {record.verdicts.length > 0 ? <DownloadButtons name="shape" table={() => shapeTable(record.verdicts)} json={() => record} /> : null}
      {shapeServices(record.verdicts).map((group) => (
        <div key={group.service} data-service={group.service} style={{ margin: "12px 0" }}>
          <h4 style={{ display: "flex", gap: 8, alignItems: "center", margin: "0 0 4px" }}>
            {group.service}
            {group.losses > 0 ? <Badge color={"red" as BadgeColor} text={group.losses === 1 ? "1 loss" : `${group.losses} losses`} style={BADGE} /> : null}
          </h4>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: theme.typography.bodySmall.fontSize }}>
            <thead>
              <tr style={{ color: c.muted, textAlign: "left" }}>
                <th style={{ fontWeight: "normal" }}>Measure</th>
                <th style={{ fontWeight: "normal", textAlign: "right" }}>Newest</th>
                {narrow ? null : <th style={{ fontWeight: "normal", textAlign: "right" }}>Level</th>}
                {narrow ? null : <th style={{ fontWeight: "normal", textAlign: "right" }}>Limit</th>}
                <th style={{ fontWeight: "normal", textAlign: "right" }}>State</th>
              </tr>
            </thead>
            <tbody>
              {group.verdicts.map((verdict) => (
                <MeasureLine key={verdict.measure} verdict={verdict} theme={theme} narrow={narrow} />
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {record.retired.length > 0 ? <RetiredList retired={record.retired} theme={theme} /> : null}
    </section>
  );
};

/** The retired services: the gate of the shape skips them, so the view names each one with its date and its reason. */
const RetiredList = ({ retired, theme }: { readonly retired: readonly ShapeRetired[]; readonly theme: GrafanaTheme2 }): ReactNode => {
  const c = colorsOf(theme);
  return (
    <div data-testid="shape-retired" style={{ margin: "16px 0 12px" }}>
      <h4 style={{ margin: "0 0 4px" }}>Retired services</h4>
      <ul style={{ listStyle: "none", margin: 0, padding: 0, fontSize: theme.typography.bodySmall.fontSize }}>
        {retired.map((one) => (
          <li key={one.service} data-retired={one.service} style={{ borderTop: `1px solid ${c.border}`, padding: "4px 0", overflowWrap: "anywhere" }}>
            <span style={{ fontFamily: theme.typography.fontFamilyMonospace }}>{one.service}</span>
            <span style={{ color: c.muted }}> · retired {new Date(one.atMs).toISOString().slice(0, 10)} · </span>
            {one.reason}
          </li>
        ))}
      </ul>
    </div>
  );
};

const MeasureLine = ({ verdict, theme, narrow }: { readonly verdict: ShapeVerdict; readonly theme: GrafanaTheme2; readonly narrow: boolean }): ReactNode => {
  const c = colorsOf(theme);
  const badge = verdict.quiet ? quietBadge(verdict.silentRuns) : STATE_BADGE[verdict.state];
  const mono: CSSProperties = { fontFamily: theme.typography.fontFamilyMonospace, textAlign: "right" };
  return (
    <tr style={{ borderTop: `1px solid ${c.border}` }} data-measure={verdict.measure} data-state={verdict.quiet ? "quiet" : verdict.state}>
      <td title={`${verdict.better} is better`} style={{ fontFamily: theme.typography.fontFamilyMonospace, padding: "4px 0" }}>
        {verdict.measure}
      </td>
      <td style={mono}>{shapeValueText(verdict.value, verdict.unit)}</td>
      {narrow ? null : <td style={mono}>{shapeValueText(verdict.level, verdict.unit)}</td>}
      {narrow ? null : <td style={mono}>{shapeValueText(verdict.limit, verdict.unit)}</td>}
      <td style={{ textAlign: "right" }}>
        <Badge color={badge.color} text={badge.text} style={BADGE} />
      </td>
    </tr>
  );
};
