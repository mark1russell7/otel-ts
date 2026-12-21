/**
 * The repeat of panels and rows by a variable, with no React and no browser API. It follows the repeat of a Grafana
 * dashboard: a panel with `repeat` gives one copy for each value of its variable, and a row with `repeat` gives one
 * copy of the row and of its panels for each value.
 */
import { GRID_COLUMNS, heightOf, placePanels, sectionsOf, type Dashboard, type DashboardPanel, type DashboardSection } from "./dashboard.ts";
import { REPEAT_MAX } from "./variables.ts";

/** The most copies side by side of a repeat in the direction `h` when the panel does not tell it, as in Grafana */
export const MAX_PER_ROW = 4;

/** This function gives the id of a copy: the id of its source, then `~` and each value of its repeats. */
export const copyId = (id: string, scope: Readonly<Record<string, string>>): string => {
  const parts = Object.values(scope);
  return parts.length === 0 ? id : `${id}~${parts.join("~")}`;
};

/** This function gives a panel as a copy in a scope: its id with the values, the scope, and the id of its source. */
const inScope = (panel: DashboardPanel, scope: Readonly<Record<string, string>>): DashboardPanel => {
  if (Object.keys(scope).length === 0) return panel;
  const source = panel.repeatOf ?? panel.id;
  return { ...panel, id: copyId(source, scope), scopedVars: scope, repeatOf: source };
};

/**
 * This function gives the copies of the panels of one part of a dashboard. A panel with a repeat by a variable that the
 * scope does not have gives one copy for each value.
 * - In the direction `h`, the copies start at the column 0 and go side by side. Each copy has the width 24 over the count
 *   of the values, and at least 24 over `maxPerRow`. A copy that has no space goes to the next row.
 * - In the direction `v`, each copy is under the copy before it, with the width of the panel.
 * - The panels under the repeated panel move down by the height that the copies add. Then the panels get places with no overlap.
 */
export const repeatPanels = (panels: readonly DashboardPanel[], scope: Readonly<Record<string, string>>, valuesOf: (name: string) => readonly string[]): DashboardPanel[] => {
  let work: DashboardPanel[] = panels.map((panel) => inScope(panel, scope));
  for (const panel of panels) {
    const name = panel.repeat;
    if (name === undefined || Object.hasOwn(scope, name)) continue;
    const values = [...new Set(valuesOf(name))].slice(0, REPEAT_MAX);
    if (values.length === 0) continue;
    const source = work.find((one) => one.id === inScope(panel, scope).id);
    if (source === undefined) continue;
    // The place of the panel in the work list: a repeat before it can have moved it down.
    const { x, y, w, h } = source.gridPos;
    const copies: DashboardPanel[] = [];
    if (panel.repeatDirection === "v") {
      values.forEach((value, i) => copies.push({ ...inScope(panel, { ...scope, [name]: value }), gridPos: { x, y: y + i * h, w, h } }));
    } else {
      const most = panel.maxPerRow ?? MAX_PER_ROW;
      const width = Math.max(1, Math.min(GRID_COLUMNS, Math.max(Math.floor(GRID_COLUMNS / values.length), Math.floor(GRID_COLUMNS / most))));
      let column = 0;
      let row = y;
      for (const value of values) {
        if (column + width > GRID_COLUMNS) {
          column = 0;
          row += h;
        }
        copies.push({ ...inScope(panel, { ...scope, [name]: value }), gridPos: { x: column, y: row, w: width, h } });
        column += width;
      }
    }
    const added = heightOf(copies) - (y + h);
    work = work.flatMap((one) => {
      if (one.id === source.id) return copies;
      return added > 0 && one.gridPos.y >= y + h ? [{ ...one, gridPos: { ...one.gridPos, y: one.gridPos.y + added } }] : [one];
    });
  }
  return placePanels(work);
};

/**
 * This function gives the parts of a dashboard with each repeat done. A row with a repeat gives one part for each value
 * of its variable: a copy of the row and of its panels, each with the value in its scope. A panel with a repeat gives
 * one copy for each value, also in a copy of a row. `valuesOf` gives the values of a variable for a repeat: the picked
 * values, with All as each option. A variable with no value gives no repeat: the panel or the row shows one time.
 */
export const expandRepeats = (dashboard: Dashboard, valuesOf: (name: string) => readonly string[]): DashboardSection[] =>
  sectionsOf(dashboard).flatMap((section): DashboardSection[] => {
    const row = section.row;
    const values = row?.repeat === undefined ? [] : [...new Set(valuesOf(row.repeat))].slice(0, REPEAT_MAX);
    const scopes: Readonly<Record<string, string>>[] = row?.repeat === undefined || values.length === 0 ? [{}] : values.map((value) => ({ [row.repeat ?? ""]: value }));
    return scopes.map((scope) => {
      const panels = section.panels.length === 0 ? [] : repeatPanels(section.panels, scope, valuesOf);
      const copy = row === undefined || Object.keys(scope).length === 0 ? row : { ...row, id: copyId(row.id, scope), scopedVars: scope, repeatOf: row.id };
      return { row: copy, panels, height: heightOf(panels) };
    });
  });
