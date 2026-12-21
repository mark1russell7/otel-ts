/**
 * The tests of the change algebra of a dashboard: the apply of the diff of two dashboards gives the second one, also
 * after a JSON copy of the changes (a store keeps them as JSON), the words of each change and the list of versions.
 */
import { isOk } from "@mark1russell7/optional";
import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { readDashboard, toggleRow, type Dashboard } from "./dashboard.ts";
import { applyChanges, changeText, dashboardAlgebra, diffDashboards, diffWords, isDashboardChange, versionList, type DashboardChange } from "./dashboard-versions.ts";
import { sampleDashboard } from "./sample-dashboard.ts";
import { dashboardArb } from "../test/dashboard-arb.ts";

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** This function applies the changes, or fails the test with the problem. */
const applied = (doc: Dashboard, changes: readonly DashboardChange[]): Dashboard => {
  const result = applyChanges(doc, changes);
  if (!isOk(result)) throw new Error(result.error.map(dashboardAlgebra.problemText).join("; "));
  return result.value;
};

describe("the change algebra of a dashboard", () => {
  it("gives the second dashboard: the apply of the diff, also after a JSON copy", () => {
    fc.assert(
      fc.property(dashboardArb, dashboardArb, (before, after) => {
        const changes = diffDashboards(before, after);
        expect(applied(before, changes)).toEqual(after);
        expect(applied(before, json(changes))).toEqual(after);
        expect(json(changes).every(isDashboardChange)).toBe(true);
        expect(diffWords(before, after)).toHaveLength(changes.length);
      }),
      { seed: seedOf("otel-sink-ui dashboard diff"), numRuns: 300 },
    );
  });

  it("gives the second dashboard when the items change their order, and some go", () => {
    const pair = dashboardArb.chain((before) => fc.tuple(fc.constant(before), fc.shuffledSubarray([...before.panels]).map((panels): Dashboard => ({ ...before, panels }))));
    let orders = 0;
    fc.assert(
      fc.property(pair, ([before, after]) => {
        const changes = diffDashboards(before, after);
        if (changes.some((change) => change.op === "order")) orders += 1;
        expect(applied(before, json(changes))).toEqual(after);
      }),
      { seed: seedOf("otel-sink-ui dashboard order"), numRuns: 200 },
    );
    expect(orders).toBeGreaterThan(20);
  });

  it("gives no change between a dashboard and itself, and version 1 from the empty dashboard", () => {
    fc.assert(
      fc.property(dashboardArb, (doc) => {
        expect(diffDashboards(doc, json(doc))).toEqual([]);
        expect(applied(dashboardAlgebra.empty(), dashboardAlgebra.diff(dashboardAlgebra.empty(), doc))).toEqual(doc);
        const read = dashboardAlgebra.read(json(doc));
        expect(isOk(read)).toBe(true);
        if (isOk(read)) expect(read.value).toEqual(doc);
      }),
      { seed: seedOf("otel-sink-ui dashboard first version"), numRuns: 200 },
    );
  });

  it("gives the words of each change for a person", () => {
    const before = readDashboard(sampleDashboard()).dashboard;
    const removed = { ...before, panels: before.panels.filter((item) => item.id !== "busy") };
    const after = { ...toggleRow(removed, "loop"), title: "Runtime", variables: { service: "cart", zone: "eu" }, refreshMs: 30_000 };
    const words = diffWords(before, after);
    expect(words).toContain('The title changed from "Node.js runtime" to "Runtime".');
    expect(words).toContain("The auto refresh is each 30 s.");
    expect(words).toContain('The variable "service" is "cart".');
    expect(words).toContain('The variable "zone" is "eu".');
    expect(words).toContain('The panel "Busiest event loop" is removed.');
    expect(words).toContain('The row "Event loop" changed: fold, panels.');
    expect(words.some((one) => /^The panel ".+" changed: place\.$/.test(one))).toBe(true);
  });

  it("refuses a change that does not fit", () => {
    const doc = readDashboard(sampleDashboard()).dashboard;
    const gone = applyChanges(doc, [{ op: "title", value: "x" }, { op: "item", id: "nothing" }]);
    expect(isOk(gone) ? [] : gone.error.map(dashboardAlgebra.problemText)).toEqual(['Change 2: the item "nothing" is not in the dashboard']);
    const order = applyChanges(doc, [{ op: "order", ids: ["note"] }]);
    expect(isOk(order)).toBe(false);
    expect(changeText({ op: "refresh", value: 0 }, doc)).toBe("The auto refresh is off.");
    expect(isDashboardChange({ op: "item" })).toBe(false);
    expect(isDashboardChange({ op: "drop" })).toBe(false);
  });

  it("refuses the new form of an item that the readers of a dashboard do not read as it is", () => {
    const panel = { id: "p", type: "stat", title: "Busy", gridPos: { x: 0, y: 0, w: 6, h: 4 }, options: {} };
    const row = { type: "row", id: "r", title: "Loop", y: 4, collapsed: true, panels: [{ ...panel, id: "q" }] };
    const item = (value: unknown): unknown => ({ op: "item", id: "p", value });
    expect(isDashboardChange(item(panel))).toBe(true);
    expect(isDashboardChange(item({ ...panel, query: { lang: "promql", text: "" }, description: "", libraryPanel: { uid: "lib", name: "" } }))).toBe(true);
    expect(isDashboardChange({ op: "item", id: "r", value: row })).toBe(true);
    const { gridPos: _gridPos, ...noPlace } = panel;
    expect(isDashboardChange(item(noPlace))).toBe(false);
    expect(isDashboardChange(item({ ...panel, gridPos: { x: 20, y: 0, w: 6, h: 4 } }))).toBe(false);
    expect(isDashboardChange(item({ ...panel, gridPos: { x: 0, y: 0, w: 6 } }))).toBe(false);
    expect(isDashboardChange(item({ ...panel, type: "no-such-type" }))).toBe(false);
    expect(isDashboardChange(item({ ...panel, options: "none" }))).toBe(false);
    expect(isDashboardChange(item({ ...panel, query: { lang: "sql", text: "x" } }))).toBe(false);
    expect(isDashboardChange(item({ ...panel, libraryPanel: { name: "x" } }))).toBe(false);
    expect(isDashboardChange(item({ ...panel, id: "other" }))).toBe(false);
    expect(isDashboardChange(item([panel]))).toBe(false);
    expect(isDashboardChange({ op: "item", id: "r", value: { ...row, panels: [noPlace] } })).toBe(false);
    expect(isDashboardChange({ op: "item", id: "r", value: { ...row, collapsed: "yes" } })).toBe(false);
    const { y: _y, ...noRowPlace } = row;
    expect(isDashboardChange({ op: "item", id: "r", value: noRowPlace })).toBe(false);
  });

  it("keeps the variables of the bar: a change of the templating list, its words and its check", () => {
    const before = readDashboard(sampleDashboard()).dashboard;
    const after = readDashboard({ ...sampleDashboard(), templating: [{ name: "zone", type: "custom", query: "eu,us" }] }).dashboard;
    expect(after.templating?.map((variable) => variable.name)).toEqual(["zone"]);
    const changes = diffDashboards(before, after);
    expect(changes.filter((change) => change.op === "templating")).toHaveLength(1);
    expect(applied(before, json(changes))).toEqual(after);
    expect(json(changes).every(isDashboardChange)).toBe(true);
    expect(diffWords(before, after)).toContain('The variables of the bar are "zone".');
    expect(diffWords(after, before)).toContain("The dashboard has no variables in its bar.");
    expect(isDashboardChange({ op: "templating", value: "zone" })).toBe(false);
    expect(isDashboardChange({ op: "templating", value: [{ name: "zone", type: "no-such-kind" }] })).toBe(false);
  });
});

describe("the list of versions", () => {
  it("keeps each good version one time, the newest first", () => {
    const list = versionList([
      { version: 1, atMs: 10, by: "a" },
      { version: 3, atMs: 30, by: "b", message: "more panels", restored: 1 },
      { version: 2, atMs: 20 },
      { version: 0, atMs: 5 },
      { version: 2.5, atMs: 5 },
      { atMs: 5 },
      "bad",
    ]);
    expect(list).toEqual([
      { version: 3, atMs: 30, by: "b", message: "more panels", restored: 1 },
      { version: 2, atMs: 20, by: "" },
      { version: 1, atMs: 10, by: "a" },
    ]);
  });
});
