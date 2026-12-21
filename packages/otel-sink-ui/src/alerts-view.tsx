/**
 * The alerts tab. It shows the alert rules of the sink, the firing rules first. Each rule has its query, its condition
 * and the state of each instance. The tab also shows the silences, the contact points and the state history of the
 * time range.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { Alert, Badge, type BadgeColor, EmptyState } from "@grafana/ui";
import { formatOnScale, quantity } from "@mark1russell7/quantity";
import { useContext, type CSSProperties, type ReactNode } from "react";
import { ALERT_TIME_SCALE, alertCounts, labelsText, readAlertChanges, readAlerts, type AlertChange, type AlertRuleRow, type AlertState } from "./alerts.ts";
import type { SinkQuery, TimeRange } from "./model.ts";
import { colorsOf, useLoad, useWidth, ZoneContext } from "./shared.ts";
import { zonedText } from "./time-zone.ts";

/** This function gives the text of a time in milliseconds on the scale of the tab, for example `1 h 30 min` */
const timeText = (ms: number): string => formatOnScale(quantity(ms, "ms"), ALERT_TIME_SCALE);

/** The color and the text of each state */
const STATE_BADGE: Readonly<Record<AlertState, { readonly color: BadgeColor; readonly text: string }>> = {
  error: { color: "red" as BadgeColor, text: "error" },
  alerting: { color: "red" as BadgeColor, text: "firing" },
  recovering: { color: "orange" as BadgeColor, text: "recovering" },
  pending: { color: "orange" as BadgeColor, text: "pending" },
  nodata: { color: "purple" as BadgeColor, text: "no data" },
  normal: { color: "green" as BadgeColor, text: "normal" },
};

const BADGE: CSSProperties = { lineHeight: "16px" };

interface AlertsViewProps {
  readonly query: SinkQuery;
  readonly range: TimeRange;
  readonly theme: GrafanaTheme2;
  readonly reload: number;
  readonly now: () => number;
}

/** The alerts tab: the rules with their instances, the silences, the contact points and the state history */
export const AlertsView = ({ query, range, theme, reload, now }: AlertsViewProps): ReactNode => {
  const [ref, width] = useWidth();
  const zone = useContext(ZoneContext);
  const narrow = width > 0 && width < 640;
  const load = useLoad(
    async () => {
      const [alerts, changes] = await Promise.all([
        query("alerts", {}),
        query("events", { name: "otel_sink.alert.state", since: range.fromMs, until: range.toMs, limit: 200 }),
      ]);
      return { record: readAlerts(alerts), changes: readAlertChanges(changes) };
    },
    [query, range.fromMs, range.toMs, reload],
    "alerts",
  );
  const c = colorsOf(theme);
  if (load.state === "loading") return <p style={{ color: c.muted }}>Loading…</p>;
  if (load.state === "failed") {
    return (
      <Alert severity="error" title="The alert rules failed to load">
        {load.problem}. A sink before the alert rules has no route for them.
      </Alert>
    );
  }
  // The width of the tab: below 640 px, the tables drop the column of the time in the state.
  const { record, changes } = load.data;
  const counts = alertCounts(record);
  const nowMs = now();
  return (
    <section ref={ref} data-view="alerts" aria-label="Alert rules">
      <p style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", margin: "12px 0" }} data-testid="alerts-summary">
        <Badge color={(counts.firing > 0 ? "red" : "green") as BadgeColor} text={`${counts.firing} firing`} style={BADGE} />
        {counts.pending > 0 ? <Badge color={"orange" as BadgeColor} text={`${counts.pending} pending`} style={BADGE} /> : null}
        {counts.silenced > 0 ? <Badge color={"blue" as BadgeColor} text={`${counts.silenced} silenced`} style={BADGE} /> : null}
        <span style={{ color: c.muted }}>{record.rules.length === 1 ? "1 rule" : `${record.rules.length} rules`}</span>
      </p>
      {record.rules.length === 0 ? (
        <EmptyState variant="not-found" message="No alert rules" hideImage={narrow}>
          Give the sink a file of alert rules in the variable SINK_ALERTS. Each rule is a PromQL or LogQL query with a threshold.
        </EmptyState>
      ) : null}
      {record.rules.map((rule) => (
        <RuleBlock key={rule.id} rule={rule} theme={theme} narrow={narrow} nowMs={nowMs} />
      ))}
      {record.silences.length > 0 ? (
        <div data-testid="alerts-silences" style={{ margin: "16px 0" }}>
          <h4 style={{ margin: "0 0 4px" }}>Silences</h4>
          {record.silences.map((s) => (
            <p key={s.id} data-silence={s.id} style={{ margin: "2px 0", display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <Badge color={(s.active ? "blue" : "darkgrey") as BadgeColor} text={s.active ? "active" : nowMs < s.startsMs ? "later" : "ended"} style={BADGE} />
              <code>{s.matchers}</code>
              <span style={{ color: c.muted }}>
                until {zonedText(s.endsMs, zone).slice(0, 16)}
                {s.comment === "" ? "" : `: ${s.comment}`}
              </span>
            </p>
          ))}
        </div>
      ) : null}
      {record.contactPoints.length > 0 ? (
        <p data-testid="alerts-contact-points" style={{ color: c.muted, margin: "8px 0" }}>
          Contact points: {record.contactPoints.map((p) => `${p.name} (${p.kind})`).join(", ")}
        </p>
      ) : null}
      <History changes={changes} theme={theme} nowMs={nowMs} />
    </section>
  );
};

const RuleBlock = ({ rule, theme, narrow, nowMs }: { readonly rule: AlertRuleRow; readonly theme: GrafanaTheme2; readonly narrow: boolean; readonly nowMs: number }): ReactNode => {
  const c = colorsOf(theme);
  const badge = STATE_BADGE[rule.state];
  const mono: CSSProperties = { fontFamily: theme.typography.fontFamilyMonospace };
  return (
    <div data-rule={rule.id} data-state={rule.state} style={{ margin: "12px 0", borderTop: `1px solid ${c.border}`, paddingTop: 8 }}>
      <h4 style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", margin: "0 0 4px" }}>
        <Badge color={badge.color} text={badge.text} style={BADGE} />
        {rule.title}
        <span style={{ color: c.muted, fontWeight: "normal" }}>{rule.severity}</span>
      </h4>
      <p style={{ ...mono, margin: "2px 0", fontSize: theme.typography.bodySmall.fontSize, overflowWrap: "anywhere" }}>
        <span style={{ color: c.muted }}>{rule.language}: </span>
        {rule.query}
      </p>
      <p style={{ margin: "2px 0", color: c.muted, fontSize: theme.typography.bodySmall.fontSize }}>
        When {rule.condition}
        {rule.evaluatedMs === null ? ", not evaluated yet" : `, evaluated ${timeText(Math.max(0, Math.round((nowMs - rule.evaluatedMs) / 1000) * 1000))} ago`}
      </p>
      {rule.instances.length > 0 ? (
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: theme.typography.bodySmall.fontSize }}>
          <thead>
            <tr style={{ color: c.muted, textAlign: "left" }}>
              <th style={{ fontWeight: "normal" }}>Labels</th>
              <th style={{ fontWeight: "normal", textAlign: "right" }}>Value</th>
              {narrow ? null : <th style={{ fontWeight: "normal", textAlign: "right" }}>For</th>}
              <th style={{ fontWeight: "normal", textAlign: "right" }}>State</th>
            </tr>
          </thead>
          <tbody>
            {rule.instances.map((one) => (
              <tr key={one.instance} data-instance={one.instance} data-state={one.state} style={{ borderTop: `1px solid ${c.border}` }}>
                <td style={{ ...mono, padding: "4px 0", overflowWrap: "anywhere" }} title={one.error ?? undefined}>
                  {labelsText(one.labels) || "(no labels)"}
                  {one.error === null ? null : <span style={{ color: c.muted }}> {one.error}</span>}
                </td>
                <td style={{ ...mono, textAlign: "right" }}>{one.value === null ? "" : String(one.value)}</td>
                {narrow ? null : <td style={{ ...mono, textAlign: "right" }}>{timeText(Math.max(0, Math.round((nowMs - one.sinceMs) / 1000) * 1000))}</td>}
                <td style={{ textAlign: "right" }}>
                  <Badge color={STATE_BADGE[one.state].color} text={STATE_BADGE[one.state].text} style={BADGE} />
                  {one.silencedBy.length > 0 ? <Badge color={"blue" as BadgeColor} text="silenced" style={{ ...BADGE, marginLeft: 4 }} /> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
};

const History = ({ changes, theme, nowMs }: { readonly changes: readonly AlertChange[]; readonly theme: GrafanaTheme2; readonly nowMs: number }): ReactNode => {
  const c = colorsOf(theme);
  return (
    <div data-testid="alerts-history" style={{ margin: "16px 0" }}>
      <h4 style={{ margin: "0 0 4px" }}>State history</h4>
      {changes.length === 0 ? <p style={{ color: c.muted, margin: 0 }}>No change of a state in the time range.</p> : null}
      {changes.map((change) => (
        <p key={`${change.timeMs} ${change.instance}`} data-change={change.to} style={{ margin: "2px 0", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ color: c.muted, fontFamily: theme.typography.fontFamilyMonospace }}>{timeText(Math.max(0, Math.round((nowMs - change.timeMs) / 60_000) * 60_000))} ago</span>
          <span>{change.rule}</span>
          <span style={{ color: c.muted }}>{change.from} to</span>
          {(STATE_BADGE as Record<string, { color: BadgeColor; text: string }>)[change.to] === undefined ? (
            <span>{change.to}</span>
          ) : (
            <Badge color={STATE_BADGE[change.to as AlertState].color} text={STATE_BADGE[change.to as AlertState].text} style={BADGE} />
          )}
        </p>
      ))}
    </div>
  );
};
