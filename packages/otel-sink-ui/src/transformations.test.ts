/**
 * The tests of the transformations of a panel: an example test of each transformation, the reader of the
 * transformations, and properties of each transformation on generated frames.
 */
import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { transformAnswer, type PanelAnswer } from "./dashboard.ts";
import {
  applyTransformation,
  calcValues,
  FIELD_CALCS,
  framesOfAnswer,
  framesToSeries,
  NEW_TRANSFORM,
  readTransformations,
  rowCount,
  seriesToFrames,
  TRANSFORM_IDS,
  transformFrames,
  type FrameField,
  type PanelFrame,
  type Transformation,
} from "./transformations.ts";

/** The seeds of the properties: `SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["SEED"], [seedOf("otel-sink-ui transformations") | 0]);

/** An answer with two series of calls */
const SERIES: PanelAnswer = {
  kind: "series",
  result: {
    kind: "series",
    stepMs: 1000,
    truncated: false,
    series: [
      { labels: { rpc_method: "cart.add", service: "checkout" }, points: [{ timeMs: 1000, value: 2 }, { timeMs: 2000, value: 4 }, { timeMs: 3000, value: 6 }] },
      { labels: { rpc_method: "cart.read", service: "checkout" }, points: [{ timeMs: 1000, value: 10 }, { timeMs: 3000, value: 30 }] },
    ],
  },
};

/** The names of the two series */
const ADD = "cart.add, checkout";
const READ = "cart.read, checkout";

/** This function gives the values of a field of a frame by its name. */
const column = (frame: PanelFrame | undefined, name: string): unknown[] => [...(frame?.fields.find((field) => field.name === name)?.values ?? [])];

/** A table of calls: a route, a status and a time */
const CALLS: PanelFrame = {
  name: "Calls",
  fields: [
    { name: "Route", type: "string", values: ["a", "b", "a", "c", "b", "a"] },
    { name: "Status", type: "string", values: ["ok", "error", "ok", "ok", "ok", null] },
    { name: "Time taken", type: "number", values: [10, 200, 30, 5, 40, null] },
  ],
};

/** The names of series in the form of a selector: each label with its value */
const pairs = { seriesName: (labels: Readonly<Record<string, string>>): string => Object.entries(labels).map(([key, value]) => `${key}=${value}`).join(", ") };

describe("the names of the series of a host", () => {
  const FULL = "rpc_method=cart.add, service=checkout";
  const names = (frames: readonly PanelFrame[]): string[] => frames.flatMap((frame) => frame.fields.map((field) => field.name));

  it("gives the frames, the join and the rows of reduce the names of the host", () => {
    const frames = framesOfAnswer(SERIES, pairs);
    expect(frames.map((frame) => frame.name)).toEqual([FULL, "rpc_method=cart.read, service=checkout"]);
    expect(names(applyTransformation(frames, { id: "joinByField", options: { mode: "outer" } }, pairs))).toEqual(["Time", FULL, "rpc_method=cart.read, service=checkout"]);
    expect(column(applyTransformation(frames, { id: "reduce", options: { calcs: ["max"] } }, pairs)[0], "Field")).toEqual([FULL, "rpc_method=cart.read, service=checkout"]);
    expect(framesToSeries([{ name: "x", fields: [{ name: "Time", type: "time", values: [1] }, { name: "Other", type: "number", values: [2], labels: { a: "b" } }] }], pairs)[0]?.labels).toEqual({ __name__: "a=b" });
  });

  it("finds a series by the name of the host in the options of each transformation", () => {
    const [first] = framesOfAnswer(SERIES, pairs);
    const one = (step: Transformation): PanelFrame | undefined => applyTransformation(first === undefined ? [] : [first], step, pairs)[0];
    expect(column(one({ id: "filterByValue", options: { type: "include", match: "any", conditions: [{ field: FULL, op: "greater", value: 2 }] } }), "Value")).toEqual([4, 6]);
    expect(column(one({ id: "sortBy", options: { field: FULL, desc: true } }), "Value")).toEqual([6, 4, 2]);
    expect(column(one({ id: "organize", options: { exclude: [], rename: { [FULL]: "Adds" }, order: [FULL] } }), "Adds")).toEqual([2, 4, 6]);
    expect(names([one({ id: "organize", options: { exclude: [FULL], rename: {}, order: [] } })].flatMap((frame) => frame ?? []))).toEqual(["Time"]);
    expect(names([one({ id: "organize", options: { exclude: [], rename: {}, order: [FULL] } })].flatMap((frame) => frame ?? []))).toEqual(["Value", "Time"]);
    expect(column(one({ id: "calculateField", options: { mode: "binary", left: FULL, op: "*", right: FULL, alias: "Square" } }), "Square")).toEqual([4, 16, 36]);
    expect(column(one({ id: "calculateField", options: { mode: "row", calc: "sum", fields: [FULL], alias: "Sum" } }), "Sum")).toEqual([2, 4, 6]);
    expect(column(one({ id: "groupBy", options: { by: ["Time"], aggregate: [{ field: FULL, calc: "sum" }] } }), `${FULL} (total)`)).toEqual([2, 4, 6]);
    expect(column(one({ id: "groupBy", options: { by: [FULL], aggregate: [] } }), "Value")).toEqual([2, 4, 6]);
  });

  it("gives each new transformation the same values for each choice of names", () => {
    const labels = fc.dictionary(fc.constantFrom("a", "b", "c"), fc.string({ minLength: 1, maxLength: 4 }), { minKeys: 1, noNullPrototype: true });
    const points = fc.uniqueArray(fc.integer({ min: 0, max: 20 }), { maxLength: 6 }).map((times) => times.map((timeMs) => ({ timeMs, value: timeMs * 3 })));
    const values = (frames: readonly PanelFrame[]): unknown => frames.map((frame) => frame.fields.filter((field) => field.name !== "Field").map((field) => field.values));
    for (const seed of SEEDS) {
      fc.assert(
        fc.property(fc.array(fc.record({ labels, points }), { maxLength: 4 }), fc.constantFrom(...TRANSFORM_IDS), (series, id) => {
          // The new group step reads the field "Field", which no series has. So the names change no value.
          expect(values(transformFrames(seriesToFrames(series, pairs), [NEW_TRANSFORM[id]], pairs))).toEqual(values(transformFrames(seriesToFrames(series), [NEW_TRANSFORM[id]])));
        }),
        { seed, numRuns: 200 },
      );
    }
  });
});

describe("the frames of the data of a panel", () => {
  it("gives one frame for each series, with a time field and a value field that keeps the labels", () => {
    const frames = framesOfAnswer(SERIES);
    expect(frames.map((frame) => frame.name)).toEqual([ADD, READ]);
    expect(frames[0]?.fields.map((field) => [field.name, field.type])).toEqual([
      ["Time", "time"],
      ["Value", "number"],
    ]);
    expect(frames[0]?.fields[1]?.labels).toEqual({ rpc_method: "cart.add", service: "checkout" });
    expect(column(frames[1], "Value")).toEqual([10, 30]);
  });

  it("gives one frame of log records, one frame of traces, and no frame for a flame graph or no data", () => {
    const logs = framesOfAnswer({ kind: "logs", rows: [{ timeMs: 5, service: "checkout", severity: 17, body: "boom", traceId: null, spanId: null, attributes: {}, resource: null, scope: null }] });
    expect(logs[0]?.fields.map((field) => field.name)).toEqual(["Time", "Service", "Severity", "Line"]);
    expect(column(logs[0], "Line")).toEqual(["boom"]);
    const traces = framesOfAnswer({ kind: "traces", rows: [{ traceId: "abc", service: "checkout", name: "GET /", startMs: 1, durationMs: 12, spans: 3, failed: 0, services: [], endusers: [] }] });
    expect(column(traces[0], "Duration")).toEqual([12]);
    expect(framesOfAnswer({ kind: "none" })).toEqual([]);
    expect(framesOfAnswer({ kind: "flame", graph: undefined })).toEqual([]);
  });

  it("gives back the series of the frames of series", () => {
    if (SERIES.kind !== "series") throw new Error("the answer is not series");
    expect(framesToSeries(seriesToFrames(SERIES.result.series))).toEqual(SERIES.result.series);
  });

  it("gives a series for each number field of a joined frame, and a table frame with no time gives none", () => {
    const [joined] = applyTransformation(framesOfAnswer(SERIES), { id: "joinByField", options: { mode: "outer" } });
    const series = framesToSeries(joined === undefined ? [] : [joined]);
    expect(series.map((one) => one.labels)).toEqual([{ __name__: ADD }, { __name__: READ }]);
    expect(series[1]?.points).toEqual([
      { timeMs: 1000, value: 10 },
      { timeMs: 3000, value: 30 },
    ]);
    expect(framesToSeries([CALLS])).toEqual([]);
  });
});

describe("the calculations", () => {
  it("reduces the numbers of a field and skips the empty values", () => {
    const values = [3, null, 1, 4, 1, 5];
    expect(FIELD_CALCS.map((how) => [how, calcValues(values, how)])).toEqual([
      ["lastNotNull", 5],
      ["firstNotNull", 3],
      ["mean", 2.8],
      ["median", 3],
      ["p95", 4.8],
      ["max", 5],
      ["min", 1],
      ["sum", 14],
      ["count", 5],
      ["delta", 2],
      ["range", 4],
    ]);
    expect(calcValues([], "mean")).toBeNull();
    expect(calcValues([null], "count")).toBe(0);
  });
});

describe("each transformation", () => {
  it("reduce: one row for each series, with its labels and its calculations", () => {
    const [table] = transformFrames(framesOfAnswer(SERIES), [{ id: "reduce", options: { calcs: ["lastNotNull", "max", "mean"], labels: true } }]);
    expect(table?.fields.map((field) => field.name)).toEqual(["Field", "rpc_method", "service", "Last", "Max", "Mean"]);
    expect(column(table, "rpc_method")).toEqual(["cart.add", "cart.read"]);
    expect(column(table, "Last")).toEqual([6, 30]);
    expect(column(table, "Mean")).toEqual([4, 20]);
  });

  it("filterByValue: keeps or drops the rows of the conditions, with any or all", () => {
    const include = applyTransformation([CALLS], {
      id: "filterByValue",
      options: { type: "include", match: "all", conditions: [{ field: "Route", op: "equal", value: "a" }, { field: "Time taken", op: "greater", value: 15 }] },
    });
    expect(column(include[0], "Time taken")).toEqual([30]);
    const any = applyTransformation([CALLS], {
      id: "filterByValue",
      options: { type: "include", match: "any", conditions: [{ field: "Status", op: "equal", value: "error" }, { field: "Time taken", op: "isNull" }] },
    });
    expect(column(any[0], "Route")).toEqual(["b", "a"]);
    const exclude = applyTransformation([CALLS], { id: "filterByValue", options: { type: "exclude", match: "any", conditions: [{ field: "Route", op: "regex", value: "^[ab]$" }] } });
    expect(column(exclude[0], "Route")).toEqual(["c"]);
    // A regular expression that does not compile agrees with no row.
    expect(column(applyTransformation([CALLS], { id: "filterByValue", options: { type: "include", match: "any", conditions: [{ field: "Route", op: "regex", value: "(" }] } })[0], "Route")).toEqual([]);
  });

  it("organize: hides, renames and orders the fields", () => {
    const [frame] = applyTransformation([CALLS], { id: "organize", options: { exclude: ["Status"], rename: { "Time taken": "Duration" }, order: ["Time taken", "Route"] } });
    expect(frame?.fields.map((field) => field.name)).toEqual(["Duration", "Route"]);
    expect(column(frame, "Duration")).toEqual([10, 200, 30, 5, 40, null]);
  });

  it("groupBy: one row for each group, with the calculations of the other fields", () => {
    const [frame] = applyTransformation([CALLS], {
      id: "groupBy",
      options: { by: ["Route"], aggregate: [{ field: "Time taken", calc: "sum" }, { field: "Time taken", calc: "count" }] },
    });
    expect(frame?.fields.map((field) => field.name)).toEqual(["Route", "Time taken (total)", "Time taken (count)"]);
    expect(column(frame, "Route")).toEqual(["a", "b", "c"]);
    expect(column(frame, "Time taken (total)")).toEqual([40, 240, 5]);
    expect(column(frame, "Time taken (count)")).toEqual([2, 2, 1]);
  });

  it("join: one frame with one row for each time, outer or inner", () => {
    const [outer] = applyTransformation(framesOfAnswer(SERIES), { id: "joinByField", options: { mode: "outer" } });
    expect(outer?.fields.map((field) => field.name)).toEqual(["Time", ADD, READ]);
    expect(column(outer, "Time")).toEqual([1000, 2000, 3000]);
    expect(column(outer, READ)).toEqual([10, null, 30]);
    const [inner] = applyTransformation(framesOfAnswer(SERIES), { id: "joinByField", options: { mode: "inner" } });
    expect(column(inner, "Time")).toEqual([1000, 3000]);
  });

  it("calculateField: a field from two fields or a number, or from a calculation over the row", () => {
    const [joined] = applyTransformation(framesOfAnswer(SERIES), { id: "joinByField", options: { mode: "inner" } });
    const base = joined === undefined ? [] : [joined];
    const [total] = applyTransformation(base, { id: "calculateField", options: { mode: "row", calc: "sum", alias: "Total" } });
    expect(column(total, "Total")).toEqual([12, 36]);
    const [seconds] = applyTransformation([CALLS], { id: "calculateField", options: { mode: "binary", left: "Time taken", op: "/", right: 1000, alias: "Seconds" } });
    expect(column(seconds, "Seconds")).toEqual([0.01, 0.2, 0.03, 0.005, 0.04, null]);
    const [ratio] = applyTransformation(base, { id: "calculateField", options: { mode: "binary", left: READ, op: "/", right: ADD, replace: true } });
    expect(ratio?.fields.map((field) => field.name)).toEqual(["Time", `${READ} / ${ADD}`]);
    expect(ratio?.fields[1]?.values).toEqual([5, 5]);
    // A division by zero gives no value.
    expect(applyTransformation([CALLS], { id: "calculateField", options: { mode: "binary", left: "Time taken", op: "/", right: 0 } })[0]?.fields[3]?.values[0]).toBeNull();
  });

  it("sortBy and limit: the rows in the order of a field, empty values last, then the first rows", () => {
    const sorted = applyTransformation([CALLS], { id: "sortBy", options: { field: "Time taken", desc: true } });
    expect(column(sorted[0], "Time taken")).toEqual([200, 40, 30, 10, 5, null]);
    expect(column(applyTransformation([CALLS], { id: "sortBy", options: { field: "Time taken" } })[0], "Time taken")).toEqual([5, 10, 30, 40, 200, null]);
    expect(column(applyTransformation(sorted, { id: "limit", options: { count: 2 } })[0], "Route")).toEqual(["b", "b"]);
  });

  it("applies the steps in order, and a disabled step changes nothing", () => {
    const steps: Transformation[] = [
      { id: "reduce", options: { calcs: ["lastNotNull"] } },
      { id: "sortBy", options: { field: "Last", desc: true } },
      { id: "limit", options: { count: 1 }, disabled: true },
    ];
    expect(column(transformFrames(framesOfAnswer(SERIES), steps)[0], "Field")).toEqual([READ, ADD]);
  });

  it("gives a panel the series of its transformations, and the frames for a table", () => {
    const panel = { transformations: [{ id: "filterByValue", options: { type: "include", match: "any", conditions: [{ field: "Value", op: "greater", value: 5 }] } }] as Transformation[] };
    const { answer, frames } = transformAnswer(panel, SERIES);
    expect(frames?.length).toBe(2);
    expect(answer.kind === "series" ? answer.result.series.map((one) => one.points.length) : []).toEqual([1, 2]);
    expect(transformAnswer({}, SERIES)).toEqual({ answer: SERIES, frames: undefined });
  });
});

describe("the reader of the transformations", () => {
  it("reads each new transformation as it is", () => {
    const all = TRANSFORM_IDS.map((id) => NEW_TRANSFORM[id]);
    expect(readTransformations(all)).toEqual({ transformations: all, problems: [] });
  });

  it("skips an unknown id and options that a transformation cannot use, and tells why", () => {
    const read = readTransformations([{ id: "pivot", options: {} }, NEW_TRANSFORM.limit, "x", { id: "reduce", options: { calcs: ["nope"] } }, { id: "sortBy", options: { field: "Value" }, disabled: true }]);
    expect(read.transformations).toEqual([NEW_TRANSFORM.limit, { id: "sortBy", options: { field: "Value" }, disabled: true }]);
    expect(read.problems).toEqual([
      'transformation 1 has the id "pivot", which is not in the list',
      "transformation 3 has the id undefined, which is not in the list",
      'transformation 4 (reduce): the calculation "nope" is not in the list, so the reader skips it',
      "transformation 4 (reduce) has options that it cannot use",
    ]);
    expect(readTransformations("x").problems).toEqual(["the transformations are not a list"]);
    expect(readTransformations(undefined)).toEqual({ transformations: [], problems: [] });
  });

  it("reads the option shapes of a Grafana panel", () => {
    const read = readTransformations([
      { id: "reduce", options: { reducers: ["lastNotNull", "max"], labelsToFields: true, mode: "seriesToRows" } },
      { id: "filterByValue", options: { type: "exclude", match: "all", filters: [{ fieldName: "Value", config: { id: "lower", options: { value: 2 } } }] } },
      { id: "organize", options: { excludeByName: { Time: true, Kept: false }, renameByName: { Value: "Calls" }, indexByName: { Last: 2, Field: 0, Max: 1 } } },
      { id: "groupBy", options: { fields: { route: { operation: "groupby", aggregations: [] }, Value: { operation: "aggregate", aggregations: ["sum", "max"] }, Other: { operation: null } } } },
      { id: "joinByField", options: { byField: "Time", mode: "inner" } },
      { id: "seriesToColumns", options: { byField: "Time" } },
      { id: "calculateField", options: { mode: "binary", binary: { left: "Value", operator: "*", right: "100" }, alias: "Percent", replaceFields: true } },
      { id: "calculateField", options: { binary: { left: "A" }, reduce: { reducer: "sum", include: ["A", "B"] } } },
      { id: "sortBy", options: { fields: {}, sort: [{ field: "Max", desc: true }] } },
      { id: "limit", options: { limitField: 5 } },
      { id: "limit", options: { limitField: "7" } },
    ]);
    expect(read.problems).toEqual([]);
    expect(read.transformations).toEqual([
      { id: "reduce", options: { calcs: ["lastNotNull", "max"], labels: true } },
      { id: "filterByValue", options: { type: "exclude", match: "all", conditions: [{ field: "Value", op: "lower", value: 2 }] } },
      { id: "organize", options: { exclude: ["Time"], rename: { Value: "Calls" }, order: ["Field", "Max", "Last"] } },
      { id: "groupBy", options: { by: ["route"], aggregate: [{ field: "Value", calc: "sum" }, { field: "Value", calc: "max" }] } },
      { id: "joinByField", options: { mode: "inner", field: "Time" } },
      { id: "joinByField", options: { mode: "outer", field: "Time" } },
      { id: "calculateField", options: { mode: "binary", left: "Value", op: "*", right: 100, alias: "Percent", replace: true } },
      { id: "calculateField", options: { mode: "row", calc: "sum", fields: ["A", "B"] } },
      { id: "sortBy", options: { field: "Max", desc: true } },
      { id: "limit", options: { count: 5 } },
      { id: "limit", options: { count: 7 } },
    ]);
  });

  it("reads the short ids of a panel with the shape of this module", () => {
    const read = readTransformations([
      { id: "reduce", options: { calcs: ["last", "first", "max"] } },
      { id: "join", options: { mode: "inner", field: "Time" } },
      { id: "groupBy", options: { by: ["route"], aggregate: [{ field: "Value", calc: "last" }] } },
      { id: "calculateField", options: { mode: "row", calc: "first", alias: "Total" } },
      { id: "filterByValue", options: { type: "include", match: "any", conditions: ["gt", "gte", "lt", "lte", "eq", "ne", "null", "notNull"].map((op) => ({ field: "Value", op, value: 1 })) } },
    ]);
    expect(read.problems).toEqual([]);
    expect(read.transformations.slice(0, 4)).toEqual([
      { id: "reduce", options: { calcs: ["lastNotNull", "firstNotNull", "max"] } },
      { id: "joinByField", options: { mode: "inner", field: "Time" } },
      { id: "groupBy", options: { by: ["route"], aggregate: [{ field: "Value", calc: "lastNotNull" }] } },
      { id: "calculateField", options: { mode: "row", calc: "firstNotNull", alias: "Total" } },
    ]);
    const filter = read.transformations[4];
    expect(filter?.id === "filterByValue" && filter.options.conditions.map((c) => c.op)).toEqual(["greater", "greaterOrEqual", "lower", "lowerOrEqual", "equal", "notEqual", "isNull", "isNotNull"]);
  });

  it("does not read the reducer last of a Grafana panel as the last value that is not empty", () => {
    const read = readTransformations([{ id: "reduce", options: { reducers: ["last", "max"] } }]);
    expect(read.transformations).toEqual([{ id: "reduce", options: { calcs: ["max"] } }]);
    expect(read.problems).toHaveLength(1);
  });

  it("does not take a name of the prototype for an old id", () => {
    expect(readTransformations([{ id: "toString", options: {} }]).problems).toEqual(['transformation 1 has the id "toString", which is not in the list']);
  });

  it("a Grafana panel gives the same frames as the shapes of this module", () => {
    const grafana = readTransformations([
      { id: "organize", options: { excludeByName: { Time: true }, renameByName: { Value: "Calls" } } },
      { id: "sortBy", options: { sort: [{ field: "Calls", desc: true }] } },
      { id: "limit", options: { limitField: 1 } },
    ]);
    const own: Transformation[] = [
      { id: "organize", options: { exclude: ["Time"], rename: { Value: "Calls" }, order: [] } },
      { id: "sortBy", options: { field: "Calls", desc: true } },
      { id: "limit", options: { count: 1 } },
    ];
    expect(grafana.problems).toEqual([]);
    expect(transformFrames(framesOfAnswer(SERIES), grafana.transformations)).toEqual(transformFrames(framesOfAnswer(SERIES), own));
  });

  it("reports each part of a Grafana panel that it cannot use", () => {
    const read = readTransformations([
      { id: "reduce", options: { reducers: ["mean", "stdDev"], mode: "seriesToRows" } },
      { id: "reduce", options: { reducers: ["mean"], mode: "reduceFields" } },
      { id: "organize", options: { excludeByName: { Time: "yes" }, indexByName: { Value: "first" } } },
      { id: "sortBy", options: { sort: [{ field: "A" }, { field: "B", desc: true }] } },
      { id: "joinByField", options: { mode: "outerTabular" } },
      { id: "calculateField", options: { mode: "unary" } },
      { id: "limit", options: { limitField: "$rows" } },
    ]);
    expect(read.transformations).toEqual([
      { id: "reduce", options: { calcs: ["mean"] } },
      { id: "organize", options: { exclude: [], rename: {}, order: [] } },
      { id: "sortBy", options: { field: "A" } },
      { id: "joinByField", options: { mode: "outer" } },
    ]);
    expect(read.problems).toEqual([
      'transformation 1 (reduce): the calculation "stdDev" is not in the list, so the reader skips it',
      'transformation 2 (reduce): the mode "reduceFields" is not supported, only "seriesToRows"',
      "transformation 2 (reduce) has options that it cannot use",
      'transformation 3 (organize): the value of "Time" in excludeByName is not true or false, so the reader skips it',
      'transformation 3 (organize): the index of "Value" in indexByName is not a number, so the reader skips it',
      "transformation 4 (sortBy): the panel sorts by 2 fields, and the reader keeps only the first",
      'transformation 5 (joinByField): the mode "outerTabular" is not supported, so the reader uses "outer"',
      'transformation 6 (calculateField): the mode "unary" is not supported, only "binary" and "reduceRow"',
      "transformation 6 (calculateField) has options that it cannot use",
      'transformation 7 (limit): the count "$rows" is not a number',
      "transformation 7 (limit) has options that it cannot use",
    ]);
  });
});

/** A generator of a table frame: a text field, a number field with gaps, and a second number field */
const frameArb: fc.Arbitrary<PanelFrame> = fc.integer({ min: 0, max: 30 }).chain((rows) =>
  fc.record({
    name: fc.constant("T"),
    fields: fc
      .tuple(
        fc.array(fc.constantFrom("a", "b", "c", null), { minLength: rows, maxLength: rows }),
        fc.array(fc.option(fc.integer({ min: -1000, max: 1000 }), { nil: null }), { minLength: rows, maxLength: rows }),
        fc.array(fc.integer({ min: 0, max: 100 }), { minLength: rows, maxLength: rows }),
      )
      .map(([keys, values, others]): FrameField[] => [
        { name: "Key", type: "string", values: keys },
        { name: "Value", type: "number", values },
        { name: "Other", type: "number", values: others },
      ]),
  }),
);

/** A generator of series frames on a shared grid of times, with gaps */
const seriesFramesArb: fc.Arbitrary<PanelFrame[]> = fc.array(
  fc.array(fc.tuple(fc.integer({ min: 0, max: 20 }), fc.integer({ min: -50, max: 50 })), { maxLength: 12 }).map((pairs) => {
    const byTime = new Map(pairs.map(([t, v]) => [t * 1000, v]));
    const times = [...byTime.keys()].sort((a, b) => a - b);
    return times.map((t) => ({ timeMs: t, value: byTime.get(t) ?? 0 }));
  }),
  { minLength: 1, maxLength: 4 },
).map((list) => seriesToFrames(list.map((points, i) => ({ labels: { service: `s${i}` }, points }))));

const sumOf = (values: readonly unknown[]): number => values.reduce<number>((sum, value) => sum + (typeof value === "number" ? value : 0), 0);

describe.each(SEEDS)("the properties of the transformations, seed %i", (seed) => {
  const runs = { seed, numRuns: 200 };

  it("reduce gives one row for each frame, and its sum is the sum of the values of each frame", () => {
    fc.assert(
      fc.property(seriesFramesArb, (frames) => {
        const [table] = applyTransformation(frames, { id: "reduce", options: { calcs: ["sum", "count"] } });
        const sums = column(table, "Total");
        return (
          rowCount(table ?? { name: "", fields: [] }) === frames.length &&
          frames.every((frame, i) => (frame.fields[1]?.values.length === 0 ? sums[i] === null : sums[i] === sumOf(frame.fields[1]?.values ?? []))) &&
          sumOf(column(table, "Count")) === frames.reduce((n, frame) => n + (frame.fields[1]?.values.length ?? 0), 0)
        );
      }),
      runs,
    );
  });

  it("an include filter and the exclude filter of the same conditions split the rows", () => {
    fc.assert(
      fc.property(frameArb, fc.integer({ min: -1000, max: 1000 }), fc.constantFrom("greater", "lowerOrEqual", "equal", "isNull"), (frame, at, op) => {
        const conditions = [{ field: "Value", op, value: at }];
        const kept = rowCount(applyTransformation([frame], { id: "filterByValue", options: { type: "include", match: "any", conditions } })[0] ?? frame);
        const dropped = rowCount(applyTransformation([frame], { id: "filterByValue", options: { type: "exclude", match: "any", conditions } })[0] ?? frame);
        return kept + dropped === rowCount(frame);
      }),
      runs,
    );
  });

  it("organize keeps the values of each kept field, and a rename gives the new name", () => {
    fc.assert(
      fc.property(frameArb, fc.subarray(["Key", "Value", "Other"]), fc.shuffledSubarray(["Key", "Value", "Other"]), (frame, exclude, order) => {
        const [out] = applyTransformation([frame], { id: "organize", options: { exclude, rename: { Other: "Renamed" }, order } });
        const names = out?.fields.map((f) => f.name) ?? [];
        const kept = ["Key", "Value", "Other"].filter((name) => !exclude.includes(name));
        const renamed = kept.map((name) => (name === "Other" ? "Renamed" : name));
        const valuesKept = kept.every((name) => JSON.stringify(column(out, name === "Other" ? "Renamed" : name)) === JSON.stringify(column(frame, name)));
        const ordered = order.filter((name) => kept.includes(name)).every((name, i) => names[i] === (name === "Other" ? "Renamed" : name));
        return names.length === kept.length && [...names].sort().join() === [...renamed].sort().join() && valuesKept && ordered;
      }),
      runs,
    );
  });

  it("a group by with a total keeps the total of the field, and each group is one row", () => {
    fc.assert(
      fc.property(frameArb, (frame) => {
        const [grouped] = applyTransformation([frame], { id: "groupBy", options: { by: ["Key"], aggregate: [{ field: "Other", calc: "sum" }, { field: "Other", calc: "count" }] } });
        const keys = new Set(frame.fields[0]?.values.map((value) => JSON.stringify(value)));
        return (
          sumOf(column(grouped, "Other (total)")) === (calcValues(frame.fields[2]?.values ?? [], "sum") ?? 0) &&
          sumOf(column(grouped, "Other (count)")) === rowCount(frame) &&
          rowCount(grouped ?? frame) === keys.size
        );
      }),
      runs,
    );
  });

  it("an outer join has each time of each frame once, and an inner join has only the times of all frames", () => {
    fc.assert(
      fc.property(seriesFramesArb, (frames) => {
        const timesOf = (frame: PanelFrame): number[] => (frame.fields[0]?.values ?? []).filter((t): t is number => typeof t === "number");
        const all = new Set(frames.flatMap(timesOf));
        const shared = [...all].filter((t) => frames.every((frame) => timesOf(frame).includes(t)));
        const [outer] = applyTransformation(frames, { id: "joinByField", options: { mode: "outer" } });
        const [inner] = applyTransformation(frames, { id: "joinByField", options: { mode: "inner" } });
        const outerTimes = column(outer, "Time");
        const sorted = outerTimes.every((t, i) => i === 0 || (outerTimes[i - 1] as number) < (t as number));
        if (frames.length === 1) return JSON.stringify(outer) === JSON.stringify(frames[0]);
        return sorted && outerTimes.length === all.size && JSON.stringify(column(inner, "Time")) === JSON.stringify([...shared].sort((a, b) => a - b)) && (outer?.fields.length ?? 0) === frames.length + 1;
      }),
      runs,
    );
  });

  it("a row sum is the sum of the number fields of each row, and a binary plus of a field and 0 is the field", () => {
    fc.assert(
      fc.property(frameArb, (frame) => {
        const [summed] = applyTransformation([frame], { id: "calculateField", options: { mode: "row", calc: "sum", alias: "S" } });
        const [same] = applyTransformation([frame], { id: "calculateField", options: { mode: "binary", left: "Other", op: "+", right: 0, alias: "P" } });
        const values = frame.fields[1]?.values ?? [];
        const others = frame.fields[2]?.values ?? [];
        const rowsOk = column(summed, "S").every((s, row) => s === (typeof values[row] === "number" ? (values[row] as number) : 0) + (others[row] as number));
        return rowsOk && JSON.stringify(column(same, "P")) === JSON.stringify(others);
      }),
      runs,
    );
  });

  it("a sort keeps each row, and the numbers come in order with the empty values last", () => {
    fc.assert(
      fc.property(frameArb, fc.boolean(), (frame, desc) => {
        const [sorted] = applyTransformation([frame], { id: "sortBy", options: { field: "Value", desc } });
        const values = column(sorted, "Value") as (number | null)[];
        const numbers = values.filter((value): value is number => value !== null);
        const ordered = numbers.every((value, index) => index === 0 || (desc ? (numbers[index - 1] as number) >= value : (numbers[index - 1] as number) <= value));
        const nullsLast = values.slice(numbers.length).every((value) => value === null);
        const same = JSON.stringify([...(frame.fields[1]?.values ?? [])].map(String).sort()) === JSON.stringify(values.map(String).sort());
        return ordered && nullsLast && same;
      }),
      runs,
    );
  });

  it("a limit gives the first rows of each frame, at most its count", () => {
    fc.assert(
      fc.property(frameArb, fc.integer({ min: 0, max: 40 }), (frame, count) => {
        const [out] = applyTransformation([frame], { id: "limit", options: { count } });
        const n = Math.min(count, rowCount(frame));
        return rowCount(out ?? frame) === n && JSON.stringify(column(out, "Value")) === JSON.stringify(column(frame, "Value").slice(0, n));
      }),
      runs,
    );
  });

  it("organize with no options and a disabled step give the same frames", () => {
    fc.assert(
      fc.property(frameArb, (frame) => {
        const same = applyTransformation([frame], { id: "organize", options: { exclude: [], rename: {}, order: [] } });
        const off = applyTransformation([frame], { id: "limit", options: { count: 1 }, disabled: true });
        return JSON.stringify(same) === JSON.stringify([frame]) && JSON.stringify(off) === JSON.stringify([frame]);
      }),
      runs,
    );
  });

  it("a transformation does not change its input", () => {
    fc.assert(
      fc.property(frameArb, fc.constantFrom(...TRANSFORM_IDS), (frame, id) => {
        const before = JSON.stringify(frame);
        transformFrames([frame, frame], [NEW_TRANSFORM[id]]);
        return JSON.stringify(frame) === before;
      }),
      runs,
    );
  });
});
