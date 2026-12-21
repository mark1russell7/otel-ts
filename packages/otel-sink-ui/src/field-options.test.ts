/**
 * The tests of the field options of a panel: the units of `@mark1russell7/quantity` and their decimals, the
 * thresholds, the value mappings, the overrides, the reader of the field config with the options of the first
 * dashboards, the legend and the tooltip, and properties of each of them on generated values.
 */
import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_LEGEND,
  DEFAULT_TOOLTIP,
  displayValue,
  fieldConfigOf,
  formatPanelUnit,
  legendOf,
  levelOfColor,
  mappingFor,
  NEW_THRESHOLDS,
  optionsFor,
  PANEL_UNITS,
  readFieldOptions,
  readThresholds,
  thresholdStep,
  tooltipOf,
  tooltipOrder,
  type FieldConfig,
  type Thresholds,
  type ValueMapping,
} from "./field-options.ts";

/** The seeds of the properties: `SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["SEED"], [seedOf("otel-sink-ui field options") | 0]);

describe("the units of a panel", () => {
  it("writes times, data sizes, percents and rates with @mark1russell7/quantity and the unit ids of Grafana", () => {
    expect(formatPanelUnit(0.25, "s")).toBe("250 ms");
    expect(formatPanelUnit(90, "s")).toBe("1 min 30 s");
    expect(formatPanelUnit(3.5, "ms")).toBe("3.5 ms");
    expect(formatPanelUnit(1500, "µs")).toBe("1.5 ms");
    expect(formatPanelUnit(750, "ns")).toBe("750 ns");
    expect(formatPanelUnit(2, "m")).toBe("2 min");
    expect(formatPanelUnit(2048, "bytes")).toBe("2 KiB");
    expect(formatPanelUnit(2000, "decbytes")).toBe("2 kB");
    expect(formatPanelUnit(3, "kbytes")).toBe("3 KiB");
    expect(formatPanelUnit(1_500_000, "decbits")).toBe("1.5 Mbit");
    expect(formatPanelUnit(0.125, "percentunit")).toBe("12.5%");
    expect(formatPanelUnit(12.5, "percent")).toBe("12.5%");
    expect(formatPanelUnit(3.5, "reqps")).toBe("3.5 req/s");
    expect(formatPanelUnit(1_234_567, "short")).toBe("1.2M");
    expect(formatPanelUnit(1_234_567, undefined)).toBe("1.2M");
    expect(formatPanelUnit(-0.5, "s")).toBe("-500 ms");
    expect(formatPanelUnit(-0, "none")).toBe("0");
    expect(formatPanelUnit(-0.0001, "none", 2)).toBe("0.00");
    expect(formatPanelUnit(-0.25, "percentunit")).toBe("-25%");
  });

  it("gives no text for a unit of Grafana that is not in the list, so the draw writes the text of Grafana", () => {
    expect(formatPanelUnit(7, "currencyUSD")).toBeUndefined();
  });

  it("writes the decimals of the field on each unit", () => {
    expect(formatPanelUnit(0.25, "s", 2)).toBe("250.00 ms");
    expect(formatPanelUnit(1.23456, "none", 1)).toBe("1.2");
    expect(formatPanelUnit(0.5, "percentunit", 0)).toBe("50%");
    expect(formatPanelUnit(2_500_000, "short", 2)).toBe("2.50M");
  });

  it("has unique ids", () => {
    expect(new Set(PANEL_UNITS.map((unit) => unit.id)).size).toBe(PANEL_UNITS.length);
  });
});

describe("thresholds, value mappings and overrides", () => {
  const thresholds: Thresholds = { mode: "absolute", steps: [{ value: null, color: "green" }, { value: 50, color: "yellow" }, { value: 80, color: "red" }] };

  it("gives the step of a value, in absolute values and in percent of the min to the max", () => {
    expect([0, 50, 79, 80, 1000].map((value) => thresholdStep(value, thresholds)?.color)).toEqual(["green", "yellow", "yellow", "red", "red"]);
    const percent: Thresholds = { ...thresholds, mode: "percentage" };
    expect(thresholdStep(0.9, percent, 0, 1)?.color).toBe("red");
    expect(thresholdStep(0.6, percent, 0, 1)?.color).toBe("yellow");
    expect(thresholdStep(5, NEW_THRESHOLDS)?.color).toBe("green");
  });

  it("reads the thresholds of Grafana and the thresholds of the first dashboards, in the order of their values", () => {
    expect(readThresholds({ mode: "absolute", steps: [{ value: 80, color: "red" }, { value: null, color: "green" }] })).toEqual({ mode: "absolute", steps: [{ value: null, color: "green" }, { value: 80, color: "red" }] });
    expect(readThresholds([{ value: 90, level: "bad" }, { value: 70, level: "warn" }])).toEqual({ mode: "absolute", steps: [{ value: null, color: "green" }, { value: 70, color: "orange" }, { value: 90, color: "red" }] });
    expect(readThresholds({ mode: "percentage", steps: [{ value: 10, color: "blue" }] })).toEqual({ mode: "percentage", steps: [{ value: null, color: "blue" }] });
    expect(readThresholds({ steps: [] })).toBeUndefined();
    expect(readThresholds("x")).toBeUndefined();
  });

  it("gives the first value mapping that agrees: a value, a range, a regular expression or a special value", () => {
    const mappings: ValueMapping[] = [
      { type: "value", options: { "1": { text: "Up", color: "green" } } },
      { type: "range", options: { from: 2, to: 10, result: { text: "Some" } } },
      { type: "regex", options: { pattern: "^err", result: { text: "Failed", color: "red" } } },
      { type: "special", options: { match: "null", result: { text: "Gone" } } },
      { type: "regex", options: { pattern: "(", result: { text: "never" } } },
    ];
    expect(mappingFor(1, mappings)?.text).toBe("Up");
    expect(mappingFor(5, mappings)?.text).toBe("Some");
    expect(mappingFor("error: x", mappings)?.text).toBe("Failed");
    expect(mappingFor(null, mappings)?.text).toBe("Gone");
    expect(mappingFor(11, mappings)).toBeUndefined();
    expect(mappingFor(true, [{ type: "special", options: { match: "true", result: { text: "Yes" } } }])?.text).toBe("Yes");
    expect(mappingFor(Number.NaN, [{ type: "special", options: { match: "null+nan", result: { text: "Nothing" } } }])?.text).toBe("Nothing");
  });

  it("writes a value with its mapping, its unit and the color and the word of its thresholds", () => {
    const options = {
      unit: "ms",
      decimals: 0,
      thresholds: { mode: "absolute" as const, steps: [{ value: null, color: "green" }, { value: 100, color: "red" }] },
      mappings: [{ type: "value" as const, options: { "0": { text: "Idle" } } }],
    };
    expect(displayValue(250, options)).toEqual({ text: "250 ms", color: "red", level: "bad", mapped: false });
    expect(displayValue(20, options)).toEqual({ text: "20 ms", color: "green", level: "ok", mapped: false });
    expect(displayValue(0, options)).toEqual({ text: "Idle", color: "green", level: "ok", mapped: true });
    expect(displayValue(null, { noValue: "Nothing" })).toEqual({ text: "Nothing", color: undefined, level: undefined, mapped: false });
    expect(displayValue(3, { color: { mode: "fixed", fixedColor: "blue" } })).toMatchObject({ color: "blue", level: undefined });
    expect(displayValue(3, { unit: "currencyUSD" }, (value, unit) => `${unit} ${value}`).text).toBe("currencyUSD 3");
  });

  it("gives the word of a color: OK, Warning or Bad", () => {
    expect(["green", "dark-green", "orange", "yellow", "semi-dark-red", "blue", undefined].map(levelOfColor)).toEqual(["ok", "ok", "warn", "warn", "bad", undefined, undefined]);
  });

  it("applies the overrides in order to the fields of their matchers", () => {
    const config: FieldConfig = {
      defaults: { unit: "ms", decimals: 1 },
      overrides: [
        { matcher: { id: "byName", options: "checkout" }, properties: [{ id: "unit", value: "s" }] },
        { matcher: { id: "byRegexp", options: "^check" }, properties: [{ id: "displayName", value: "Checkout" }] },
        { matcher: { id: "byType", options: "string" }, properties: [{ id: "noValue", value: "-" }] },
        { matcher: { id: "byRegexp", options: "(" }, properties: [{ id: "unit", value: "never" }] },
      ],
    };
    expect(optionsFor(config, { name: "Value", type: "number", labels: { service: "checkout" } })).toEqual({ unit: "s", decimals: 1, displayName: "Checkout" });
    expect(optionsFor(config, { name: "Value", type: "number", labels: { service: "cart" } })).toEqual({ unit: "ms", decimals: 1 });
    expect(optionsFor(config, { name: "Route", type: "string" })).toEqual({ unit: "ms", decimals: 1, noValue: "-" });
  });

  it("reads the field config of Grafana, and the options of the first dashboards as its defaults", () => {
    const config = fieldConfigOf({
      options: { unit: "s", min: 0, max: 2, thresholds: [{ value: 1, level: "bad" }], mappings: [{ value: 0, text: "Idle", level: "ok" }] },
      fieldConfig: {
        defaults: { unit: "ms", decimals: 40, color: { mode: "fixed", fixedColor: "purple" }, displayName: "" },
        overrides: [
          { matcher: { id: "byName", options: "a" }, properties: [{ id: "unit", value: "bytes" }, { id: "nope", value: 1 }, { id: "min", value: "x" }] },
          { matcher: { id: "byNothing", options: "a" }, properties: [] },
        ],
      },
    });
    expect(config).toEqual({
      defaults: {
        unit: "ms",
        decimals: 10,
        min: 0,
        max: 2,
        color: { mode: "fixed", fixedColor: "purple" },
        thresholds: { mode: "absolute", steps: [{ value: null, color: "green" }, { value: 1, color: "red" }] },
        mappings: [{ type: "value", options: { "0": { text: "Idle", color: "green" } } }],
      },
      overrides: [{ matcher: { id: "byName", options: "a" }, properties: [{ id: "unit", value: "bytes" }] }],
    });
    expect(fieldConfigOf({ options: {} })).toEqual({ defaults: {}, overrides: [] });
  });
});

describe("the legend and the tooltip", () => {
  it("reads the legend and the tooltip of Grafana, with the default of each missing option", () => {
    expect(legendOf({})).toEqual(DEFAULT_LEGEND);
    expect(legendOf({ legend: { displayMode: "table", placement: "right", calcs: ["mean", "max", "nope"] } })).toEqual({ showLegend: true, displayMode: "table", placement: "right", calcs: ["mean", "max"] });
    expect(legendOf({ legend: { displayMode: "hidden" } }).showLegend).toBe(false);
    expect(legendOf({ legend: { showLegend: false } }).showLegend).toBe(false);
    expect(tooltipOf({})).toEqual(DEFAULT_TOOLTIP);
    expect(tooltipOf({ tooltip: { mode: "multi", sort: "desc" } })).toEqual({ mode: "multi", sort: "desc" });
    expect(tooltipOf({ tooltip: { mode: "x", sort: 3 } })).toEqual(DEFAULT_TOOLTIP);
  });

  it("puts the rows of a tooltip in the order of their values, with no value last", () => {
    const rows = [{ value: 2 }, { value: undefined }, { value: 9 }, { value: 1 }];
    expect(tooltipOrder(rows, "desc").map((r) => r.value)).toEqual([9, 2, 1, undefined]);
    expect(tooltipOrder(rows, "asc").map((r) => r.value)).toEqual([1, 2, 9, undefined]);
    expect(tooltipOrder(rows, "none")).toEqual(rows);
  });
});

const stepsArb: fc.Arbitrary<Thresholds> = fc
  .record({
    mode: fc.constantFrom("absolute" as const, "percentage" as const),
    values: fc.uniqueArray(fc.integer({ min: -100, max: 200 }), { maxLength: 5 }),
    colors: fc.array(fc.constantFrom("green", "orange", "red", "blue", "#ff0000"), { minLength: 6, maxLength: 6 }),
  })
  .map(({ mode, values, colors }) => ({ mode, steps: [{ value: null, color: colors[0] ?? "green" }, ...[...values].sort((a, b) => a - b).map((value, i) => ({ value, color: colors[i + 1] ?? "red" }))] }));

describe.each(SEEDS)("the properties of the field options, seed %i", (seed) => {
  const runs = { seed, numRuns: 200 };

  it("a unit of the list writes each finite number, with the decimals when they are given", () => {
    fc.assert(
      fc.property(fc.constantFrom(...PANEL_UNITS.map((u) => u.id)), fc.double({ min: -1e12, max: 1e12, noNaN: true }), fc.option(fc.integer({ min: 0, max: 4 }), { nil: undefined }), (unit, value, decimals) => {
        const text = formatPanelUnit(value, unit, decimals);
        // A negative number has a minus sign, except when its text rounds to zero. Another number has no minus sign.
        if (typeof text !== "string" || text.length === 0) return false;
        return value < 0 ? text.startsWith("-") || /^0(\.0*)?(\D|$)/.test(text) : !text.startsWith("-");
      }),
      runs,
    );
  });

  it("the step of a value is the last step at or under it, and a larger value never has an earlier step", () => {
    fc.assert(
      fc.property(stepsArb, fc.integer({ min: -200, max: 300 }), fc.integer({ min: 0, max: 100 }), (thresholds, value, more) => {
        const index = (v: number): number => thresholds.steps.indexOf(thresholdStep(v, thresholds, -200, 300) ?? (undefined as never));
        const at = index(value);
        const step = thresholds.steps[at];
        const scaled = thresholds.mode === "percentage" ? ((value + 200) / 500) * 100 : value;
        const next = thresholds.steps[at + 1];
        return at >= 0 && (step?.value === null || scaled >= (step?.value ?? 0)) && (next === undefined || scaled < (next.value ?? 0)) && index(value + more) >= at;
      }),
      runs,
    );
  });

  it("the thresholds read back as they are, and a read is in the order of the values", () => {
    fc.assert(
      fc.property(stepsArb, (thresholds) => {
        const shuffled = { mode: thresholds.mode, steps: [...thresholds.steps].reverse() };
        return JSON.stringify(readThresholds(thresholds)) === JSON.stringify(thresholds) && JSON.stringify(readThresholds(shuffled)) === JSON.stringify(thresholds);
      }),
      runs,
    );
  });

  it("an override that agrees with no field changes nothing, and the last override that agrees wins", () => {
    fc.assert(
      fc.property(fc.constantFrom(...PANEL_UNITS.map((u) => u.id)), fc.constantFrom(...PANEL_UNITS.map((u) => u.id)), fc.constantFrom(...PANEL_UNITS.map((u) => u.id)), (base, first, last) => {
        const field = { name: "Value", type: "number" as const, labels: { service: "a" } };
        const none: FieldConfig = { defaults: { unit: base }, overrides: [{ matcher: { id: "byName", options: "b" }, properties: [{ id: "unit", value: first }] }] };
        const both: FieldConfig = {
          defaults: { unit: base },
          overrides: [
            { matcher: { id: "byName", options: "a" }, properties: [{ id: "unit", value: first }] },
            { matcher: { id: "byType", options: "number" }, properties: [{ id: "unit", value: last }] },
          ],
        };
        return optionsFor(none, field).unit === base && optionsFor(both, field).unit === last;
      }),
      runs,
    );
  });

  it("the options of a field read back as they are", () => {
    fc.assert(
      fc.property(
        fc.record(
          {
            unit: fc.constantFrom(...PANEL_UNITS.map((u) => u.id)),
            decimals: fc.integer({ min: 0, max: 10 }),
            min: fc.integer({ min: -100, max: 0 }),
            max: fc.integer({ min: 1, max: 100 }),
            displayName: fc.string({ minLength: 1, maxLength: 8 }),
            noValue: fc.string({ minLength: 1, maxLength: 8 }),
            color: fc.record({ mode: fc.constantFrom("fixed" as const, "thresholds" as const, "palette-classic" as const), fixedColor: fc.constantFrom("red", "#00ff00") }),
            thresholds: stepsArb,
          },
          { requiredKeys: [] },
        ),
        (options) => JSON.stringify(readFieldOptions(options)) === JSON.stringify(Object.fromEntries(["unit", "decimals", "min", "max", "displayName", "noValue", "color", "thresholds"].flatMap((k) => (k in options ? [[k, (options as Record<string, unknown>)[k]]] : []))))
      ),
      runs,
    );
  });

  it("a value mapping of a value always wins over the unit, and its text is the text of the mapping", () => {
    fc.assert(
      fc.property(fc.integer({ min: -1000, max: 1000 }), fc.string({ minLength: 1, maxLength: 10 }), (value, text) => {
        const shown = displayValue(value, { unit: "ms", mappings: [{ type: "value", options: { [String(value)]: { text } } }] });
        return shown.text === text && shown.mapped;
      }),
      runs,
    );
  });
});
