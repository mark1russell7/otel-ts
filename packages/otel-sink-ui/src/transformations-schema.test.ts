/**
 * The tests of the JSON Schema of the transformations: it takes what the reader takes in the shape of this module.
 * It refuses each wrong value.
 */
import { isErr, isOk } from "@mark1russell7/optional";
import { schemaChecker } from "@mark1russell7/optional/schema";
import { describe, expect, it } from "vitest";
import { TRANSFORMATIONS_SCHEMA } from "./transformations-schema.ts";
import { BINARY_OPS, FIELD_CALCS, FILTER_OPS, NEW_TRANSFORM, readTransformations, TRANSFORM_IDS, TRANSFORMS_MAX, type Transformation } from "./transformations.ts";

// A fault of the schema stops the file, so it does not look like a refused value.
const made = schemaChecker(TRANSFORMATIONS_SCHEMA);
if (isErr(made)) throw new Error(JSON.stringify(made.error));
const check = made.value;
const ok = (list: unknown): boolean => isOk(check(list));

const FULL: readonly Transformation[] = [
  { id: "reduce", options: { calcs: [...FIELD_CALCS], labels: false }, disabled: true },
  { id: "filterByValue", options: { type: "exclude", match: "all", conditions: FILTER_OPS.map((op) => ({ field: "Value", op, value: "x" })) } },
  { id: "organize", options: { exclude: ["Time"], rename: { Value: "Calls" }, order: ["Calls"] } },
  { id: "joinByField", options: { mode: "inner", field: "Time" } },
  { id: "calculateField", options: { mode: "row", calc: "sum", fields: ["A", "B"], alias: "T", replace: true } },
  ...BINARY_OPS.map((op): Transformation => ({ id: "calculateField", options: { mode: "binary", left: "A", op, right: 2 } })),
];

describe("the schema of the transformations", () => {
  it("takes each new transformation and each option, and the reader keeps them as they are", () => {
    for (const each of [...TRANSFORM_IDS.map((id) => NEW_TRANSFORM[id]), ...FULL]) {
      expect(ok([each]), JSON.stringify(each)).toBe(true);
      expect(readTransformations([each])).toEqual({ transformations: [each], problems: [] });
    }
    expect(ok([])).toBe(true);
  });

  it("refuses an unknown id, a missing option, a wrong value and one more key", () => {
    const wrong: unknown[] = [
      { id: "pivot", options: {} },
      { id: "join", options: { mode: "outer" } },
      { id: "limit" },
      { id: "limit", options: { count: -1 } },
      { id: "limit", options: { count: 1.5 } },
      { id: "reduce", options: { calcs: [] } },
      { id: "reduce", options: { calcs: ["last"] } },
      { id: "sortBy", options: { field: "" } },
      { id: "sortBy", options: { field: "A", down: true } },
      { id: "sortBy", options: { field: "A" }, name: "x" },
      { id: "filterByValue", options: { type: "include", match: "any", conditions: [] } },
      { id: "calculateField", options: { mode: "binary", calc: "sum" } },
      { id: "organize", options: { exclude: [], rename: { A: 1 }, order: [] } },
    ];
    for (const each of wrong) expect(ok([each]), JSON.stringify(each)).toBe(false);
    expect(ok("x")).toBe(false);
  });

  it("holds the most transformations that the reader reads", () => {
    const list = (count: number) => Array.from({ length: count }, () => NEW_TRANSFORM.limit);
    expect(ok(list(TRANSFORMS_MAX))).toBe(true);
    expect(ok(list(TRANSFORMS_MAX + 1))).toBe(false);
  });
});
