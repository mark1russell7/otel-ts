/**
 * The query inspector: a panel with the last queries of the views. For one query it shows the route and the params,
 * the time of the answer, the count of rows and the raw JSON.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { Button, ClipboardButton } from "@grafana/ui";
import { useMemo, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { DetailHeading, Pairs, type Pair } from "./details.tsx";
import { answerJson, answerRows, INSPECTOR_JSON_SHOWN, type QueryLog, type QueryRecord } from "./inspector.ts";
import { colorsOf, useTimeText, useWidth } from "./shared.ts";
import { durationText } from "./traces.ts";

/** The text of the count of rows of a record. A failed query has no rows. */
const rowsText = (record: QueryRecord): string => {
  if (record.problem !== undefined) return "none";
  const rows = answerRows(record.answer);
  return rows === undefined ? "no list in the answer" : String(rows);
};

interface InspectorProps {
  readonly log: QueryLog;
  readonly theme: GrafanaTheme2;
}

/**
 * The panel of the inspector. It follows the newest query of a view until the reader picks a query. The services query
 * of the frame is the default only when it is the one query.
 */
export const Inspector = ({ log, theme }: InspectorProps): ReactNode => {
  const at = useTimeText();
  const records = useSyncExternalStore(log.subscribe, log.records);
  // The picked record stays on the panel, also when newer queries drop it from the list.
  const [picked, setPicked] = useState<QueryRecord | undefined>(undefined);
  const record = picked ?? records.find((r) => r.route !== "services") ?? records[0];
  const [ref, width] = useWidth();
  const narrow = width > 0 && width < 640;
  const c = colorsOf(theme);
  const list: CSSProperties = { listStyle: "none", margin: 0, padding: 0, maxHeight: 120, overflow: "auto", display: "grid", gap: 2 };
  return (
    <div ref={ref}>
      <section
        data-testid="inspector"
        aria-label="Query inspector"
        style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 8, margin: "12px 0", padding: 12, border: `1px solid ${c.border}`, fontSize: theme.typography.bodySmall.fontSize }}
      >
        {record === undefined ? (
          <span style={{ color: c.muted }}>No query has an answer yet.</span>
        ) : (
          <>
            <ol style={list} aria-label="Last queries">
              {records.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    data-route={r.route}
                    aria-pressed={r.id === record.id}
                    onClick={() => setPicked(r)}
                    style={{
                      width: "100%",
                      padding: "2px 6px",
                      border: 0,
                      cursor: "pointer",
                      textAlign: "left",
                      fontFamily: theme.typography.fontFamilyMonospace,
                      overflowWrap: "anywhere",
                      background: r.id === record.id ? c.border : "none",
                    }}
                  >
                    {at(r.answeredMs)} · {r.route} · {durationText(r.tookMs)}
                    {r.problem === undefined ? "" : " · failed"}
                  </button>
                </li>
              ))}
            </ol>
            {picked === undefined ? null : (
              <span>
                <Button size="sm" variant="secondary" onClick={() => setPicked(undefined)}>
                  Follow the newest
                </Button>
              </span>
            )}
            <RecordDetails record={record} theme={theme} narrow={narrow} />
          </>
        )}
      </section>
    </div>
  );
};

interface DetailsProps {
  readonly record: QueryRecord;
  readonly theme: GrafanaTheme2;
  readonly narrow: boolean;
}

/** The details of one record: the query, its params and the raw JSON of its answer */
const RecordDetails = ({ record, theme, narrow }: DetailsProps): ReactNode => {
  const at = useTimeText();
  const json = useMemo(() => answerJson(record.answer), [record]);
  const cut = json.length > INSPECTOR_JSON_SHOWN;
  const pairs: Pair[] = [
    ["Route", record.route],
    ["Answered at", at(record.answeredMs)],
    ["Took", durationText(record.tookMs)],
    ["Rows", rowsText(record)],
    ...(record.problem === undefined ? [] : [["Problem", record.problem] as const]),
  ];
  const params = Object.entries(record.params).map(([key, value]) => [key, String(value)] as const);
  const c = colorsOf(theme);
  return (
    <>
      <Pairs pairs={pairs} theme={theme} narrow={narrow} label="Query" />
      <DetailHeading theme={theme}>Params</DetailHeading>
      {params.length === 0 ? <span style={{ color: c.muted }}>none</span> : <Pairs pairs={params} theme={theme} narrow={narrow} label="Params" />}
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <DetailHeading theme={theme}>Raw JSON</DetailHeading>
        <ClipboardButton size="sm" variant="secondary" icon="copy" getText={() => json}>
          Copy JSON
        </ClipboardButton>
        {cut ? (
          <span style={{ color: c.muted }}>
            The first {INSPECTOR_JSON_SHOWN.toLocaleString("en-US")} of {json.length.toLocaleString("en-US")} characters. The copy has all of them.
          </span>
        ) : null}
      </div>
      <pre data-testid="inspector-json" tabIndex={0} style={{ margin: 0, maxHeight: 320, overflow: "auto", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        {cut ? json.slice(0, INSPECTOR_JSON_SHOWN) : json}
      </pre>
    </>
  );
};
