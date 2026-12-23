/**
 * The tests of the entry `./query-check`: the filter of a list of traces that a TraceQL query gives, and the size of the
 * entry. The checks of the three languages have their tests in `panel-query.test.ts`.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import { build } from "esbuild";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { checkQuery, traceFilter, type TraceConditions } from "./query-check.ts";

/** The seeds of the properties: `SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["SEED"], [seedOf("otel-sink-ui query check") | 0]);

/** This function gives the problems of a query, or an empty list when the query is a filter. */
const problemsOf = (text: string): readonly { readonly at: number; readonly message: string }[] => {
  const read = traceFilter(text);
  return "problems" in read ? read.problems : [];
};

describe("the filter of a list of traces", () => {
  it("reads the service, the span name, a least duration and the status error", () => {
    expect(traceFilter('{ resource.service.name = "api" && duration > 500ms && status = error && name = "GET /items" }')).toEqual({
      filter: { service: "api", minMs: 500, failed: true, name: "GET /items" },
    });
    expect(traceFilter("{ span:duration >= 1.5s }")).toEqual({ filter: { minMs: 1500 } });
    expect(traceFilter("{ duration > 1500us }")).toEqual({ filter: { minMs: 2 } });
    expect(traceFilter('{ .service.name = "$service" }')).toEqual({ filter: { service: "$service" } });
    expect(traceFilter("  { }  ")).toEqual({ filter: {} });
    expect(traceFilter("{}")).toEqual({ filter: {} });
  });

  it("reads the operators and the brackets in a string as text", () => {
    expect(traceFilter('{ name = "a && b" && status = error }')).toEqual({ filter: { name: "a && b", failed: true } });
    expect(traceFilter('{ name = "a || {b}" }')).toEqual({ filter: { name: "a || {b}" } });
    expect(traceFilter(String.raw`{ name = "say \"hi\"" }`)).toEqual({ filter: { name: 'say "hi"' } });
  });

  it("gives a problem with its position for each form that a filter does not have", () => {
    expect(problemsOf("{ span.http.status_code = 500 && status = error }")).toEqual([
      { at: 2, message: 'A filter of traces does not have the condition "span.http.status_code = 500". It has the service, the span name, a least duration and status = error.' },
    ]);
    expect(problemsOf("{ status = error && duration > fast }")).toEqual([{ at: 20, message: 'The duration "fast" is not a number and a unit, for example 500ms.' }]);
    expect(problemsOf("{ status = ok }")[0]?.message).toContain("Use = with a quoted text, status = error or duration > 500ms.");
    expect(problemsOf("{ constructor = error }")[0]?.message).toContain("does not have the condition");
    expect(problemsOf('{ name = "a" || name = "b" }')).toEqual([{ at: 13, message: "A filter of traces has only conditions joined by &&. It does not take || or a pipe." }]);
    expect(problemsOf('{ name = "a" } >> { name = "b" }')).toEqual([{ at: 0, message: "A filter of traces is one span set in braces, for example { duration > 500ms }." }]);
    expect(problemsOf(" duration > 500ms")[0]).toEqual({ at: 1, message: "A filter of traces is one span set in braces, for example { duration > 500ms }." });
    expect(problemsOf("")[0]?.message).toContain("one span set in braces");
    expect(problemsOf('{ name = "a" ')).toEqual([{ at: 0, message: "The bracket { at 1 does not close." }]);
  });
});

describe.each(SEEDS)("the properties of the filter, seed %i", (seed) => {
  const conditions = fc.record(
    { service: fc.string({ maxLength: 12 }), name: fc.string({ maxLength: 12 }), failed: fc.constant(true), minMs: fc.integer({ min: 0, max: 1e9 }) },
    { requiredKeys: [] },
  );
  const quoted = (text: string): string => `"${text.replace(/["\\]/g, String.raw`\$&`)}"`;
  const print = (filter: TraceConditions): string =>
    `{ ${[
      filter.service === undefined ? "" : `resource.service.name = ${quoted(filter.service)}`,
      filter.name === undefined ? "" : `name = ${quoted(filter.name)}`,
      filter.failed === true ? "status = error" : "",
      filter.minMs === undefined ? "" : `duration >= ${filter.minMs}ms`,
    ]
      .filter((part) => part !== "")
      .join(" && ")} }`;

  it("the read of the text of a filter gives the filter again", () => {
    fc.assert(
      fc.property(conditions, (filter) => {
        expect(traceFilter(print(filter))).toEqual({ filter });
      }),
      { seed, numRuns: 300 },
    );
  });

  it("each problem has a position in the query, and a filter has no problem in the check", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 30 }), (text) => {
        const read = traceFilter(text);
        if ("problems" in read) expect(read.problems.every((p) => Number.isInteger(p.at) && p.at >= 0 && p.at <= text.length)).toBe(true);
        else expect(checkQuery("traceql", text)).toEqual([]);
      }),
      { seed, numRuns: 300 },
    );
  });
});

describe("the size of the entry", () => {
  it("has one module and no import, and it stays below 8 KB", async () => {
    const source = join(dirname(fileURLToPath(import.meta.url)), "query-check.ts");
    const { metafile, outputFiles } = await build({ entryPoints: [source], bundle: true, write: false, metafile: true, minify: true, packages: "external", format: "esm", logLevel: "silent" });
    expect(Object.keys(metafile.inputs)).toHaveLength(1);
    expect(Object.values(metafile.inputs).flatMap((input) => input.imports)).toEqual([]);
    expect(outputFiles[0]?.contents.length ?? Number.POSITIVE_INFINITY).toBeLessThan(8000);
  });
});
