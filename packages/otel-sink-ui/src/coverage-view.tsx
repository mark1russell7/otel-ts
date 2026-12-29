/**
 * The saved view "Coverage" of the traces tab. It shows the newest check of the context of the telemetry: the share of
 * the records of each service that carry a key, against its floor, and each metric with more series than its budget. It
 * also shows the traces, the lost records and the lags of the exports against their limits.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { Badge, type BadgeColor, EmptyState } from "@grafana/ui";
import type { CSSProperties, ReactNode } from "react";
import { brokenFirst, type BudgetOverrun, COVERAGE_STALE_MS, coverageProblems, type FloorReading, type LimitReading, readCoverageRecord } from "./coverage.ts";
import { DownloadButtons } from "./download-buttons.tsx";
import { coverageTable } from "./download.ts";
import type { SinkQuery } from "./model.ts";
import { checkAge, shapeValueText } from "./shape.ts";
import { colorsOf, useLoad } from "./shared.ts";
import { LoadProblem } from "./too-old-view.tsx";

const BADGE: CSSProperties = { lineHeight: "16px" };
const HEAD: CSSProperties = { fontWeight: "normal" };
const HEAD_NUMBER: CSSProperties = { fontWeight: "normal", textAlign: "right" };

interface CoverageViewProps {
  readonly query: SinkQuery;
  readonly theme: GrafanaTheme2;
  readonly reload: number;
  readonly now: () => number;
  readonly narrow: boolean;
}

/** The saved view of the coverage: the newest check of the floors and the budgets, the problems first */
export const CoverageView = ({ query, theme, reload, now, narrow }: CoverageViewProps): ReactNode => {
  const load = useLoad(
    async () => {
      const record = readCoverageRecord(await query("coverage/floors", {}));
      if (record === undefined) throw new Error("The answer of the sink has no list of floors.");
      return record;
    },
    [query, reload],
    "coverage",
  );
  const c = colorsOf(theme);
  if (load.state === "loading") return <p style={{ color: c.muted }}>Loading…</p>;
  if (load.state === "failed") return <LoadProblem tab="Coverage" title="The check of the coverage failed" load={load} theme={theme} />;
  const record = load.data;
  if (record.floors + record.budgets + record.limits === 0) {
    return (
      <section data-view="coverage" aria-label="Coverage of the context">
        <EmptyState variant="not-found" message="This sink has no coverage gate" hideImage={narrow}>
          The variable SINK_COVERAGE of the sink names a file with the floors of the context keys, the budgets of the series and the limits of the telemetry.
        </EmptyState>
      </section>
    );
  }
  const age = checkAge(record.lastMs, now(), COVERAGE_STALE_MS);
  const problems = coverageProblems(record);
  return (
    <section data-view="coverage" aria-label="Coverage of the context">
      <p style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", margin: "12px 0" }} data-testid="coverage-summary">
        {record.lastMs === null ? null : (
          <Badge color={(problems > 0 ? "red" : "green") as BadgeColor} text={problems === 1 ? "1 problem" : `${problems} problems`} style={BADGE} />
        )}
        {record.unread > 0 ? <Badge color={"purple" as BadgeColor} text={`${record.unread} not readable`} style={BADGE} /> : null}
        <span data-age={age.ms ?? ""}>{record.lastMs === null ? "No check yet" : `Checked ${age.text}`}</span>
        {age.stale && record.lastMs !== null ? <Badge color={"orange" as BadgeColor} text="stale" style={BADGE} /> : null}
        <span style={{ color: c.muted }}>
          {record.floors === 1 ? "1 floor" : `${record.floors} floors`}, {record.budgets === 1 ? "1 budget" : `${record.budgets} budgets`}, {record.limits === 1 ? "1 limit" : `${record.limits} limits`}
          {record.windowMs === null ? "" : `, a window of ${Math.round(record.windowMs / 60_000)} min`}
        </span>
      </p>
      {record.readings.length + record.overruns.length + record.limitReadings.length > 0 ? <DownloadButtons name="coverage" table={() => coverageTable(record)} json={() => record} /> : null}
      {record.overruns.length > 0 ? <Overruns overruns={record.overruns} theme={theme} /> : null}
      {record.limitReadings.length > 0 ? <Limits readings={brokenFirst(record.limitReadings)} theme={theme} /> : null}
      {record.readings.length > 0 ? <Floors readings={brokenFirst(record.readings)} theme={theme} narrow={narrow} /> : null}
    </section>
  );
};

/** The metrics with more series than their budget */
const Overruns = ({ overruns, theme }: { readonly overruns: readonly BudgetOverrun[]; readonly theme: GrafanaTheme2 }): ReactNode => {
  const c = colorsOf(theme);
  const mono: CSSProperties = { fontFamily: theme.typography.fontFamilyMonospace, padding: "4px 0", overflowWrap: "anywhere" };
  return (
    <div data-testid="coverage-overruns" style={{ margin: "12px 0" }}>
      <h4 style={{ margin: "0 0 4px" }}>Metrics with too many series</h4>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: theme.typography.bodySmall.fontSize }}>
        <thead>
          <tr style={{ color: c.muted, textAlign: "left" }}>
            <th style={HEAD}>Metric</th>
            <th style={HEAD_NUMBER}>Series</th>
            <th style={HEAD_NUMBER}>Budget</th>
          </tr>
        </thead>
        <tbody>
          {overruns.map((one) => (
            <tr key={`${one.service} ${one.metric}`} data-metric={one.metric} style={{ borderTop: `1px solid ${c.border}` }}>
              <td style={mono}>
                {one.metric}
                <span style={{ color: c.muted }}> · {one.service}</span>
              </td>
              <td style={{ ...mono, textAlign: "right" }}>{one.series}</td>
              <td style={{ ...mono, textAlign: "right" }}>{one.budget}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

/** This function gives the text of a value of a limit. A time has its unit, and the name of a measure tells the unit of a count. */
const limitText = (value: number | null, unit: string): string => `${shapeValueText(value, unit)}${unit === "s" && value !== null ? " s" : ""}`;

/** The limits of the traces, of the lost records and of the lags of the exports, with their readings */
const Limits = ({ readings, theme }: { readonly readings: readonly LimitReading[]; readonly theme: GrafanaTheme2 }): ReactNode => {
  const c = colorsOf(theme);
  const mono: CSSProperties = { fontFamily: theme.typography.fontFamilyMonospace, padding: "4px 0", overflowWrap: "anywhere" };
  return (
    <div data-testid="coverage-limits" style={{ margin: "12px 0" }}>
      <h4 style={{ margin: "0 0 4px" }}>Traces, lost records and export lag</h4>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: theme.typography.bodySmall.fontSize }}>
        <thead>
          <tr style={{ color: c.muted, textAlign: "left" }}>
            <th style={HEAD}>Measure</th>
            <th style={HEAD_NUMBER}>Value</th>
            <th style={HEAD_NUMBER}>Limit</th>
            <th style={HEAD_NUMBER}>State</th>
          </tr>
        </thead>
        <tbody>
          {readings.map((one) => (
            <tr key={`${one.service ?? ""} ${one.measure}`} data-limit={one.measure} data-holds={one.holds} style={{ borderTop: `1px solid ${c.border}` }}>
              <td style={mono}>
                {one.measure}
                <span style={{ color: c.muted }}> · {one.service ?? "all services"}</span>
              </td>
              <td style={{ ...mono, textAlign: "right" }}>{limitText(one.value, one.unit)}</td>
              <td style={{ ...mono, textAlign: "right" }} title={`${one.better} is better`}>
                {one.better === "lower" ? "≤" : "≥"} {limitText(one.limit, one.unit)}
              </td>
              <td style={{ textAlign: "right" }}>
                <Badge
                  color={(one.value === null && one.holds ? "blue" : one.holds ? "green" : "red") as BadgeColor}
                  text={one.value === null ? (one.holds ? "no export" : "no spans") : one.holds ? "holds" : "broken"}
                  style={BADGE}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

/** The floors with their readings. A narrow view leaves out the count of the records. */
const Floors = ({ readings, theme, narrow }: { readonly readings: readonly FloorReading[]; readonly theme: GrafanaTheme2; readonly narrow: boolean }): ReactNode => {
  const c = colorsOf(theme);
  const mono: CSSProperties = { fontFamily: theme.typography.fontFamilyMonospace, padding: "4px 0", overflowWrap: "anywhere" };
  return (
    <div data-testid="coverage-floors" style={{ margin: "12px 0" }}>
      <h4 style={{ margin: "0 0 4px" }}>Records with their context keys</h4>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: theme.typography.bodySmall.fontSize }}>
        <thead>
          <tr style={{ color: c.muted, textAlign: "left" }}>
            <th style={HEAD}>Key</th>
            {narrow ? null : <th style={HEAD_NUMBER}>Records</th>}
            <th style={HEAD_NUMBER}>Share</th>
            <th style={HEAD_NUMBER}>Limit</th>
            <th style={HEAD_NUMBER}>State</th>
          </tr>
        </thead>
        <tbody>
          {readings.map((one) => (
            <tr key={`${one.service} ${one.signal} ${one.key} ${one.better}`} data-floor={one.key} data-holds={one.holds} style={{ borderTop: `1px solid ${c.border}` }}>
              <td style={mono}>
                {one.key}
                <span style={{ color: c.muted }}>
                  {" "}
                  · {one.signal} of {one.service}
                </span>
              </td>
              {narrow ? null : <td style={{ ...mono, textAlign: "right" }}>{one.records}</td>}
              <td style={{ ...mono, textAlign: "right" }}>{shapeValueText(one.share, "1")}</td>
              <td style={{ ...mono, textAlign: "right" }} title={`${one.better} is better`}>
                {one.better === "lower" ? "≤" : "≥"} {shapeValueText(one.floor, "1")}
              </td>
              <td style={{ textAlign: "right" }}>
                <Badge color={(one.holds ? "green" : "red") as BadgeColor} text={one.holds ? "holds" : one.records === 0 ? "no records" : "broken"} style={BADGE} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
