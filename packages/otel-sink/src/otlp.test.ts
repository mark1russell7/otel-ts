import { describe, expect, it } from "vitest";
import { pointRows, valueOf } from "./otlp.ts";

/** The three numbers with no form in JSON, as the JSON exporters 0.303 write them, and null, as the exporters before write them. */
const NOT_FINITE = ["NaN", "Infinity", "-Infinity", null] as const;

/** This function gives the rows of one metric of OTLP JSON. The body goes through JSON, as the body of a request does. */
const rowsOf = (metric: object): ReturnType<typeof pointRows> =>
  pointRows(JSON.parse(JSON.stringify({ resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: "m", ...metric }] }] }] })) as Parameters<typeof pointRows>[0]);

/** This function gives the value of an attribute whose double has the given form in JSON. */
const attributeOf = (doubleValue: number | string | null): unknown => valueOf(JSON.parse(JSON.stringify({ doubleValue })) as Parameters<typeof valueOf>[0]);

describe("a number that is not finite in OTLP JSON", () => {
  it.each(NOT_FINITE)("is null in a gauge, for %s", (asDouble) => {
    expect(rowsOf({ gauge: { dataPoints: [{ timeUnixNano: "1000000", asDouble }] } }).map((row) => row.value)).toEqual([null]);
  });

  it.each(NOT_FINITE)("is null in the sum of a histogram, for %s", (sum) => {
    const rows = rowsOf({ histogram: { dataPoints: [{ timeUnixNano: "1000000", count: 1, sum, explicitBounds: [1], bucketCounts: [0, 1] }] } });
    expect(rows.map((row) => [row.value, row.histogram])).toEqual([[null, '{"count":1,"explicitBounds":[1],"bucketCounts":[0,1]}']]);
  });

  it.each(NOT_FINITE)("is null in an attribute, for %s", (doubleValue) => {
    expect(attributeOf(doubleValue)).toBeNull();
  });

  it("does not change a finite number, also in its string form", () => {
    expect([1.5, "-2.5", 0].map(attributeOf)).toEqual([1.5, -2.5, 0]);
  });
});
