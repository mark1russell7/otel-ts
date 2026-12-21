/**
 * The label browser of the LogQL mode. It shows the label `service` and the attribute keys of the log records, each
 * with the count of its records. A press on a key shows its values with their counts. A press on a value picks it or
 * drops it. The browser writes the stream selector of the picked values, and "Use the selector" puts it into the query.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { useState, type CSSProperties, type ReactNode } from "react";
import { labelNameOf, labelParams, labelSelector, readLabelRows, SERVICE_LABEL, type LabelPick, type LabelRow } from "./labels.ts";
import type { SinkQuery, TimeRange } from "./model.ts";
import { colorsOf, useLoad, type Colors } from "./shared.ts";

interface LabelBrowserProps {
  readonly query: SinkQuery;
  readonly range: TimeRange;
  readonly service: string;
  readonly theme: GrafanaTheme2;
  readonly reload: number;
  /** This function gets the selector when the reader presses "Use the selector" */
  readonly onUse: (selector: string) => void;
}

/** The style of a button of a key or a value. A picked button has a border in the color of a link, and bold text. */
const chipStyle = (c: Colors, theme: GrafanaTheme2, picked: boolean): CSSProperties => ({
  maxWidth: "100%",
  padding: "2px 8px",
  border: `1px solid ${picked ? c.link : c.border}`,
  borderRadius: 2,
  background: "none",
  fontWeight: picked ? 600 : 400,
  color: c.text,
  cursor: "pointer",
  textAlign: "left",
  fontFamily: theme.typography.fontFamilyMonospace,
  overflowWrap: "anywhere",
});

/** A list of buttons that wraps and scrolls after about six rows */
const listStyle: CSSProperties = { display: "flex", flexWrap: "wrap", gap: 6, maxHeight: 180, overflowY: "auto", padding: "2px 0" };

/** The label browser: the keys, the values of the open key, and the selector of the picked values */
export const LabelBrowser = ({ query, range, service, theme, reload, onUse }: LabelBrowserProps): ReactNode => {
  const [open, setOpen] = useState<string>(SERVICE_LABEL);
  const [picks, setPicks] = useState<readonly LabelPick[]>([]);
  const keys = useLoad(async () => readLabelRows(await query("names", labelParams(range, undefined, service))), [query, range.fromMs, range.toMs, service, reload], "label keys");
  const values = useLoad(async () => readLabelRows(await query("names", labelParams(range, open, service))), [query, range.fromMs, range.toMs, service, reload, open], "label values");
  const c = colorsOf(theme);
  const allKeys = keys.state === "done" ? keys.data : [];
  // A key with a character that a LogQL label cannot have is not in the list.
  const named = allKeys.filter((key) => labelNameOf(key.name) !== undefined);
  const openLabel = open === SERVICE_LABEL ? SERVICE_LABEL : (labelNameOf(open) ?? open);
  const pickedOf = (label: string): readonly string[] => picks.find((pick) => pick.label === label)?.values ?? [];
  const toggle = (value: string): void => {
    const now = pickedOf(openLabel);
    const next = now.includes(value) ? now.filter((v) => v !== value) : [...now, value];
    setPicks([...picks.filter((pick) => pick.label !== openLabel), ...(next.length === 0 ? [] : [{ label: openLabel, values: next }])]);
  };
  const selector = labelSelector(picks);
  const small = { fontSize: theme.typography.bodySmall.fontSize };
  const heading = { margin: "8px 0 4px", color: c.muted, ...small };
  const keyButton = (name: string, count: number | undefined): ReactNode => (
    <button key={name} type="button" aria-pressed={open === name} data-label-key={name} onClick={() => setOpen(name)} style={chipStyle(c, theme, open === name)}>
      {name}
      {count === undefined ? null : <span style={{ color: c.muted }}> {count}</span>}
    </button>
  );
  return (
    <section aria-label="Label browser" data-testid="label-browser" style={{ border: `1px solid ${c.border}`, borderRadius: 2, padding: "4px 8px 8px", margin: "8px 0" }}>
      <p style={heading}>1. Pick a label</p>
      <div style={listStyle} data-testid="label-keys">
        {keyButton(SERVICE_LABEL, undefined)}
        {named.map((key) => keyButton(key.name, key.count))}
      </div>
      {keys.state === "failed" ? <p style={{ color: c.muted, ...small }}>The sink gave no labels: {keys.problem}</p> : null}
      {allKeys.length > named.length ? (
        <p style={{ color: c.muted, margin: "4px 0", ...small }}>{allKeys.length - named.length} keys have characters that a LogQL label cannot have.</p>
      ) : null}
      <p style={heading}>
        2. Pick values of <code>{openLabel}</code>
      </p>
      <div style={listStyle} data-testid="label-values">
        {values.state === "loading" ? <span style={{ color: c.muted, ...small }}>Loading…</span> : null}
        {values.state === "failed" ? <span style={{ color: c.muted, ...small }}>The sink gave no values: {values.problem}</span> : null}
        {values.state === "done" && values.data.length === 0 ? <span style={{ color: c.muted, ...small }}>No value in this range</span> : null}
        {(values.state === "done" ? values.data : []).map((row: LabelRow) => {
          const picked = pickedOf(openLabel).includes(row.name);
          return (
            <button key={row.name} type="button" aria-pressed={picked} data-label-value={row.name} onClick={() => toggle(row.name)} style={chipStyle(c, theme, picked)}>
              {row.name}
              <span style={{ color: c.muted }}> {row.count}</span>
            </button>
          );
        })}
      </div>
      <p style={heading}>3. The selector</p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <code data-testid="label-selector" style={{ overflowWrap: "anywhere", minWidth: 0, color: selector === "" ? c.muted : c.text }}>
          {selector === "" ? "Pick one or more values" : selector}
        </code>
        <button type="button" disabled={selector === ""} onClick={() => onUse(selector)} style={chipStyle(c, theme, false)}>
          Use the selector
        </button>
        <button type="button" disabled={picks.length === 0} onClick={() => setPicks([])} style={chipStyle(c, theme, false)}>
          Clear
        </button>
      </div>
    </section>
  );
};
