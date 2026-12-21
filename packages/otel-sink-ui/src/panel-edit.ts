/**
 * The changes of the panel editor, as data, with no React and no browser API. The editor keeps a draft panel and
 * changes it with these functions: the field options of the defaults, the overrides, the transformations, the options
 * of the panel type, and a panel from JSON. The forms of the transformations are data too: each input of a form is a
 * key of the options and a kind of value.
 */
import { fieldOf } from "@mark1russell7/optional/read";
import { readDashboard, type DashboardPanel } from "./dashboard.ts";
import { EMPTY_FIELD_CONFIG, fieldConfigOf, type FieldConfig, type FieldOptions, type FieldOverride } from "./field-options.ts";
import { panelType } from "./panel-types.ts";
import { BINARY_OPS, FIELD_CALCS, readTransformations, type TransformId, type Transformation } from "./transformations.ts";

/** The options of the first dashboards that the field config holds now. The options editor of a panel type does not show them. */
export const FIELD_KEYS: readonly string[] = ["unit", "min", "max", "thresholds", "mappings"];

/**
 * This function gives the panel that the editor changes: the options of the first dashboards in `FIELD_KEYS` move into
 * the defaults of the field config, so the editor changes them in one place. The draw of the panel does not change.
 */
export const editablePanel = (panel: DashboardPanel): DashboardPanel => {
  const fieldConfig = fieldConfigOf(panel);
  const options = Object.fromEntries(Object.entries(panel.options).filter(([key]) => !FIELD_KEYS.includes(key)));
  return { ...panel, options, fieldConfig };
};

/** This function gives the field config of a draft panel. */
const configOf = (panel: DashboardPanel): FieldConfig => panel.fieldConfig ?? EMPTY_FIELD_CONFIG;

/** This function changes the defaults of the field options. A key with the value undefined goes. */
export const setDefaults = (panel: DashboardPanel, patch: Partial<Record<keyof FieldOptions, unknown>>): DashboardPanel => {
  const config = configOf(panel);
  const defaults = Object.fromEntries(Object.entries({ ...config.defaults, ...patch }).filter(([, value]) => value !== undefined)) as FieldOptions;
  return { ...panel, fieldConfig: { ...config, defaults } };
};

/** This function puts new overrides on a panel. */
export const setOverrides = (panel: DashboardPanel, overrides: readonly FieldOverride[]): DashboardPanel => ({ ...panel, fieldConfig: { ...configOf(panel), overrides } });

/**
 * This function reads the overrides of a text in JSON, in the form of Grafana. It gives the overrides that it can
 * read, and a problem for the text when it is not JSON or when it skips an override or a property.
 */
export const readOverridesJson = (text: string): { readonly overrides: readonly FieldOverride[]; readonly problem: string | undefined } => {
  let value: unknown;
  try {
    value = JSON.parse(text === "" ? "[]" : text);
  } catch (error) {
    return { overrides: [], problem: `The text is not JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!Array.isArray(value)) return { overrides: [], problem: "The overrides are a list in JSON, for example [{ \"matcher\": ..., \"properties\": [...] }]." };
  const overrides = fieldConfigOf({ options: {}, fieldConfig: { overrides: value } }).overrides;
  const given = value.reduce<number>((n, one) => n + 1 + (Array.isArray(fieldOf(one, "properties")) ? (fieldOf(one, "properties") as unknown[]).length : 0), 0);
  const kept = overrides.reduce((n, one) => n + 1 + one.properties.length, 0);
  return { overrides, problem: kept === given ? undefined : "The editor skipped an override or a property that it cannot read: a matcher is byName, byRegexp or byType, and a property id is an option of a field." };
};

/** This function puts new transformations on a panel. A panel with no transformation has no field `transformations`. */
export const setTransformations = (panel: DashboardPanel, transformations: readonly Transformation[]): DashboardPanel => {
  const { transformations: _old, ...rest } = panel;
  return transformations.length === 0 ? rest : { ...rest, transformations };
};

/** This function moves an item of a list from `from` to `to`. An index out of the list changes nothing. */
export const moveItem = <T>(list: readonly T[], from: number, to: number): T[] => {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return [...list];
  const out = [...list];
  const [item] = out.splice(from, 1);
  if (item !== undefined) out.splice(to, 0, item);
  return out;
};

/** This function changes one option of a panel type. The value undefined removes the option. */
export const setOption = (panel: DashboardPanel, key: string, value: unknown): DashboardPanel => ({
  ...panel,
  options: Object.fromEntries(Object.entries({ ...panel.options, [key]: value }).filter(([, one]) => one !== undefined)),
});

/** One input of the options editor of a panel type, from the JSON Schema of its options */
export interface OptionInput {
  readonly key: string;
  readonly kind: "text" | "number" | "boolean" | "enum";
  readonly description: string;
  readonly values: readonly string[];
  readonly min: number | undefined;
  readonly max: number | undefined;
}

/** This function gives the inputs of the options of a panel type, from the JSON Schema of the catalog. It skips the options that the field config holds. */
export const optionInputs = (panel: Pick<DashboardPanel, "type">): OptionInput[] => {
  const properties = (panelType(panel.type).options["properties"] ?? {}) as Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  return Object.entries(properties).flatMap(([key, schema]): OptionInput[] => {
    if (FIELD_KEYS.includes(key) || key === "legend" || key === "tooltip") return [];
    const values = Array.isArray(schema["enum"]) ? schema["enum"].map(String) : [];
    const type = schema["type"];
    const kind = values.length > 0 ? "enum" : type === "boolean" ? "boolean" : type === "integer" || type === "number" ? "number" : type === "string" ? "text" : undefined;
    if (kind === undefined) return [];
    const min = typeof schema["minimum"] === "number" ? schema["minimum"] : undefined;
    const max = typeof schema["maximum"] === "number" ? schema["maximum"] : undefined;
    return [{ key, kind, description: typeof schema["description"] === "string" ? schema["description"] : key, values, min, max }];
  });
};

/** The kinds of value of an input of the form of a transformation */
export type FormKind = "text" | "number" | "boolean" | "enum" | "list" | "calcs" | "pairs" | "json" | "value";

/** One input of the form of a transformation: a key of its options, its words and its kind of value */
export interface FormInput {
  readonly key: string;
  readonly label: string;
  readonly kind: FormKind;
  /** The values of an input of the kind `enum` */
  readonly values?: readonly string[] | undefined;
  /** The input shows only when the option `mode` has this value */
  readonly mode?: string | undefined;
  /** The separator of the two parts of a pair: `=` for a rename, `:` for a field and its calculation */
  readonly pair?: string | undefined;
}

/** The form of each transformation, as data */
export const TRANSFORM_FORMS: Readonly<Record<TransformId, readonly FormInput[]>> = {
  reduce: [
    { key: "calcs", label: "Calculations", kind: "calcs" },
    { key: "labels", label: "Labels to fields", kind: "boolean" },
  ],
  filterByValue: [
    { key: "type", label: "Filter type", kind: "enum", values: ["include", "exclude"] },
    { key: "match", label: "Conditions", kind: "enum", values: ["any", "all"] },
    { key: "conditions", label: "Conditions in JSON: a field, an op and a value", kind: "json" },
  ],
  organize: [
    { key: "exclude", label: "Hide the fields (names, comma between them)", kind: "list" },
    { key: "rename", label: "Rename (old=new, comma between them)", kind: "pairs", pair: "=" },
    { key: "order", label: "First fields, in order (names, comma between them)", kind: "list" },
  ],
  groupBy: [
    { key: "by", label: "Group by the fields (names, comma between them)", kind: "list" },
    { key: "aggregate", label: "Calculations (field:calculation, comma between them)", kind: "pairs", pair: ":" },
  ],
  joinByField: [
    { key: "mode", label: "Mode", kind: "enum", values: ["outer", "inner"] },
    { key: "field", label: "Join field (empty for the time field)", kind: "text" },
  ],
  calculateField: [
    { key: "mode", label: "Mode", kind: "enum", values: ["row", "binary"] },
    { key: "calc", label: "Calculation", kind: "enum", values: [...FIELD_CALCS], mode: "row" },
    { key: "fields", label: "Fields (empty for each number field)", kind: "list", mode: "row" },
    { key: "left", label: "Left field", kind: "text", mode: "binary" },
    { key: "op", label: "Operator", kind: "enum", values: [...BINARY_OPS], mode: "binary" },
    { key: "right", label: "Right field or number", kind: "value", mode: "binary" },
    { key: "alias", label: "Alias", kind: "text" },
    { key: "replace", label: "Replace all fields", kind: "boolean" },
  ],
  sortBy: [
    { key: "field", label: "Field", kind: "text" },
    { key: "desc", label: "Reverse", kind: "boolean" },
  ],
  limit: [{ key: "count", label: "Rows", kind: "number" }],
};

/** This function gives the inputs of the form of a transformation that show for its options. */
export const formInputs = (step: Transformation): FormInput[] => {
  const mode = fieldOf(step.options, "mode");
  return TRANSFORM_FORMS[step.id].filter((input) => input.mode === undefined || input.mode === mode);
};

const splitList = (text: string): string[] =>
  text
    .split(",")
    .map((one) => one.trim())
    .filter((one) => one !== "");

/** This function gives the text of an input of a form for the value of an option. */
export const formText = (input: FormInput, value: unknown): string => {
  if (value === undefined || value === null) return "";
  if (input.kind === "list") return Array.isArray(value) ? value.join(", ") : "";
  if (input.kind === "pairs" && input.pair === "=") return Object.entries((value ?? {}) as Record<string, unknown>).map(([from, to]) => `${from}=${String(to)}`).join(", ");
  if (input.kind === "pairs") return Array.isArray(value) ? value.map((one) => `${String(fieldOf(one, "field"))}:${String(fieldOf(one, "calc"))}`).join(", ") : "";
  if (input.kind === "json") return JSON.stringify(value);
  return String(value);
};

/** This function gives the value of an option for the text of an input of a form. A text that it cannot read gives undefined. */
export const formValue = (input: FormInput, text: string): unknown => {
  const trimmed = text.trim();
  switch (input.kind) {
    case "list":
      return splitList(text);
    case "pairs":
      return input.pair === "="
        ? Object.fromEntries(splitList(text).flatMap((one) => {
            const at = one.indexOf("=");
            return at <= 0 ? [] : [[one.slice(0, at).trim(), one.slice(at + 1).trim()]];
          }))
        : splitList(text).flatMap((one) => {
            const at = one.lastIndexOf(":");
            return at <= 0 ? [] : [{ field: one.slice(0, at).trim(), calc: one.slice(at + 1).trim() }];
          });
    case "json":
      try {
        return JSON.parse(trimmed);
      } catch {
        return undefined;
      }
    case "number":
      return trimmed === "" || !Number.isFinite(Number(trimmed)) ? undefined : Number(trimmed);
    case "value":
      return trimmed !== "" && Number.isFinite(Number(trimmed)) ? Number(trimmed) : trimmed;
    case "boolean":
      return trimmed === "true";
    default:
      return trimmed === "" ? undefined : trimmed;
  }
};

/** The options that a new mode of a calculated field needs, so a change of the mode gives a transformation that it can use */
const MODE_OPTIONS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = { binary: { left: "Value", op: "*", right: 1 }, row: { calc: "sum" } };

/**
 * This function changes one option of a transformation and reads the result. It gives the new transformation, or the
 * problem when the transformation cannot use the new options. The editor then keeps the old transformation. A new mode of a calculated field gets the options that it needs.
 */
export const changeStep = (step: Transformation, key: string, value: unknown): { readonly step: Transformation } | { readonly problem: string } => {
  const filled = step.id === "calculateField" && key === "mode" && typeof value === "string" ? (MODE_OPTIONS[value] ?? {}) : {};
  const options = Object.fromEntries(Object.entries({ ...filled, ...step.options, [key]: value }).filter(([, one]) => one !== undefined));
  const read = readTransformations([{ ...step, options }]);
  const [first] = read.transformations;
  return first === undefined ? { problem: read.problems[0] ?? "The transformation cannot use these options." } : { step: first };
};

/** This function reads a panel from a text in JSON, with the reader of a dashboard. It gives the panel, or the problems of the text. */
export const readPanelJson = (text: string, id: string): { readonly panel: DashboardPanel; readonly problems: readonly string[] } | { readonly problems: readonly string[] } => {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { problems: [`The text is not JSON: ${error instanceof Error ? error.message : String(error)}`] };
  }
  const read = readDashboard({ panels: [value] });
  const [panel] = read.dashboard.panels;
  if (panel === undefined || panel.type === "row") return { problems: read.problems.length > 0 ? read.problems : ["The JSON is not a panel."] };
  return { panel: { ...panel, id }, problems: read.problems };
};
