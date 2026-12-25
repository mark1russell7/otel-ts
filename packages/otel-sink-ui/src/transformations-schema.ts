/**
 * The JSON Schema (draft 2020-12) of the list of transformations of a panel, in the shape of `TransformOptions`. A host
 * puts it into the schema of the props of its panel, so a check of the props also refuses a wrong transformation.
 * The schema is strict: it takes the ids of today only. `readTransformations` also reads the shapes of Grafana.
 */
import { BINARY_OPS, FIELD_CALCS, FILTER_OPS, LIMIT_MAX, TRANSFORMS_MAX, type TransformId } from "./transformations.ts";

type Schema = Readonly<Record<string, unknown>>;

const NAME = { type: "string", minLength: 1, maxLength: 120 } as const;
const TEXT = { type: "string", maxLength: 120 } as const;
const CALC = { enum: [...FIELD_CALCS] } as const;
const FLAG = { type: "boolean" } as const;
const names = (maxItems: number, minItems = 0): Schema => ({ type: "array", minItems, maxItems, items: NAME });
const object = (required: readonly string[], properties: Schema): Schema => ({ type: "object", additionalProperties: false, required: [...required], properties });

/** The schema of the options of each transformation. A new id with no schema is a type error. */
const OPTIONS: Readonly<Record<TransformId, Schema>> = {
  reduce: object(["calcs"], { calcs: { type: "array", minItems: 1, maxItems: FIELD_CALCS.length, items: CALC }, labels: FLAG }),
  filterByValue: object(["type", "match", "conditions"], {
    type: { enum: ["include", "exclude"] },
    match: { enum: ["any", "all"] },
    conditions: { type: "array", minItems: 1, maxItems: 10, items: object(["field", "op"], { field: NAME, op: { enum: [...FILTER_OPS] }, value: { type: ["number", "string"], maxLength: 200 } }) },
  }),
  organize: object(["exclude", "rename", "order"], { exclude: names(100), rename: { type: "object", maxProperties: 100, additionalProperties: TEXT }, order: names(100) }),
  groupBy: object(["by", "aggregate"], { by: names(10, 1), aggregate: { type: "array", maxItems: 20, items: object(["field", "calc"], { field: NAME, calc: CALC }) } }),
  joinByField: object(["mode"], { field: NAME, mode: { enum: ["outer", "inner"] } }),
  calculateField: {
    oneOf: [
      object(["mode", "left", "op", "right"], { mode: { const: "binary" }, left: NAME, op: { enum: [...BINARY_OPS] }, right: { type: ["string", "number"], minLength: 1, maxLength: 120 }, alias: NAME, replace: FLAG }),
      object(["mode", "calc"], { mode: { const: "row" }, calc: CALC, fields: names(50), alias: NAME, replace: FLAG }),
    ],
  },
  sortBy: object(["field"], { field: NAME, desc: FLAG }),
  limit: object(["count"], { count: { type: "integer", minimum: 0, maximum: LIMIT_MAX } }),
};

/** The JSON Schema of the list of transformations of a panel */
export const TRANSFORMATIONS_SCHEMA: Schema = {
  type: "array",
  maxItems: TRANSFORMS_MAX,
  items: { oneOf: Object.entries(OPTIONS).map(([id, options]) => object(["id", "options"], { id: { const: id }, disabled: FLAG, options })) },
};
