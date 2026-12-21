/**
 * The tests of the changes of the panel editor: the move of the old options into the field config, the defaults, the
 * overrides from JSON, the transformations and their forms, the options of a panel type and a panel from JSON.
 */
import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { DashboardPanel } from "./dashboard.ts";
import { fieldConfigOf } from "./field-options.ts";
import {
  changeStep,
  editablePanel,
  formInputs,
  formText,
  formValue,
  moveItem,
  optionInputs,
  readOverridesJson,
  readPanelJson,
  setDefaults,
  setOption,
  setTransformations,
  TRANSFORM_FORMS,
} from "./panel-edit.ts";
import { NEW_TRANSFORM, TRANSFORM_IDS, type Transformation } from "./transformations.ts";

/** The seeds of the properties: `SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["SEED"], [seedOf("otel-sink-ui panel edit") | 0]);

const STAT: DashboardPanel = {
  id: "p",
  type: "stat",
  title: "Busy",
  gridPos: { x: 0, y: 0, w: 6, h: 4 },
  query: { lang: "promql", text: "max(x)" },
  options: { unit: "percentunit", reduce: "last", thresholds: [{ value: 0.6, level: "bad" }], graph: true },
};

describe("the changes of the panel editor", () => {
  it("moves the old options into the field config, with the same field options", () => {
    const panel = editablePanel(STAT);
    expect(panel.options).toEqual({ reduce: "last", graph: true });
    expect(fieldConfigOf(panel)).toEqual(fieldConfigOf(STAT));
    expect(editablePanel(panel)).toEqual(panel);
  });

  it("changes and removes a default, and keeps the overrides", () => {
    const panel = setDefaults(editablePanel(STAT), { unit: "ms", decimals: 2 });
    expect(panel.fieldConfig?.defaults).toMatchObject({ unit: "ms", decimals: 2 });
    expect(setDefaults(panel, { decimals: undefined }).fieldConfig?.defaults).not.toHaveProperty("decimals");
  });

  it("reads the overrides of a JSON text, and tells the parts that it skipped", () => {
    const good = readOverridesJson('[{"matcher":{"id":"byName","options":"checkout"},"properties":[{"id":"unit","value":"s"}]}]');
    expect(good).toEqual({ overrides: [{ matcher: { id: "byName", options: "checkout" }, properties: [{ id: "unit", value: "s" }] }], problem: undefined });
    expect(readOverridesJson("[").problem).toContain("not JSON");
    expect(readOverridesJson("{}").problem).toContain("a list");
    const skipped = readOverridesJson('[{"matcher":{"id":"byName","options":"a"},"properties":[{"id":"wat","value":1}]}]');
    expect(skipped.overrides).toEqual([{ matcher: { id: "byName", options: "a" }, properties: [] }]);
    expect(skipped.problem).toContain("skipped");
    expect(readOverridesJson("")).toEqual({ overrides: [], problem: undefined });
  });

  it("puts transformations on a panel, and a panel with none has no field", () => {
    const panel = setTransformations(STAT, [NEW_TRANSFORM.limit]);
    expect(panel.transformations).toEqual([NEW_TRANSFORM.limit]);
    expect(setTransformations(panel, [])).not.toHaveProperty("transformations");
  });

  it("changes an option of a transformation, and refuses options that it cannot use", () => {
    expect(changeStep(NEW_TRANSFORM.limit, "count", 3)).toEqual({ step: { id: "limit", options: { count: 3 } } });
    expect(changeStep(NEW_TRANSFORM.reduce, "calcs", [])).toEqual({ problem: "transformation 1 (reduce) has options that it cannot use" });
    // A new mode of a calculated field gets the options that it needs.
    expect(changeStep(NEW_TRANSFORM.calculateField, "mode", "binary")).toEqual({ step: { id: "calculateField", options: { mode: "binary", left: "Value", op: "*", right: 1, alias: "Total" } } });
  });

  it("shows the inputs of the mode of a calculated field", () => {
    const row = formInputs(NEW_TRANSFORM.calculateField).map((input) => input.key);
    expect(row).toEqual(["mode", "calc", "fields", "alias", "replace"]);
    const binary: Transformation = { id: "calculateField", options: { mode: "binary", left: "A", op: "+", right: 1 } };
    expect(formInputs(binary).map((input) => input.key)).toEqual(["mode", "left", "op", "right", "alias", "replace"]);
  });

  it("gives the inputs of the options of a panel type, with no option of the field config", () => {
    expect(optionInputs({ type: "stat" }).map((input) => [input.key, input.kind])).toEqual([
      ["reduce", "enum"],
      ["graph", "boolean"],
    ]);
    expect(optionInputs({ type: "status-history" }).find((input) => input.key === "columns")).toMatchObject({ kind: "number", min: 2, max: 120 });
    expect(setOption(STAT, "graph", undefined).options).not.toHaveProperty("graph");
  });

  it("reads a panel from JSON with the id of the draft, and gives the problems of a bad text", () => {
    const read = readPanelJson(JSON.stringify({ ...STAT, id: "other", transformations: [NEW_TRANSFORM.limit, { id: "pivot" }] }), "p");
    expect("panel" in read && read.panel).toMatchObject({ id: "p", type: "stat", transformations: [NEW_TRANSFORM.limit] });
    expect(read.problems).toEqual(['panel 1: transformation 2 has the id "pivot", which is not in the list']);
    expect(readPanelJson("{", "p").problems[0]).toContain("not JSON");
    expect(readPanelJson('{"type":"nope"}', "p")).toEqual({ problems: ['panel 1 has the type "nope", which is not in the catalog'] });
  });
});

describe.each(SEEDS)("the properties of the changes, seed %i", (seed) => {
  const runs = { seed, numRuns: 200 };

  it("a move keeps each item, and a move back gives the list", () => {
    fc.assert(
      fc.property(fc.array(fc.integer(), { maxLength: 10 }), fc.nat(12), fc.nat(12), (list, from, to) => {
        const moved = moveItem(list, from, to);
        const inside = from < list.length && to < list.length;
        return [...moved].sort().join() === [...list].sort().join() && (!inside || JSON.stringify(moveItem(moved, to, from)) === JSON.stringify(list));
      }),
      runs,
    );
  });

  it("the text of each input of the form of each new transformation reads back as the same transformation", () => {
    fc.assert(
      fc.property(fc.constantFrom(...TRANSFORM_IDS), (id) => {
        const step = NEW_TRANSFORM[id];
        return formInputs(step).every((input) => {
          const value = (step.options as Readonly<Record<string, unknown>>)[input.key];
          if (value === undefined || input.kind === "calcs" || input.kind === "boolean" || input.kind === "enum") return true;
          const next = changeStep(step, input.key, formValue(input, formText(input, value)));
          return "step" in next && JSON.stringify(next.step) === JSON.stringify(step);
        });
      }),
      runs,
    );
  });

  it("a list and pairs of names read back from their text", () => {
    const name = fc.stringMatching(/^[A-Za-z][A-Za-z0-9 _.]{0,8}[A-Za-z0-9]$/);
    fc.assert(
      fc.property(fc.uniqueArray(name, { maxLength: 5 }), fc.uniqueArray(name, { maxLength: 5 }), (from, to) => {
        const list = TRANSFORM_FORMS.organize[0];
        const rename = TRANSFORM_FORMS.organize[1];
        const pairs = Object.fromEntries(from.map((key, i) => [key, to[i] ?? "x"]));
        if (list === undefined || rename === undefined) return false;
        return JSON.stringify(formValue(list, formText(list, from))) === JSON.stringify(from) && JSON.stringify(formValue(rename, formText(rename, pairs))) === JSON.stringify(pairs);
      }),
      runs,
    );
  });
});
