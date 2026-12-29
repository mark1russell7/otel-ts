/** The badge of the state of an alert, for the alerts tab and for the alert list panel of a dashboard */
import type { BadgeColor } from "@grafana/ui";
import type { CSSProperties } from "react";
import type { AlertRuleState } from "./alerts.ts";

/** The color and the text of each state */
export const STATE_BADGE: Readonly<Record<AlertRuleState, { readonly color: BadgeColor; readonly text: string }>> = {
  error: { color: "red" as BadgeColor, text: "error" },
  alerting: { color: "red" as BadgeColor, text: "firing" },
  recovering: { color: "orange" as BadgeColor, text: "recovering" },
  unknown: { color: "purple" as BadgeColor, text: "unknown" },
  pending: { color: "orange" as BadgeColor, text: "pending" },
  nodata: { color: "purple" as BadgeColor, text: "no data" },
  normal: { color: "green" as BadgeColor, text: "normal" },
};

/** The style of a badge in a line of text */
export const BADGE: CSSProperties = { lineHeight: "16px" };
