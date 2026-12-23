/**
 * The panel editor of a dashboard. It changes a draft of one panel with no code: the query and its checks, the
 * transformations, the options of the panel type, the field options (unit, decimals, min and max, display name, color),
 * the thresholds, the value mappings, the overrides, the legend and the tooltip, and the JSON of the panel. A live
 * preview draws the draft with the data of the query function. "Apply" gives the draft to the dashboard, and
 * "Discard" closes the editor with no change.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { Alert, Button, Checkbox, Field, IconButton, Input, RadioButtonGroup, Switch, Tab, TabsBar, TextArea } from "@grafana/ui";
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import type { DashboardPanel, DashboardQuery, PanelFailure, PanelQuery } from "./dashboard.ts";
import { changeType } from "./dashboard.ts";
import { PanelBox, panelHeightPx } from "./dashboard-view.tsx";
import {
  COLOR_MODES,
  EMPTY_FIELD_CONFIG,
  legendOf,
  NEW_THRESHOLDS,
  PANEL_UNITS,
  SPECIAL_MATCHES,
  tooltipOf,
  type ColorMode,
  type FieldOptions,
  type LegendOptions,
  type MappingResult,
  type SpecialMatch,
  type ThresholdStep,
  type Thresholds,
  type TooltipOptions,
  type ValueMapping,
} from "./field-options.ts";
import type { DashboardSource } from "./list-panels.ts";
import type { TimeRange } from "./model.ts";
import { changeStep, editablePanel, formInputs, formText, formValue, moveItem, optionInputs, readOverridesJson, readPanelJson, setDefaults, setOption, setOverrides, setTransformations } from "./panel-edit.ts";
import { checkQuery, LANG_TITLES, QUERY_SNIPPETS, type QueryLang } from "./panel-query.ts";
import { PANEL_TYPES, panelType, type PanelTypeId } from "./panel-types.ts";
import { colorsOf, useWidth } from "./shared.ts";
import { CALC_TITLES, FIELD_CALCS, NEW_TRANSFORM, TRANSFORM_IDS, TRANSFORM_TITLES, type FieldCalc, type Transformation } from "./transformations.ts";
import { fillTitle, type AdhocFilter, type FillValues } from "./variables.ts";

/** The ad hoc filters of a preview with none */
const NO_FILTERS: readonly AdhocFilter[] = [];

/** The parts of the editor */
export const EDITOR_TABS = [
  { id: "query", label: "Query" },
  { id: "transform", label: "Transformations" },
  { id: "panel", label: "Panel" },
  { id: "field", label: "Field" },
  { id: "thresholds", label: "Thresholds" },
  { id: "mappings", label: "Value mappings" },
  { id: "overrides", label: "Overrides" },
  { id: "legend", label: "Legend and tooltip" },
  { id: "json", label: "Panel JSON" },
] as const;

/** One part of the editor */
export type EditorTab = (typeof EDITOR_TABS)[number]["id"];

/** The colors of the color pickers: colors of Grafana that read in the light and the dark theme */
export const PICK_COLORS: readonly string[] = ["green", "yellow", "orange", "red", "blue", "purple", "text"];

/** The props of the panel editor */
export interface PanelEditorProps {
  readonly panel: DashboardPanel;
  readonly query: DashboardQuery;
  readonly range: TimeRange;
  /** The values of the variables of the dashboard */
  readonly variables: FillValues;
  /** The ad hoc filters of the dashboard. The default is none. */
  readonly filters?: readonly AdhocFilter[] | undefined;
  readonly theme: GrafanaTheme2;
  readonly traceparent: (() => string) | undefined;
  readonly now: () => number;
  readonly onFailure?: ((failure: PanelFailure) => void) | undefined;
  /** The dashboards of the page, for a dashboard list panel */
  readonly dashboards?: DashboardSource | undefined;
  /** This function gets the draft when the person applies it. */
  readonly onApply: (panel: DashboardPanel) => void;
  /** This function closes the editor with no change. */
  readonly onDiscard: () => void;
  /** The first part that the editor shows. The default is the query. */
  readonly tab?: EditorTab | undefined;
}

/** The height of the preview, in units of the grid */
const PREVIEW_UNITS = 9;

const ignore = (): void => undefined;

/** This function gives the draft with the query text that the person typed. A blank text does not replace the query of the draft. */
const withTypedQuery = (draft: DashboardPanel, typed: PanelQuery | undefined): DashboardPanel =>
  typed === undefined || typed.text.trim() === "" || (typed.lang === draft.query?.lang && typed.text === draft.query.text) ? draft : { ...draft, query: typed };

/** The panel editor */
export const PanelEditor = (props: PanelEditorProps): ReactNode => {
  const { theme } = props;
  const [draft, setDraft] = useState(() => editablePanel(props.panel));
  // The query text that the person typed and did not run yet. The preview draws the draft, and "Apply" also keeps this text.
  const [typed, setTyped] = useState<PanelQuery | undefined>(undefined);
  const [tab, setTab] = useState<EditorTab>(props.tab ?? "query");
  const [reload, setReload] = useState(0);
  const [ref, width] = useWidth();
  const c = colorsOf(theme);
  const narrow = width > 0 && width < 769;
  const applied = withTypedQuery(draft, typed);
  const changed = JSON.stringify(applied) !== JSON.stringify(editablePanel(props.panel));
  /** This function puts a new draft that has its own query, so the typed text goes. */
  const replace = (panel: DashboardPanel): void => {
    setTyped(undefined);
    setDraft(panel);
  };
  return (
    <div ref={ref} data-view="panel-editor" role="region" aria-label={`Edit panel ${props.panel.title || props.panel.id}`} style={{ display: "grid", gap: 8 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <h2 style={{ margin: 0, fontSize: theme.typography.h4.fontSize, flex: "1 1 auto" }}>{`Edit panel: ${draft.title || draft.id}`}</h2>
        <Button size="sm" variant="secondary" icon="sync" onClick={() => setReload((n) => n + 1)}>
          Run
        </Button>
        <Button size="sm" variant="secondary" fill="outline" onClick={props.onDiscard}>
          Discard
        </Button>
        <Button size="sm" variant="primary" icon="check" disabled={!changed} onClick={() => props.onApply(applied)}>
          Apply
        </Button>
      </div>
      {width <= 0 ? null : (
        <div data-testid="panel-preview">
          <PanelBox
            panel={draft}
            query={props.query}
            range={props.range}
            variables={props.variables}
            filters={props.filters ?? NO_FILTERS}
            title={fillTitle(draft.title, props.variables)}
            theme={theme}
            width={width}
            height={panelHeightPx(narrow ? 7 : PREVIEW_UNITS)}
            reload={reload}
            editing={false}
            traceparent={props.traceparent}
            now={props.now}
            onLoading={ignore}
            onFailure={props.onFailure}
            dashboards={props.dashboards}
            onType={ignore}
          />
        </div>
      )}
      <TabsBar>
        {EDITOR_TABS.map((one) => (
          <Tab key={one.id} label={one.label} active={tab === one.id} onChangeTab={() => setTab(one.id)} data-tab={one.id} />
        ))}
      </TabsBar>
      <div data-part={tab} style={{ display: "grid", gap: 8, padding: "4px 0", borderTop: `1px solid ${c.border}` }}>
        {tab === "query" ? <QueryPart panel={draft} typed={typed} theme={theme} onType={setTyped} onChange={replace} /> : null}
        {tab === "transform" ? <TransformPart panel={draft} theme={theme} onChange={setDraft} /> : null}
        {tab === "panel" ? <PanelPart panel={draft} onChange={setDraft} /> : null}
        {tab === "field" ? <FieldPart panel={draft} onChange={setDraft} /> : null}
        {tab === "thresholds" ? <ThresholdsPart panel={draft} theme={theme} onChange={setDraft} /> : null}
        {tab === "mappings" ? <MappingsPart panel={draft} theme={theme} onChange={setDraft} /> : null}
        {tab === "overrides" ? <OverridesPart panel={draft} theme={theme} onChange={setDraft} /> : null}
        {tab === "legend" ? <LegendPart panel={draft} onChange={setDraft} /> : null}
        {tab === "json" ? <JsonPart panel={applied} theme={theme} onChange={replace} /> : null}
      </div>
    </div>
  );
};

interface PartProps {
  readonly panel: DashboardPanel;
  readonly onChange: (panel: DashboardPanel) => void;
}

interface ThemedPartProps extends PartProps {
  readonly theme: GrafanaTheme2;
}

/** The style of a native select, near to the inputs of Grafana */
const selectStyle = (theme: GrafanaTheme2): CSSProperties => {
  const c = colorsOf(theme);
  return { height: 32, minWidth: 120, padding: "0 8px", color: c.text, background: c.canvas, border: `1px solid ${c.border}`, borderRadius: 2 };
};

/** A native select of one value from a list */
const Choice = ({ label, value, values, names, theme, onPick, empty }: { readonly label: string; readonly value: string; readonly values: readonly string[]; readonly names?: (value: string) => string; readonly theme: GrafanaTheme2; readonly onPick: (value: string) => void; readonly empty?: string }): ReactNode => (
  <select aria-label={label} value={value} onChange={(event) => onPick(event.currentTarget.value)} style={selectStyle(theme)}>
    {empty === undefined ? null : <option value="">{empty}</option>}
    {values.map((one) => (
      <option key={one} value={one}>
        {names?.(one) ?? one}
      </option>
    ))}
  </select>
);

/** This function reads the text of a number input: a number, or undefined for an empty text or a text that is not a number. */
const numberOrUndefined = (text: string): number | undefined => (text.trim() === "" || !Number.isFinite(Number(text)) ? undefined : Number(text));

interface QueryPartProps extends ThemedPartProps {
  /** The query text that the person typed and did not run yet */
  readonly typed: PanelQuery | undefined;
  /** This function gets the query at each key, so "Apply" keeps a text that the person did not run. */
  readonly onType: (query: PanelQuery) => void;
}

/** The query part: the language, the text with its checks, and the example queries */
const QueryPart = ({ panel, typed, theme, onType, onChange }: QueryPartProps): ReactNode => {
  const data = panelType(panel.type).data;
  const langs: readonly QueryLang[] = data === "traces" ? ["traceql"] : data === "logs" ? ["logql"] : data === "series" ? ["promql", "logql"] : [];
  const [lang, setLang] = useState<QueryLang>(typed?.lang ?? panel.query?.lang ?? langs[0] ?? "promql");
  const [text, setText] = useState(typed?.text ?? panel.query?.text ?? "");
  const problems = useMemo(() => (text.trim() === "" ? [] : checkQuery(lang, text)), [lang, text]);
  if (langs.length === 0) return <p style={{ margin: 0 }}>{`A ${panelType(panel.type).name} panel has no query.`}</p>;
  const run = (nextLang: QueryLang, nextText: string): void => onChange({ ...panel, query: { lang: nextLang, text: nextText } });
  const c = colorsOf(theme);
  return (
    <>
      {langs.length > 1 ? (
        <RadioButtonGroup
          aria-label="Query language"
          value={lang}
          options={langs.map((one) => ({ value: one, label: LANG_TITLES[one] }))}
          onChange={(value) => {
            setLang(value);
            run(value, text);
          }}
        />
      ) : null}
      <Field label={LANG_TITLES[lang]} description="A query names a variable of the dashboard as $name. Press Ctrl+Enter or Run query to draw the preview. Apply also keeps a text that you did not run.">
        <TextArea
          aria-label="Query"
          rows={3}
          value={text}
          spellCheck={false}
          style={{ fontFamily: theme.typography.fontFamilyMonospace }}
          onChange={(event) => {
            const next = event.currentTarget.value;
            setText(next);
            onType({ lang, text: next });
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              run(lang, text);
            }
          }}
        />
      </Field>
      {problems.length === 0 ? null : (
        <Alert severity="warning" title="The check of the query found problems. The sink can still run it.">
          <ul data-testid="query-problems" style={{ margin: 0, paddingLeft: 16 }}>
            {problems.map((problem) => (
              <li key={`${problem.at}-${problem.message}`}>{problem.message}</li>
            ))}
          </ul>
        </Alert>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <Button size="sm" variant="primary" disabled={text.trim() === ""} onClick={() => run(lang, text)}>
          Run query
        </Button>
        <span style={{ color: c.muted, fontSize: theme.typography.bodySmall.fontSize }}>Examples:</span>
        {QUERY_SNIPPETS[lang].map((snippet) => (
          <Button
            key={snippet.label}
            size="sm"
            variant="secondary"
            fill="text"
            onClick={() => {
              setText(snippet.query);
              run(lang, snippet.query);
            }}
          >
            {snippet.label}
          </Button>
        ))}
      </div>
    </>
  );
};

/** The transformations part: the list in order, a form for each one, and the list to add a transformation */
const TransformPart = ({ panel, theme, onChange }: ThemedPartProps): ReactNode => {
  const steps = panel.transformations ?? [];
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [adding, setAdding] = useState(false);
  const c = colorsOf(theme);
  const put = (list: readonly Transformation[]): void => {
    setProblem(undefined);
    onChange(setTransformations(panel, list));
  };
  return (
    <>
      {panelType(panel.type).data !== "series" ? <Alert severity="info" title="This panel type draws its data with no transformation. A transformation changes the series of a panel of series." /> : null}
      {problem === undefined ? null : <Alert severity="error" title={problem} />}
      <ol aria-label="Transformations" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
        {steps.map((step, index) => (
          <li key={`${index}-${step.id}`} data-step={step.id} style={{ border: `1px solid ${c.border}`, borderRadius: 2, padding: 8, display: "grid", gap: 6, opacity: step.disabled === true ? 0.6 : 1 }}>
            <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
              <strong style={{ flex: "1 1 auto" }}>{`${index + 1}. ${TRANSFORM_TITLES[step.id].title}`}</strong>
              <Switch label="On" aria-label={`Turn ${TRANSFORM_TITLES[step.id].title} on`} value={step.disabled !== true} onChange={() => put(steps.map((one, i) => (i === index ? (one.disabled === true ? { ...one, disabled: false } : { ...one, disabled: true }) : one)))} />
              <IconButton name="arrow-up" tooltip="Move up" disabled={index === 0} onClick={() => put(moveItem(steps, index, index - 1))} />
              <IconButton name="arrow-down" tooltip="Move down" disabled={index === steps.length - 1} onClick={() => put(moveItem(steps, index, index + 1))} />
              <IconButton name="trash-alt" tooltip="Remove" onClick={() => put(steps.filter((_, i) => i !== index))} />
            </div>
            <span style={{ color: c.muted, fontSize: theme.typography.bodySmall.fontSize }}>{TRANSFORM_TITLES[step.id].hint}</span>
            <StepForm
              step={step}
              theme={theme}
              onStep={(key, value) => {
                const next = changeStep(step, key, value);
                if ("problem" in next) setProblem(next.problem);
                else put(steps.map((one, i) => (i === index ? next.step : one)));
              }}
            />
          </li>
        ))}
      </ol>
      <div>
        <Button size="sm" variant="secondary" icon="plus" aria-expanded={adding} onClick={() => setAdding((on) => !on)}>
          Add a transformation
        </Button>
        {adding ? (
          <div role="list" aria-label="Transformations to add" style={{ display: "grid", gap: 4, marginTop: 4 }}>
            {TRANSFORM_IDS.map((id) => (
              <button
                key={id}
                type="button"
                role="listitem"
                data-add={id}
                onClick={() => {
                  setAdding(false);
                  put([...steps, NEW_TRANSFORM[id]]);
                }}
                style={{ display: "grid", textAlign: "left", padding: "6px 8px", minHeight: 44, border: `1px solid ${c.border}`, borderRadius: 2, background: "none", color: c.text, cursor: "pointer" }}
              >
                <span style={{ fontWeight: 500 }}>{TRANSFORM_TITLES[id].title}</span>
                <span style={{ color: c.muted, fontSize: theme.typography.bodySmall.fontSize }}>{TRANSFORM_TITLES[id].hint}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </>
  );
};

/** The form of one transformation, from the data of `TRANSFORM_FORMS` */
const StepForm = ({ step, theme, onStep }: { readonly step: Transformation; readonly theme: GrafanaTheme2; readonly onStep: (key: string, value: unknown) => void }): ReactNode => {
  const options = step.options as Readonly<Record<string, unknown>>;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
      {formInputs(step).map((input) => {
        const value = options[input.key];
        if (input.kind === "boolean") return <Checkbox key={input.key} label={input.label} value={value === true} onChange={(event) => onStep(input.key, event.currentTarget.checked)} />;
        if (input.kind === "enum")
          return (
            <Field key={input.key} label={input.label}>
              <Choice label={input.label} value={String(value ?? "")} values={input.values ?? []} names={(one) => (CALC_TITLES as Readonly<Record<string, string>>)[one] ?? one} theme={theme} onPick={(one) => onStep(input.key, one)} />
            </Field>
          );
        if (input.kind === "calcs") {
          const chosen = new Set(Array.isArray(value) ? (value as FieldCalc[]) : []);
          return (
            <fieldset key={input.key} style={{ border: 0, padding: 0, margin: 0, display: "flex", flexWrap: "wrap", gap: 8 }}>
              <legend style={{ fontSize: theme.typography.bodySmall.fontSize }}>{input.label}</legend>
              {FIELD_CALCS.map((calc) => (
                <Checkbox key={calc} label={CALC_TITLES[calc]} value={chosen.has(calc)} onChange={(event) => onStep(input.key, FIELD_CALCS.filter((one) => (one === calc ? event.currentTarget.checked : chosen.has(one))))} />
              ))}
            </fieldset>
          );
        }
        return (
          <Field key={input.key} label={input.label}>
            <TextInput label={input.label} value={formText(input, value)} monospace={input.kind === "json"} onCommit={(text) => onStep(input.key, formValue(input, text))} />
          </Field>
        );
      })}
    </div>
  );
};

/** A text input that gives its text when the person leaves it or presses Enter, so each key does not change the draft */
const TextInput = ({ label, value, onCommit, monospace, width }: { readonly label: string; readonly value: string; readonly onCommit: (text: string) => void; readonly monospace?: boolean; readonly width?: number }): ReactNode => {
  const [text, setText] = useState(value);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setText(value);
  }
  const commit = (): void => {
    if (text !== value) onCommit(text);
  };
  return (
    <Input
      aria-label={label}
      value={text}
      {...(width === undefined ? {} : { width })}
      style={monospace === true ? { fontFamily: "monospace" } : undefined}
      onChange={(event) => setText(event.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
      }}
    />
  );
};

/** The panel part: the title, the description, the type and the options of the type from its JSON Schema */
const PanelPart = ({ panel, onChange }: PartProps): ReactNode => {
  const inputs = optionInputs(panel);
  return (
    <div style={{ display: "grid", gap: 4, maxWidth: 560 }}>
      <Field label="Title">
        <TextInput label="Title" value={panel.title} onCommit={(title) => onChange({ ...panel, title })} />
      </Field>
      <Field label="Description">
        <TextInput label="Description" value={panel.description ?? ""} onCommit={(text) => onChange(text === "" ? { ...panel, description: undefined } : { ...panel, description: text })} />
      </Field>
      <Field label="Panel type" description={panelType(panel.type).hint}>
        <TypeSelect panel={panel} onChange={onChange} />
      </Field>
      {inputs.map((input) => {
        const value = panel.options[input.key];
        if (input.kind === "boolean") return <Checkbox key={input.key} label={input.description} value={value === true} onChange={(event) => onChange(setOption(panel, input.key, event.currentTarget.checked))} />;
        if (input.kind === "enum")
          return (
            <Field key={input.key} label={input.key} description={input.description}>
              <RadioButtonGroup value={String(value ?? "")} options={input.values.map((one) => ({ value: one, label: one }))} onChange={(one) => onChange(setOption(panel, input.key, one))} />
            </Field>
          );
        return (
          <Field key={input.key} label={input.key} description={input.description}>
            <TextInput
              label={input.key}
              value={value === undefined ? "" : String(value)}
              onCommit={(text) => {
                if (input.kind === "text") onChange(setOption(panel, input.key, text === "" ? undefined : text));
                else {
                  const n = numberOrUndefined(text);
                  onChange(setOption(panel, input.key, n === undefined ? undefined : Math.min(input.max ?? Infinity, Math.max(input.min ?? -Infinity, n))));
                }
              }}
            />
          </Field>
        );
      })}
    </div>
  );
};

/** The picker of the panel type in the panel part */
const TypeSelect = ({ panel, onChange }: PartProps): ReactNode => (
  <select aria-label="Panel type" value={panel.type} onChange={(event) => onChange(changeType(panel, event.currentTarget.value as PanelTypeId))} style={{ height: 32, minWidth: 200 }}>
    {PANEL_TYPES.map((one) => (
      <option key={one.id} value={one.id}>
        {one.name}
      </option>
    ))}
  </select>
);

/** The field part: the unit, the decimals, the min and the max, the display name, the text of no value and the color mode */
const FieldPart = ({ panel, onChange }: PartProps): ReactNode => {
  const defaults: FieldOptions = (panel.fieldConfig ?? EMPTY_FIELD_CONFIG).defaults;
  const set = (patch: Partial<Record<keyof FieldOptions, unknown>>): void => onChange(setDefaults(panel, patch));
  const groups = [...new Set(PANEL_UNITS.map((unit) => unit.group))];
  const known = defaults.unit === undefined || PANEL_UNITS.some((unit) => unit.id === defaults.unit);
  return (
    <div style={{ display: "grid", gap: 4, maxWidth: 560 }}>
      <Field label="Unit" description="The text of each value, from @mark1russell7/quantity">
        <select aria-label="Unit" value={defaults.unit ?? ""} onChange={(event) => set({ unit: event.currentTarget.value === "" ? undefined : event.currentTarget.value })} style={{ height: 32, minWidth: 200 }}>
          <option value="">Default (short)</option>
          {known ? null : <option value={defaults.unit}>{`${defaults.unit} (Grafana)`}</option>}
          {groups.map((group) => (
            <optgroup key={group} label={group}>
              {PANEL_UNITS.filter((unit) => unit.group === group).map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.title}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </Field>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <Field label="Decimals">
          <TextInput label="Decimals" width={12} value={defaults.decimals === undefined ? "" : String(defaults.decimals)} onCommit={(text) => set({ decimals: numberOrUndefined(text) === undefined ? undefined : Math.min(10, Math.max(0, Math.round(Number(text)))) })} />
        </Field>
        <Field label="Min">
          <TextInput label="Min" width={12} value={defaults.min === undefined ? "" : String(defaults.min)} onCommit={(text) => set({ min: numberOrUndefined(text) })} />
        </Field>
        <Field label="Max">
          <TextInput label="Max" width={12} value={defaults.max === undefined ? "" : String(defaults.max)} onCommit={(text) => set({ max: numberOrUndefined(text) })} />
        </Field>
      </div>
      <Field label="Display name" description="The name of each field. Empty keeps the name of the series.">
        <TextInput label="Display name" value={defaults.displayName ?? ""} onCommit={(text) => set({ displayName: text === "" ? undefined : text })} />
      </Field>
      <Field label="No value" description="The text of a value that is missing">
        <TextInput label="No value" value={defaults.noValue ?? ""} onCommit={(text) => set({ noValue: text === "" ? undefined : text })} />
      </Field>
      <Field label="Color scheme">
        <RadioButtonGroup<ColorMode | "">
          value={defaults.color?.mode ?? ""}
          options={[{ value: "", label: "Default" }, ...COLOR_MODES.map((mode) => ({ value: mode, label: mode === "palette-classic" ? "Palette" : mode === "fixed" ? "Single color" : "From thresholds" }))]}
          onChange={(mode) => set({ color: mode === "" ? undefined : { mode, ...(mode === "fixed" ? { fixedColor: defaults.color?.fixedColor ?? "blue" } : {}) } })}
        />
      </Field>
      {defaults.color?.mode === "fixed" ? (
        <Field label="Color">
          <ColorPick value={defaults.color.fixedColor ?? "blue"} onPick={(fixedColor) => set({ color: { mode: "fixed", fixedColor } })} label="Color" />
        </Field>
      ) : null}
    </div>
  );
};

/** A picker of a color of `PICK_COLORS`, each with its name */
const ColorPick = ({ value, onPick, label }: { readonly value: string; readonly onPick: (color: string) => void; readonly label: string }): ReactNode => (
  <select aria-label={label} value={value} onChange={(event) => onPick(event.currentTarget.value)} style={{ height: 32, minWidth: 100 }}>
    {(PICK_COLORS.includes(value) ? PICK_COLORS : [value, ...PICK_COLORS]).map((one) => (
      <option key={one} value={one}>
        {one}
      </option>
    ))}
  </select>
);

/** The thresholds part: the mode, and the steps with their values and colors */
const ThresholdsPart = ({ panel, theme, onChange }: ThemedPartProps): ReactNode => {
  const thresholds: Thresholds | undefined = (panel.fieldConfig ?? EMPTY_FIELD_CONFIG).defaults.thresholds;
  const put = (next: Thresholds | undefined): void => onChange(setDefaults(panel, { thresholds: next }));
  const c = colorsOf(theme);
  if (thresholds === undefined)
    return (
      <div>
        <p style={{ margin: "0 0 8px" }}>The panel has no thresholds. A threshold gives the color and the word of each value: green is OK, yellow and orange are Warning, red is Bad.</p>
        <Button size="sm" icon="plus" onClick={() => put(NEW_THRESHOLDS)}>
          Add thresholds
        </Button>
      </div>
    );
  const steps = thresholds.steps;
  const setStep = (index: number, step: ThresholdStep): void => put({ ...thresholds, steps: steps.map((one, i) => (i === index ? step : one)) });
  return (
    <div style={{ display: "grid", gap: 8, maxWidth: 560 }}>
      <RadioButtonGroup
        aria-label="Thresholds mode"
        value={thresholds.mode}
        options={[
          { value: "absolute" as const, label: "Absolute" },
          { value: "percentage" as const, label: "Percentage" },
        ]}
        onChange={(mode) => put({ ...thresholds, mode })}
      />
      <ol aria-label="Threshold steps" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 4 }}>
        {[...steps.keys()].reverse().map((index) => {
          const step = steps[index] as ThresholdStep;
          return (
            <li key={index} data-threshold={step.value ?? "base"} style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <span aria-hidden="true" style={{ width: 16, height: 16, borderRadius: 2, background: theme.visualization.getColorByName(step.color), border: `1px solid ${c.border}` }} />
              <ColorPick label={`Color of step ${index + 1}`} value={step.color} onPick={(color) => setStep(index, { ...step, color })} />
              {step.value === null ? (
                <span style={{ color: c.muted }}>Base</span>
              ) : (
                <>
                  <TextInput label={`Value of step ${index + 1}`} width={14} value={String(step.value)} onCommit={(text) => {
                    const n = numberOrUndefined(text);
                    if (n !== undefined) put({ ...thresholds, steps: [...steps.map((one, i) => (i === index ? { ...one, value: n } : one))].sort((a, b) => (a.value ?? -Infinity) - (b.value ?? -Infinity)) });
                  }} />
                  <IconButton name="trash-alt" tooltip={`Remove step ${index + 1}`} onClick={() => put({ ...thresholds, steps: steps.filter((_, i) => i !== index) })} />
                </>
              )}
            </li>
          );
        })}
      </ol>
      <div style={{ display: "flex", gap: 8 }}>
        <Button size="sm" variant="secondary" icon="plus" onClick={() => put({ ...thresholds, steps: [...steps, { value: (steps.at(-1)?.value ?? 0) + 10, color: "red" }] })}>
          Add a step
        </Button>
        <Button size="sm" variant="secondary" fill="outline" onClick={() => put(undefined)}>
          Remove the thresholds
        </Button>
      </div>
    </div>
  );
};

/** The text of a value mapping, for the list of the mappings */
const mappingTitle = (mapping: ValueMapping): string => {
  if (mapping.type === "value") return `Value ${Object.keys(mapping.options).join(", ")}`;
  if (mapping.type === "range") return `Range ${mapping.options.from ?? "-∞"} to ${mapping.options.to ?? "+∞"}`;
  if (mapping.type === "regex") return `Regular expression ${mapping.options.pattern}`;
  return `Special value ${mapping.options.match}`;
};

/** This function gives the result of a value mapping. */
const resultOf = (mapping: ValueMapping): MappingResult => (mapping.type === "value" ? (Object.values(mapping.options)[0] ?? {}) : mapping.options.result);

/** This function gives a value mapping with a new result. */
const withResult = (mapping: ValueMapping, result: MappingResult): ValueMapping =>
  mapping.type === "value" ? { type: "value", options: Object.fromEntries(Object.keys(mapping.options).map((key) => [key, result])) } : ({ ...mapping, options: { ...mapping.options, result } } as ValueMapping);

/** The new value mapping of each type */
const NEW_MAPPING: Readonly<Record<ValueMapping["type"], ValueMapping>> = {
  value: { type: "value", options: { "0": { text: "Idle", color: "green" } } },
  range: { type: "range", options: { from: 0, to: 100, result: { text: "Normal" } } },
  regex: { type: "regex", options: { pattern: "^error", result: { text: "Error", color: "red" } } },
  special: { type: "special", options: { match: "null", result: { text: "No data" } } },
};

/** The value mappings part: the list of the mappings, with the match and the result of each one */
const MappingsPart = ({ panel, theme, onChange }: ThemedPartProps): ReactNode => {
  const mappings = (panel.fieldConfig ?? EMPTY_FIELD_CONFIG).defaults.mappings ?? [];
  const put = (list: readonly ValueMapping[]): void => onChange(setDefaults(panel, { mappings: list.length === 0 ? undefined : list }));
  const c = colorsOf(theme);
  const set = (index: number, mapping: ValueMapping): void => put(mappings.map((one, i) => (i === index ? mapping : one)));
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <p style={{ margin: 0, color: c.muted }}>A value mapping gives a text and a color for a value, a range, a regular expression or a special value. The first mapping that agrees wins.</p>
      <ol aria-label="Value mappings" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
        {mappings.map((mapping, index) => {
          const result = resultOf(mapping);
          return (
            <li key={index} data-mapping={mapping.type} style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-end", border: `1px solid ${c.border}`, borderRadius: 2, padding: 8 }}>
              <strong style={{ flex: "1 0 100%" }}>{mappingTitle(mapping)}</strong>
              {mapping.type === "value" ? (
                <Field label="Value">
                  <TextInput label={`Value of mapping ${index + 1}`} width={14} value={Object.keys(mapping.options)[0] ?? ""} onCommit={(text) => set(index, { type: "value", options: { [text]: result } })} />
                </Field>
              ) : null}
              {mapping.type === "range" ? (
                <>
                  <Field label="From">
                    <TextInput label={`From of mapping ${index + 1}`} width={12} value={mapping.options.from === null ? "" : String(mapping.options.from)} onCommit={(text) => set(index, { ...mapping, options: { ...mapping.options, from: numberOrUndefined(text) ?? null } })} />
                  </Field>
                  <Field label="To">
                    <TextInput label={`To of mapping ${index + 1}`} width={12} value={mapping.options.to === null ? "" : String(mapping.options.to)} onCommit={(text) => set(index, { ...mapping, options: { ...mapping.options, to: numberOrUndefined(text) ?? null } })} />
                  </Field>
                </>
              ) : null}
              {mapping.type === "regex" ? (
                <Field label="Pattern">
                  <TextInput label={`Pattern of mapping ${index + 1}`} value={mapping.options.pattern} onCommit={(pattern) => pattern !== "" && set(index, { ...mapping, options: { ...mapping.options, pattern } })} />
                </Field>
              ) : null}
              {mapping.type === "special" ? (
                <Field label="Value">
                  <Choice label={`Special value of mapping ${index + 1}`} value={mapping.options.match} values={SPECIAL_MATCHES} theme={theme} onPick={(match) => set(index, { ...mapping, options: { ...mapping.options, match: match as SpecialMatch } })} />
                </Field>
              ) : null}
              <Field label="Display text">
                <TextInput label={`Text of mapping ${index + 1}`} value={result.text ?? ""} onCommit={(text) => set(index, withResult(mapping, { ...result, text: text === "" ? undefined : text }))} />
              </Field>
              <Field label="Color">
                <Choice label={`Color of mapping ${index + 1}`} value={result.color ?? ""} values={PICK_COLORS} empty="None" theme={theme} onPick={(color) => set(index, withResult(mapping, { ...result, color: color === "" ? undefined : color }))} />
              </Field>
              <IconButton name="trash-alt" tooltip={`Remove mapping ${index + 1}`} onClick={() => put(mappings.filter((_, i) => i !== index))} />
            </li>
          );
        })}
      </ol>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {(["value", "range", "regex", "special"] as const).map((type) => (
          <Button key={type} size="sm" variant="secondary" icon="plus" onClick={() => put([...mappings, NEW_MAPPING[type]])}>
            {type === "value" ? "Add a value" : type === "range" ? "Add a range" : type === "regex" ? "Add a regular expression" : "Add a special value"}
          </Button>
        ))}
      </div>
    </div>
  );
};

/** The overrides part: the overrides of Grafana in JSON, with a check of each override */
const OverridesPart = ({ panel, theme, onChange }: ThemedPartProps): ReactNode => {
  const overrides = (panel.fieldConfig ?? EMPTY_FIELD_CONFIG).overrides;
  const [text, setText] = useState(() => JSON.stringify(overrides, null, 2));
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const c = colorsOf(theme);
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <p style={{ margin: 0, color: c.muted }}>
        An override changes some field options for the fields of its matcher: byName (a series name), byRegexp (a regular expression of the names) or byType (number, string, time or boolean). A later override wins.
      </p>
      <TextArea aria-label="Overrides" rows={10} value={text} spellCheck={false} style={{ fontFamily: theme.typography.fontFamilyMonospace }} onChange={(event) => setText(event.currentTarget.value)} />
      {problem === undefined ? null : <Alert severity="warning" title={problem} />}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <Button
          size="sm"
          onClick={() => {
            const read = readOverridesJson(text);
            setProblem(read.problem);
            if (read.problem === undefined || read.overrides.length > 0) onChange(setOverrides(panel, read.overrides));
          }}
        >
          Use these overrides
        </Button>
        <Button
          size="sm"
          variant="secondary"
          icon="plus"
          onClick={() => setText(JSON.stringify([...overrides, { matcher: { id: "byName", options: "series name" }, properties: [{ id: "unit", value: "ms" }] }], null, 2))}
        >
          Add an example
        </Button>
      </div>
    </div>
  );
};

/** The legend and tooltip part */
const LegendPart = ({ panel, onChange }: PartProps): ReactNode => {
  const legend = legendOf(panel.options);
  const tooltip = tooltipOf(panel.options);
  const setLegend = (patch: Partial<LegendOptions>): void => onChange(setOption(panel, "legend", { ...legend, ...patch }));
  const setTooltip = (patch: Partial<TooltipOptions>): void => onChange(setOption(panel, "tooltip", { ...tooltip, ...patch }));
  const series = panel.type === "timeseries" || panel.type === "barchart";
  if (!series) return <p style={{ margin: 0 }}>{`A ${panelType(panel.type).name} panel has no legend and no tooltip. The time series and the bar chart have them.`}</p>;
  return (
    <div style={{ display: "grid", gap: 4, maxWidth: 640 }}>
      <Field label="Legend">
        <Switch aria-label="Show the legend" value={legend.showLegend} onChange={() => setLegend({ showLegend: !legend.showLegend })} />
      </Field>
      <Field label="Legend mode">
        <RadioButtonGroup value={legend.displayMode} options={[{ value: "list" as const, label: "List" }, { value: "table" as const, label: "Table" }]} onChange={(displayMode) => setLegend({ displayMode })} />
      </Field>
      <Field label="Legend placement">
        <RadioButtonGroup value={legend.placement} options={[{ value: "bottom" as const, label: "Bottom" }, { value: "right" as const, label: "Right" }]} onChange={(placement) => setLegend({ placement })} />
      </Field>
      <fieldset style={{ border: 0, padding: 0, margin: 0, display: "flex", flexWrap: "wrap", gap: 8 }}>
        <legend>Legend values</legend>
        {FIELD_CALCS.map((calc) => (
          <Checkbox key={calc} label={CALC_TITLES[calc]} value={legend.calcs.includes(calc)} onChange={(event) => setLegend({ calcs: FIELD_CALCS.filter((one) => (one === calc ? event.currentTarget.checked : legend.calcs.includes(one))) })} />
        ))}
      </fieldset>
      <Field label="Tooltip mode">
        <RadioButtonGroup value={tooltip.mode} options={[{ value: "single" as const, label: "Single" }, { value: "multi" as const, label: "All" }, { value: "none" as const, label: "Hidden" }]} onChange={(mode) => setTooltip({ mode })} />
      </Field>
      <Field label="Tooltip order">
        <RadioButtonGroup value={tooltip.sort} options={[{ value: "none" as const, label: "None" }, { value: "asc" as const, label: "Ascending" }, { value: "desc" as const, label: "Descending" }]} onChange={(sort) => setTooltip({ sort })} />
      </Field>
    </div>
  );
};

/** The JSON part: the draft panel as JSON, and a read of a changed text */
const JsonPart = ({ panel, theme, onChange }: ThemedPartProps): ReactNode => {
  const [text, setText] = useState(() => JSON.stringify(panel, null, 2));
  const [problems, setProblems] = useState<readonly string[]>([]);
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <TextArea aria-label="Panel JSON" rows={16} value={text} spellCheck={false} style={{ fontFamily: theme.typography.fontFamilyMonospace }} onChange={(event) => setText(event.currentTarget.value)} />
      {problems.length === 0 ? null : (
        <Alert severity="warning" title="Some parts of the JSON are not used">
          <ul style={{ margin: 0, paddingLeft: 16 }}>
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </Alert>
      )}
      <div>
        <Button
          size="sm"
          onClick={() => {
            const read = readPanelJson(text, panel.id);
            setProblems(read.problems);
            if ("panel" in read) onChange(editablePanel(read.panel));
          }}
        >
          Use this JSON
        </Button>
      </div>
    </div>
  );
};
