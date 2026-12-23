/**
 * The state of a tab when the sink is older than the route that the tab reads. It gives the name of the tab, the
 * version that it needs and the steps of the upgrade. Each other problem of a load shows as an alert.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { Alert } from "@grafana/ui";
import type { ReactNode } from "react";
import type { FailedLoad } from "./shared.ts";
import { colorsOf } from "./shared.ts";
import { UPGRADE_STEPS, type TooOld } from "./too-old.ts";

interface TooOldStateProps {
  /** The name of the tab or of the part of it, for example `Profiles` */
  readonly tab: string;
  readonly tooOld: TooOld;
  readonly theme: GrafanaTheme2;
}

/** The plain state of a tab that needs a newer sink: the version, then the steps of the upgrade as a list */
export const TooOldState = ({ tab, tooOld, theme }: TooOldStateProps): ReactNode => {
  const c = colorsOf(theme);
  return (
    <section
      role="status"
      aria-label={`${tab} needs a newer sink`}
      data-testid="too-old"
      data-needs={tooOld.needs ?? ""}
      style={{ margin: "12px 0", padding: "12px 16px", border: `1px solid ${c.border}`, borderRadius: 2, display: "grid", gap: 8 }}
    >
      <strong>{tooOld.needs === undefined ? `${tab} needs a newer sink` : `${tab} needs otel-sink ${tooOld.needs} or newer`}</strong>
      <span style={{ color: c.muted }}>The sink of this page is older and does not have this data. To upgrade it, run these commands on its computer:</span>
      <ol style={{ margin: 0, paddingLeft: 24, display: "grid", gap: 4 }}>
        {UPGRADE_STEPS.map((step) => (
          <li key={step}>
            <code style={{ fontFamily: theme.typography.fontFamilyMonospace, overflowWrap: "anywhere", userSelect: "all" }}>{step}</code>
          </li>
        ))}
      </ol>
    </section>
  );
};

interface LoadProblemProps {
  readonly tab: string;
  /** The title of the alert of each other problem */
  readonly title: string;
  readonly load: FailedLoad;
  readonly theme: GrafanaTheme2;
  /** The severity of the alert. The default is `error`. */
  readonly severity?: "error" | "warning" | undefined;
}

/** The problem of a load that failed: the plain state for a sink that is too old, and an alert for each other problem */
export const LoadProblem = ({ tab, title, load, theme, severity = "error" }: LoadProblemProps): ReactNode =>
  load.tooOld === undefined ? (
    <Alert severity={severity} title={title}>
      {load.problem}
    </Alert>
  ) : (
    <TooOldState tab={tab} tooOld={load.tooOld} theme={theme} />
  );
