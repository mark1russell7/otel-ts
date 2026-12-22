/**
 * The bar of the variables of a dashboard: a picker for each variable that is not hidden. A list variable has a
 * Combobox, or a MultiCombobox when it takes many values, with All when it has All. A text box has an input. Ad hoc
 * filters show as chips that a click removes, with a form that adds a filter. A constant has no picker.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { Button, Combobox, Input, MultiCombobox, RadioButtonGroup } from "@grafana/ui";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { variableFailure, type DashboardQuery, type QueryCall, type VariableFailure } from "./dashboard.ts";
import { problemOf, type TimeRange } from "./model.ts";
import { colorsOf } from "./shared.ts";
import { ATTR_DASHBOARD_VARIABLE, pageContext, tracedCall, userAction } from "./telemetry.ts";
import {
  ALL,
  dependents,
  ADHOC_FILTER_OPS,
  filterText,
  initialState,
  isFilter,
  optionsOfAnswer,
  readVariableLink,
  resolveVariables,
  VARIABLE_VALUE,
  writeVariableLink,
  type AdhocFilter,
  type DashboardVariable,
  type AdhocFilterOp,
  type OptionsLoad,
  type VariableState,
  type VariableValue,
} from "./variables.ts";

/** The inputs of the state of the variables of a dashboard */
export interface VariableStateOptions {
  readonly variables: readonly DashboardVariable[];
  readonly range: TimeRange;
  readonly query: DashboardQuery;
  /** The search part of the link of the page. The state reads the `var-<name>` keys from it. */
  readonly search?: string | undefined;
  /** This function gets the search part of the link with the `var-<name>` key of each value, after each change. */
  readonly onSearch?: ((search: string) => void) | undefined;
  readonly traceparent: (() => string) | undefined;
  readonly now: () => number;
  readonly onFailure?: ((failure: VariableFailure) => void) | undefined;
}

/** The state of the variables of a dashboard, for the bar and the panels */
export interface VariableStateHook {
  /** The values and the options that the bar shows */
  readonly state: VariableState;
  /** The values and the options of the panels: the state after the last load ended, so a panel does not read a value of a chain that loads */
  readonly applied: VariableState;
  readonly loading: ReadonlySet<string>;
  readonly failures: Readonly<Record<string, string>>;
  /** True after the first load of the options of the query variables */
  readonly ready: boolean;
  /** This function sets the value of a variable, and loads the options of each variable that names it. */
  readonly pick: (name: string, value: VariableValue) => void;
}

/**
 * This hook keeps the values and the options of the variables. It loads the options of each query variable through the
 * query function, each after the variables that it names, one load after the other. It loads them when the dashboard
 * opens, at each change of the time range for a variable with the refresh `range`, and for the dependents of a picked
 * variable. It writes each value into the link.
 */
export const useVariableState = (options: VariableStateOptions): VariableStateHook => {
  const { variables, range } = options;
  const latest = useRef(options);
  latest.current = options;
  const searchRef = useRef(options.search ?? "");
  const [state, setState] = useState(() => initialState(variables, readVariableLink(variables, searchRef.current)));
  const stateRef = useRef(state);
  const variablesRef = useRef(variables);
  const [loading, setLoading] = useState<ReadonlySet<string>>(() => new Set());
  const [failures, setFailures] = useState<Readonly<Record<string, string>>>({});
  const [ready, setReady] = useState(() => !variables.some((variable) => variable.kind === "query"));
  const queue = useRef<Promise<void>>(Promise.resolve());
  const live = useRef(true);
  const applied = useRef(state);
  if (loading.size === 0) applied.current = state;

  const commit = useCallback((next: VariableState): void => {
    stateRef.current = next;
    setState(next);
    const search = writeVariableLink(searchRef.current, variablesRef.current, next.values);
    if (search !== searchRef.current) {
      searchRef.current = search;
      latest.current.onSearch?.(search);
    }
  }, []);

  const run = useCallback(
    (names: ReadonlySet<string>): void => {
      if (names.size === 0) return;
      const job = async (): Promise<void> => {
        const vars = variablesRef.current;
        if (!live.current) return;
        setLoading(new Set(names));
        const errors: Record<string, string> = {};
        const load: OptionsLoad = async (variable, request) => {
          const { query, traceparent, now, onFailure } = latest.current;
          return tracedCall(
            { operation: request.route, text: request.params["query"], from: pageContext(traceparent), attributes: { [ATTR_DASHBOARD_VARIABLE]: variable.name } },
            async ({ traceparent: sent }) => {
              const call: QueryCall = { traceparent: sent, panel: "$" + variable.name };
              try {
                return optionsOfAnswer(await query(request.route, request.params, call), request.label, variable.regex, variable.sort);
              } catch (error) {
                onFailure?.(variableFailure(variable.name, request.route, call, error, now()));
                throw error;
              }
            },
          );
        };
        const next = await resolveVariables(vars, stateRef.current, names, latest.current.range, load, (variable, error) => {
          errors[variable.name] = problemOf(error);
        });
        if (!live.current || vars !== variablesRef.current) return;
        // A pick while the load ran keeps its value: only the loaded variables take the new values.
        const current = stateRef.current;
        const only = <T,>(from: Readonly<Record<string, T>>): Record<string, T> =>
          Object.fromEntries([...names].flatMap((name) => (Object.hasOwn(from, name) ? [[name, from[name] as T] as const] : [])));
        commit({ values: { ...current.values, ...only(next.values) }, options: { ...current.options, ...only(next.options) } });
        setFailures((old) => ({ ...Object.fromEntries(Object.entries(old).filter(([name]) => !names.has(name))), ...errors }));
        setLoading(new Set());
        setReady(true);
      };
      queue.current = queue.current.then(job, job);
    },
    [commit],
  );

  useEffect(() => {
    live.current = true;
    if (variablesRef.current !== variables) {
      variablesRef.current = variables;
      const fresh = initialState(variables, readVariableLink(variables, searchRef.current));
      stateRef.current = fresh;
      setState(fresh);
      setFailures({});
      setReady(!variables.some((variable) => variable.kind === "query"));
    }
    run(new Set(variables.map((variable) => variable.name)));
    return () => {
      live.current = false;
    };
  }, [variables, run]);

  const lastRange = useRef(range);
  useEffect(() => {
    if (lastRange.current.fromMs === range.fromMs && lastRange.current.toMs === range.toMs) return;
    lastRange.current = range;
    const names = new Set<string>();
    for (const variable of variablesRef.current) {
      if (variable.kind !== "query" || variable.refresh !== "range") continue;
      names.add(variable.name);
      for (const name of dependents(variablesRef.current, variable.name)) names.add(name);
    }
    run(names);
  }, [range, run]);

  const pick = useCallback(
    (name: string, value: VariableValue): void => {
      userAction("pick variable", { [ATTR_DASHBOARD_VARIABLE]: name });
      const current = stateRef.current;
      commit({ ...current, values: { ...current.values, [name]: value } });
      run(dependents(variablesRef.current, name));
    },
    [commit, run],
  );

  return { state, applied: applied.current, loading, failures, ready, pick };
};

/** The props of the bar of the variables */
export interface VariableBarProps {
  readonly variables: readonly DashboardVariable[];
  readonly state: VariableState;
  /** The names of the variables whose options load now */
  readonly loading: ReadonlySet<string>;
  /** The problem of the last load of the options of each variable, by its name */
  readonly failures: Readonly<Record<string, string>>;
  readonly theme: GrafanaTheme2;
  /** This function gets the new value of a variable. */
  readonly onPick: (name: string, value: VariableValue) => void;
}

/** This function gives the text of an option: `All` for All. */
const optionText = (value: string): string => (value === ALL ? "All" : value);

/** The bar of the variables */
export const VariableBar = ({ variables, state, loading, failures, theme, onPick }: VariableBarProps): ReactNode => {
  const shown = variables.filter((variable) => variable.hide !== "variable");
  if (shown.length === 0) return null;
  return (
    <div role="group" aria-label="Variables" data-variables="" style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-end" }}>
      {shown.map((variable) => (
        <VariablePicker
          key={variable.name}
          variable={variable}
          value={state.values[variable.name] ?? variable.current}
          options={state.options[variable.name] ?? []}
          loading={loading.has(variable.name)}
          failure={failures[variable.name]}
          theme={theme}
          onPick={(value) => onPick(variable.name, value)}
        />
      ))}
    </div>
  );
};

interface PickerProps {
  readonly variable: DashboardVariable;
  readonly value: VariableValue;
  readonly options: readonly string[];
  readonly loading: boolean;
  readonly failure: string | undefined;
  readonly theme: GrafanaTheme2;
  readonly onPick: (value: VariableValue) => void;
}

/** The picker of one variable, with its label and the problem of the load of its options */
const VariablePicker = (props: PickerProps): ReactNode => {
  const { variable, theme, failure } = props;
  const c = colorsOf(theme);
  const id = useId();
  const label = variable.label ?? variable.name;
  return (
    <div data-variable={variable.name} data-kind={variable.kind} style={{ display: "grid", gap: 2, minWidth: 0 }}>
      {variable.hide === "label" ? null : (
        <label htmlFor={id} style={{ color: c.muted, fontSize: theme.typography.bodySmall.fontSize }}>
          {label}
        </label>
      )}
      <Control {...props} id={id} label={label} />
      {failure === undefined ? null : (
        <span role="alert" data-testid="variable-failure" style={{ color: theme.visualization.getColorByName("red"), fontSize: theme.typography.bodySmall.fontSize, maxWidth: 320, overflowWrap: "anywhere" }}>
          {`The options did not load: ${failure}`}
        </span>
      )}
    </div>
  );
};

/** The control of a variable by its kind */
const Control = ({ variable, value, options, loading, onPick, id, label, theme }: PickerProps & { readonly id: string; readonly label: string }): ReactNode => {
  const choices = [...(variable.includeAll ? [ALL] : []), ...options].map((option) => ({ label: optionText(option), value: option }));
  if (variable.kind === "textbox") return <TextControl id={id} label={label} value={typeof value === "string" ? value : ""} onPick={onPick} />;
  if (variable.kind === "adhoc") return <FilterControl id={id} label={label} filters={Array.isArray(value) ? (value as readonly unknown[]).filter(isFilter) : []} theme={theme} onPick={onPick} />;
  if (variable.multi) {
    const list = Array.isArray(value) ? (value as readonly unknown[]).filter((item): item is string => typeof item === "string") : typeof value === "string" ? [value] : [];
    return (
      <div style={{ minWidth: 160, maxWidth: 420 }}>
        <MultiCombobox
          id={id}
          aria-label={label}
          options={choices}
          value={list}
          loading={loading}
          width="auto"
          minWidth={16}
          onChange={(picked) => {
            const values = picked.map((option) => option.value);
            // A pick of All after other values keeps only All. A pick of a value after All keeps only the values.
            const next = values.at(-1) === ALL ? [ALL] : values.filter((item) => item !== ALL);
            if (next.length > 0) onPick(next);
          }}
        />
      </div>
    );
  }
  return (
    <div style={{ width: 200 }}>
      <Combobox id={id} aria-label={label} options={choices} value={typeof value === "string" ? value : null} loading={loading} onChange={(option) => onPick(option.value)} />
    </div>
  );
};

/** The input of a text box. It sends the value at Enter and when it loses the focus, if a query can take the value. */
const TextControl = ({ id, label, value, onPick }: { readonly id: string; readonly label: string; readonly value: string; readonly onPick: (value: VariableValue) => void }): ReactNode => {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const good = VARIABLE_VALUE.test(text);
  const send = (): void => {
    if (good && text !== value) onPick(text);
  };
  return (
    <div style={{ width: 200 }}>
      <Input
        id={id}
        aria-label={label}
        value={text}
        invalid={!good}
        title={good ? undefined : "Use only letters, digits and the characters _ . : / @ -"}
        onChange={(event) => setText(event.currentTarget.value)}
        onBlur={send}
        onKeyDown={(event) => {
          if (event.key === "Enter") send();
        }}
      />
    </div>
  );
};

/** The ad hoc filters: a chip for each filter that a click removes, and a form that adds a filter */
const FilterControl = ({ id, label, filters, theme, onPick }: { readonly id: string; readonly label: string; readonly filters: readonly AdhocFilter[]; readonly theme: GrafanaTheme2; readonly onPick: (value: VariableValue) => void }): ReactNode => {
  const [key, setKey] = useState("");
  const [op, setOp] = useState<AdhocFilterOp>("=");
  const [text, setText] = useState("");
  const next: AdhocFilter = { key: key.trim(), op, value: text.trim() };
  const good = isFilter(next);
  const add = (): void => {
    if (!good) return;
    onPick([...filters.filter((one) => filterText(one) !== filterText(next)), next]);
    setKey("");
    setText("");
  };
  return (
    <div id={id} role="group" aria-label={label} style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" }}>
      {filters.map((filter) => (
        <Button key={filterText(filter)} size="sm" variant="secondary" icon="times" aria-label={`Remove the filter ${filter.key}${filter.op}${filter.value}`} onClick={() => onPick(filters.filter((one) => one !== filter))}>
          <span style={{ fontFamily: theme.typography.fontFamilyMonospace }}>{`${filter.key}${filter.op}"${filter.value}"`}</span>
        </Button>
      ))}
      <div style={{ width: 110 }}>
        <Input aria-label="Filter label" placeholder="label" value={key} onChange={(event) => setKey(event.currentTarget.value)} />
      </div>
      <RadioButtonGroup aria-label="Filter operator" size="sm" options={ADHOC_FILTER_OPS.map((one) => ({ label: one, value: one }))} value={op} onChange={setOp} />
      <div style={{ width: 110 }}>
        <Input
          aria-label="Filter value"
          placeholder="value"
          value={text}
          onChange={(event) => setText(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") add();
          }}
        />
      </div>
      <Button size="sm" variant="secondary" icon="plus" disabled={!good} onClick={add}>
        Add filter
      </Button>
    </div>
  );
};
