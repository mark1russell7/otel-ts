/**
 * The versions of a dashboard, with no React and no store. The change algebra of a dashboard has the form of the
 * `ChangeAlgebra` of the entry `/versions` of `@mark1russell7/coeval`. It has an empty dashboard, the diff of two
 * dashboards, the apply of changes, the reader and the words of each change. A host gives `dashboardAlgebra` to the
 * replay of coeval, which keeps the version documents. The view takes the list of the versions and the dashboard at a
 * version as inputs. It shows the diff of two versions with these words.
 */
import { err, isOk, ok, type Result } from "@mark1russell7/optional";
import { fieldOf, isRecord, numberOf, textOf } from "@mark1russell7/optional/read";
import { isRow, readDashboard, type Dashboard, type DashboardItem } from "./dashboard.ts";
import { readVariables, type DashboardVariable } from "./variables.ts";

/** One change of a dashboard */
export type DashboardChange =
  /** The new title */
  | { readonly op: "title"; readonly value: string }
  /** The new time of the auto refresh, in milliseconds */
  | { readonly op: "refresh"; readonly value: number }
  /** The new value of a variable, or no value: the variable goes */
  | { readonly op: "variable"; readonly name: string; readonly value?: string | undefined }
  /** The new list of the variables of the bar, the `templating` list of Grafana */
  | { readonly op: "templating"; readonly value: readonly DashboardVariable[] }
  /** The new form of a panel or a row, by its id, or no form: the item goes. A new item goes after the others. */
  | { readonly op: "item"; readonly id: string; readonly value?: DashboardItem | undefined }
  /** The new order of the items, by their ids */
  | { readonly op: "order"; readonly ids: readonly string[] };

/** A problem of the apply of a change */
export interface ChangeProblem {
  /** The position of the change in the list */
  readonly index: number;
  readonly text: string;
}

/** This function tells if two JSON values are equal: the same keys and the same values, in any order of the keys. */
const sameJson = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((one, i) => sameJson(one, b[i]));
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a).filter((key) => a[key] !== undefined);
  const other = Object.keys(b).filter((key) => b[key] !== undefined);
  return keys.length === other.length && keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]));
};

/** The empty dashboard: the dashboard before version 1 */
export const emptyDashboard = (): Dashboard => ({ title: "", panels: [], variables: {}, templating: [], refreshMs: 0 });

/** This function gives the changes from `before` to `after`. Their apply to `before` gives `after`. */
export const diffDashboards = (before: Dashboard, after: Dashboard): DashboardChange[] => {
  const changes: DashboardChange[] = [];
  if (before.title !== after.title) changes.push({ op: "title", value: after.title });
  if (before.refreshMs !== after.refreshMs) changes.push({ op: "refresh", value: after.refreshMs });
  const names = [...new Set([...Object.keys(before.variables), ...Object.keys(after.variables)])].sort();
  for (const name of names) {
    const was = Object.hasOwn(before.variables, name) ? before.variables[name] : undefined;
    const now = Object.hasOwn(after.variables, name) ? after.variables[name] : undefined;
    if (was !== now) changes.push(now === undefined ? { op: "variable", name } : { op: "variable", name, value: now });
  }
  if (!sameJson(before.templating ?? [], after.templating ?? [])) changes.push({ op: "templating", value: after.templating ?? [] });
  const afterIds = new Set(after.panels.map((item) => item.id));
  const beforeById = new Map(before.panels.map((item) => [item.id, item]));
  for (const item of before.panels) if (!afterIds.has(item.id)) changes.push({ op: "item", id: item.id });
  for (const item of after.panels) {
    const was = beforeById.get(item.id);
    if (was === undefined || !sameJson(was, item)) changes.push({ op: "item", id: item.id, value: item });
  }
  const order = (items: readonly DashboardItem[]): string[] => items.map((item) => item.id);
  const kept = before.panels.filter((item) => afterIds.has(item.id)).map((item) => item.id);
  const added = after.panels.filter((item) => !beforeById.has(item.id)).map((item) => item.id);
  const wanted = order(after.panels);
  if (!sameJson([...kept, ...added], wanted)) changes.push({ op: "order", ids: wanted });
  return changes;
};

/** This function applies one change, or gives the words of its problem. */
const applyOne = (doc: Dashboard, change: DashboardChange): Dashboard | string => {
  switch (change.op) {
    case "title":
      return { ...doc, title: change.value };
    case "refresh":
      return { ...doc, refreshMs: change.value };
    case "variable": {
      const { [change.name]: _gone, ...rest } = doc.variables;
      return { ...doc, variables: change.value === undefined ? rest : { ...rest, [change.name]: change.value } };
    }
    case "templating":
      return { ...doc, templating: change.value };
    case "item": {
      const at = doc.panels.findIndex((item) => item.id === change.id);
      if (change.value === undefined) return at < 0 ? `the item "${change.id}" is not in the dashboard` : { ...doc, panels: doc.panels.filter((_, i) => i !== at) };
      if (change.value.id !== change.id) return `the item "${change.id}" has the id "${change.value.id}" in its new form`;
      return { ...doc, panels: at < 0 ? [...doc.panels, change.value] : doc.panels.map((item, i) => (i === at ? (change.value as DashboardItem) : item)) };
    }
    case "order": {
      const byId = new Map(doc.panels.map((item) => [item.id, item]));
      if (change.ids.length !== byId.size || new Set(change.ids).size !== change.ids.length || change.ids.some((id) => !byId.has(id)))
        return "the new order does not name each item of the dashboard one time";
      return { ...doc, panels: change.ids.map((id) => byId.get(id) as DashboardItem) };
    }
  }
};

/** This function applies the changes in order, or gives the problem of the first change that does not fit. */
export const applyChanges = (doc: Dashboard, changes: readonly DashboardChange[]): Result<Dashboard, readonly ChangeProblem[]> => {
  let at = doc;
  for (const [index, change] of changes.entries()) {
    const next = applyOne(at, change);
    if (typeof next === "string") return err([{ index, text: next }]);
    at = next;
  }
  return ok(at);
};

/** This function tells if a value is a link to a library panel: a uid and a name. */
const isLibraryLink = (value: unknown): boolean => textOf(value, "uid") !== undefined && typeof fieldOf(value, "name") === "string";

/** This function tells if a value is a query of a panel: a language and a text. */
const isQueryForm = (value: unknown): boolean => ["promql", "logql"].includes(fieldOf(value, "lang") as string) && typeof fieldOf(value, "text") === "string";

/** This function tells if a value is a panel, with the panel read of `read` from the readers of `readDashboard`. */
const isPanelForm = (value: Readonly<Record<string, unknown>>, read: DashboardItem): boolean =>
  !isRow(read) &&
  typeof value["id"] === "string" &&
  typeof value["title"] === "string" &&
  // The reader puts a default place into a missing or bad `gridPos`, so such a place is not equal to its read.
  sameJson(value["gridPos"], read.gridPos) &&
  isRecord(value["options"]) &&
  (value["description"] === undefined || typeof value["description"] === "string") &&
  (value["query"] === undefined || isQueryForm(value["query"])) &&
  (value["libraryPanel"] === undefined || isLibraryLink(value["libraryPanel"]));

/**
 * This function tells if a value is a panel or a row of a dashboard. The readers of `readDashboard` read it: a panel
 * type out of the catalog, a missing place, a bad place or a bad field of a panel in a folded row fails.
 */
const isItemForm = (value: unknown): value is DashboardItem => {
  if (!isRecord(value)) return false;
  const read = readDashboard({ panels: [value] });
  const item = read.dashboard.panels[0];
  if (read.problems.length > 0 || item === undefined || read.dashboard.panels.length !== 1) return false;
  if (!isRow(item)) return isPanelForm(value, item);
  const panels = value["panels"];
  return (
    typeof value["id"] === "string" &&
    typeof value["title"] === "string" &&
    value["y"] === item.y &&
    typeof value["collapsed"] === "boolean" &&
    Array.isArray(panels) &&
    panels.length === item.panels.length &&
    panels.every((panel, i) => isRecord(panel) && item.panels[i] !== undefined && isPanelForm(panel, item.panels[i]))
  );
};

/** This function tells if a value has the form of a change of a dashboard. The new form of an item passes the readers of `readDashboard`. */
export const isDashboardChange = (value: unknown): value is DashboardChange => {
  const op = fieldOf(value, "op");
  if (op === "title") return typeof fieldOf(value, "value") === "string";
  if (op === "refresh") return numberOf(value, "value") !== undefined;
  if (op === "variable") return textOf(value, "name") !== undefined && ["string", "undefined"].includes(typeof fieldOf(value, "value"));
  if (op === "templating") {
    // Each variable of the list passes the reader of the variables.
    const list = fieldOf(value, "value");
    if (!Array.isArray(list)) return false;
    const read = readVariables({ templating: list });
    return read.problems.length === 0 && read.variables.length === list.length;
  }
  if (op === "item") {
    const id = textOf(value, "id");
    const item = fieldOf(value, "value");
    return id !== undefined && (item === undefined || (isItemForm(item) && item.id === id));
  }
  if (op === "order") return Array.isArray(fieldOf(value, "ids")) && (fieldOf(value, "ids") as unknown[]).every((id) => typeof id === "string");
  return false;
};

/** This function gives the name of an item for a person: its kind and its title, or its id */
const itemName = (item: DashboardItem | undefined, id: string): string => {
  const kind = item !== undefined && isRow(item) ? "row" : "panel";
  const label = item === undefined || item.title === "" ? id : `"${item.title}"`;
  return `the ${kind} ${label}`;
};

/** The fields of a panel, in the words of a person */
const FIELD_WORDS: Readonly<Record<string, string>> = {
  type: "type",
  title: "title",
  description: "description",
  gridPos: "place",
  query: "query",
  options: "options",
  libraryPanel: "library panel",
  fieldConfig: "field config",
  transformations: "transformations",
  repeat: "repeat",
  collapsed: "fold",
  panels: "panels",
  y: "place",
};

/** This function gives the words of one change for a person. `before` is the dashboard that the change applies to. */
export const changeText = (change: DashboardChange, before: Dashboard): string => {
  switch (change.op) {
    case "title":
      return `The title changed from "${before.title}" to "${change.value}".`;
    case "refresh":
      return change.value <= 0 ? "The auto refresh is off." : `The auto refresh is each ${change.value / 1000} s.`;
    case "variable":
      return change.value === undefined ? `The variable "${change.name}" is removed.` : `The variable "${change.name}" is "${change.value}".`;
    case "templating": {
      const names = change.value.map((variable) => variable.name);
      return names.length === 0 ? "The dashboard has no variables in its bar." : `The variables of the bar are ${names.map((name) => `"${name}"`).join(", ")}.`;
    }
    case "item": {
      const was = before.panels.find((item) => item.id === change.id);
      if (change.value === undefined) return `${upper(itemName(was, change.id))} is removed.`;
      if (was === undefined) return `${upper(itemName(change.value, change.id))} is added.`;
      const fields = [...new Set([...Object.keys(was), ...Object.keys(change.value)])]
        .filter((key) => !sameJson((was as unknown as Record<string, unknown>)[key], (change.value as unknown as Record<string, unknown>)[key]))
        .map((key) => FIELD_WORDS[key] ?? key);
      return `${upper(itemName(change.value, change.id))} changed: ${[...new Set(fields)].join(", ") || "no field"}.`;
    }
    case "order":
      return "The order of the panels changed.";
  }
};

const upper = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** This function reads a dashboard from data, or gives the problems of the read. */
export const readDashboardResult = (data: unknown): Result<Dashboard, readonly ChangeProblem[]> => {
  const read = readDashboard(data);
  return read.problems.length === 0 ? ok(read.dashboard) : err(read.problems.map((text) => ({ index: -1, text })));
};

/**
 * The change algebra of a dashboard, in the form of the `ChangeAlgebra` of coeval. This interface is a local copy:
 * otel-sink-ui cannot depend on coeval now, because coeval depends on `@mark1russell7/otel-ts` through collections.
 * The move to `ChangeAlgebra` is https://github.com/mark1russell7/otel-ts/issues/429.
 */
export interface DashboardAlgebra {
  readonly empty: () => Dashboard;
  readonly diff: (before: Dashboard, after: Dashboard) => readonly DashboardChange[];
  readonly apply: (doc: Dashboard, changes: readonly DashboardChange[]) => Result<Dashboard, readonly ChangeProblem[]>;
  readonly read: (data: unknown) => Result<Dashboard, readonly ChangeProblem[]>;
  readonly changeText: (change: DashboardChange, before: Dashboard) => string;
  readonly problemText: (problem: ChangeProblem) => string;
  readonly isChange: (value: unknown) => boolean;
}

/**
 * The change algebra of a dashboard. It has the form of the `ChangeAlgebra` of the entry `/versions` of
 * `@mark1russell7/coeval`, so a host gives it to `replayAt`, `changeWords` and `decide` of coeval.
 */
export const dashboardAlgebra: DashboardAlgebra = {
  empty: emptyDashboard,
  diff: diffDashboards,
  apply: applyChanges,
  read: readDashboardResult,
  changeText,
  problemText: (problem: ChangeProblem): string => (problem.index < 0 ? problem.text : `Change ${problem.index + 1}: ${problem.text}`),
  isChange: isDashboardChange,
};

/**
 * This function gives the words of each change from `before` to `after`, for a person. It is the `changeWords` of
 * coeval on `dashboardAlgebra`: https://github.com/mark1russell7/otel-ts/issues/429 moves it there.
 */
export const diffWords = (before: Dashboard, after: Dashboard): string[] => {
  let at = before;
  return diffDashboards(before, after).map((change) => {
    const words = dashboardAlgebra.changeText(change, at);
    const next = dashboardAlgebra.apply(at, [change]);
    if (isOk(next)) at = next.value;
    return words;
  });
};

/** One version of a dashboard in the list of versions. The store gives the list. */
export interface DashboardVersion {
  readonly version: number;
  /** The time of the save, in milliseconds since the epoch */
  readonly atMs: number;
  /** The writer of the save */
  readonly by: string;
  /** The note of the save */
  readonly message?: string | undefined;
  /** The version that a restore took back, for a version that a restore made */
  readonly restored?: number | undefined;
}

/** This function reads one version of the list from a value of the store, or gives undefined. */
export const readVersion = (value: unknown): DashboardVersion | undefined => {
  const version = numberOf(value, "version");
  const atMs = numberOf(value, "atMs");
  if (version === undefined || !Number.isInteger(version) || version < 1 || atMs === undefined) return undefined;
  const message = textOf(value, "message");
  const restored = numberOf(value, "restored");
  return { version, atMs, by: textOf(value, "by") ?? "", ...(message === undefined || message === "" ? {} : { message }), ...(restored === undefined ? {} : { restored }) };
};

/** This function gives the versions of a list, the newest first, each one time. */
export const versionList = (values: readonly unknown[]): DashboardVersion[] => {
  const byNumber = new Map<number, DashboardVersion>();
  for (const value of values) {
    const one = readVersion(value);
    if (one !== undefined) byNumber.set(one.version, one);
  }
  return [...byNumber.values()].sort((a, b) => b.version - a.version);
};
