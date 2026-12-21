import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { GRID_COLUMNS, readDashboard, type Dashboard, type DashboardPanel, type DashboardSection } from "./dashboard.ts";
import { copyId, expandRepeats } from "./repeat.ts";

const panel = (id: string, x: number, y: number, w: number, h: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id, type: "stat", title: `$env ${id}`, gridPos: { x, y, w, h }, ...extra });

const dashboardOf = (panels: readonly Record<string, unknown>[]): Dashboard => {
  const read = readDashboard({ templating: { list: [{ name: "env", type: "custom", query: "a,b,c" }, { name: "route", type: "custom", query: "x,y" }] }, panels });
  expect(read.problems).toEqual([]);
  return read.dashboard;
};

const VALUES: Readonly<Record<string, readonly string[]>> = { env: ["a", "b", "c"], route: ["x", "y"] };
const valuesOf = (name: string): readonly string[] => VALUES[name] ?? [];

const places = (section: DashboardSection | undefined): string[] => (section?.panels ?? []).map((p) => `${p.id}@${p.gridPos.x},${p.gridPos.y},${p.gridPos.w}`);

/** This function tells if two placed panels cover one cell. */
const overlap = (a: DashboardPanel, b: DashboardPanel): boolean =>
  a.gridPos.x < b.gridPos.x + b.gridPos.w && b.gridPos.x < a.gridPos.x + a.gridPos.w && a.gridPos.y < b.gridPos.y + b.gridPos.h && b.gridPos.y < a.gridPos.y + a.gridPos.h;

describe("the repeat of a panel", () => {
  it("puts one copy for each value side by side, and moves the panels under it down", () => {
    const sections = expandRepeats(dashboardOf([panel("p", 0, 0, 6, 4, { repeat: "env" }), panel("below", 0, 4, 24, 2)]), valuesOf);
    expect(places(sections[0])).toEqual(["p~a@0,0,8", "p~b@8,0,8", "p~c@16,0,8", "below@0,4,24"]);
    expect(sections[0]?.panels[1]).toMatchObject({ scopedVars: { env: "b" }, repeatOf: "p" });
  });

  it("cuts the copies into rows of maxPerRow, and puts each copy under the one before it in the direction v", () => {
    const h = expandRepeats(dashboardOf([panel("p", 0, 0, 6, 4, { repeat: "env", maxPerRow: 2 }), panel("below", 0, 4, 24, 2)]), valuesOf);
    expect(places(h[0])).toEqual(["p~a@0,0,12", "p~b@12,0,12", "p~c@0,4,12", "below@0,8,24"]);
    const v = expandRepeats(dashboardOf([panel("p", 6, 0, 6, 4, { repeat: "env", repeatDirection: "v" }), panel("side", 12, 0, 6, 4), panel("below", 0, 4, 24, 2)]), valuesOf);
    expect(places(v[0])).toEqual(["p~a@6,0,6", "side@12,0,6", "p~b@6,4,6", "p~c@6,8,6", "below@0,12,24"]);
  });

  it("shows a panel one time when its variable has no value", () => {
    const sections = expandRepeats(dashboardOf([panel("p", 0, 0, 6, 4, { repeat: "env" })]), () => []);
    expect(places(sections[0])).toEqual(["p@0,0,6"]);
  });
});

describe("the repeat of a row", () => {
  it("gives a copy of the row and its panels for each value, with a repeated panel in each copy", () => {
    const sections = expandRepeats(
      dashboardOf([panel("top", 0, 0, 24, 2), { type: "row", id: "r", title: "Env $env", y: 2, repeat: "env" }, panel("q", 0, 3, 6, 4, { repeat: "route" }), panel("e", 0, 3, 6, 4, { repeat: "env" })]),
      valuesOf,
    );
    expect(sections.map((section) => section.row?.id ?? "top")).toEqual(["top", "r~a", "r~b", "r~c"]);
    expect(sections[2]?.row).toMatchObject({ scopedVars: { env: "b" }, repeatOf: "r", title: "Env $env" });
    // The panel that repeats by the variable of the row shows one time in each copy, with the value of the row.
    expect(places(sections[2])).toEqual(["q~b~x@0,0,12", "q~b~y@12,0,12", "e~b@0,4,6"]);
    expect(sections[2]?.panels[1]?.scopedVars).toEqual({ env: "b", route: "y" });
  });

  it("gives copies with unique ids and no overlap, one for each value (property)", () => {
    const item = fc.record({
      x: fc.integer({ min: 0, max: 23 }),
      y: fc.integer({ min: 0, max: 20 }),
      w: fc.integer({ min: 1, max: 24 }),
      h: fc.integer({ min: 1, max: 6 }),
      repeat: fc.constantFrom(undefined, "env", "route"),
      repeatDirection: fc.constantFrom(undefined, "h", "v"),
      maxPerRow: fc.constantFrom(undefined, 1, 2, 3, 6),
      row: fc.constantFrom(false, false, true),
    });
    fc.assert(
      fc.property(fc.array(item, { maxLength: 10 }), fc.uniqueArray(fc.constantFrom("a", "b", "c", "d"), { maxLength: 4 }), (items, envs) => {
        const json = items.map((one, i) =>
          one.row
            ? { type: "row", id: `r${i}`, title: "", y: one.y, ...(one.repeat === undefined ? {} : { repeat: one.repeat }) }
            : { id: `p${i}`, type: "stat", title: "", gridPos: { x: one.x, y: one.y, w: one.w, h: one.h }, ...(one.repeat === undefined ? {} : { repeat: one.repeat }), ...(one.repeatDirection === undefined ? {} : { repeatDirection: one.repeatDirection }), ...(one.maxPerRow === undefined ? {} : { maxPerRow: one.maxPerRow }) },
        );
        const dashboard = dashboardOf(json);
        const sections = expandRepeats(dashboard, (name) => (name === "env" ? envs : (VALUES[name] ?? [])));
        const ids = sections.flatMap((section) => [...(section.row === undefined ? [] : [section.row.id]), ...section.panels.map((p) => p.id)]);
        expect(new Set(ids).size).toBe(ids.length);
        for (const section of sections) {
          for (const [i, a] of section.panels.entries()) {
            expect(a.gridPos.x + a.gridPos.w).toBeLessThanOrEqual(GRID_COLUMNS);
            for (const b of section.panels.slice(i + 1)) expect(overlap(a, b)).toBe(false);
          }
          for (const source of dashboard.panels.flatMap((one) => ("gridPos" in one ? [one] : one.panels))) {
            if (source.repeat === undefined || !section.panels.some((p) => (p.repeatOf ?? p.id) === source.id)) continue;
            const scope = section.row?.scopedVars ?? {};
            const want = Object.hasOwn(scope, source.repeat) ? 1 : Math.max(1, (source.repeat === "env" ? envs : (VALUES[source.repeat] ?? [])).length);
            expect(section.panels.filter((p) => (p.repeatOf ?? p.id) === source.id)).toHaveLength(want);
          }
        }
      }),
      { seed: seedOf("otel-sink-ui repeat"), numRuns: 300 },
    );
  });

  it("names a copy by its source and its values", () => {
    expect(copyId("p", {})).toBe("p");
    expect(copyId("p", { env: "a", route: "x" })).toBe("p~a~x");
  });
});
