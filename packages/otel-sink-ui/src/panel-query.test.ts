/**
 * The tests of the checks of the query of a panel: PromQL, LogQL and TraceQL, each problem with its position, and the
 * example queries of each language. A property shows that a quote or a bracket in a string is text.
 */
import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { checkQuery, QUERY_LANGS, QUERY_SNIPPETS, type QueryLang } from "./panel-query.ts";
import { sampleDashboard } from "./sample-dashboard.ts";

/** The seeds of the properties: `SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["SEED"], [seedOf("otel-sink-ui panel query") | 0]);

const messages = (lang: QueryLang, text: string): string[] => checkQuery(lang, text).map((problem) => problem.message);

describe("the checks of a query", () => {
  it("takes each example query and each query of the sample dashboard", () => {
    for (const lang of QUERY_LANGS) for (const snippet of QUERY_SNIPPETS[lang]) expect(messages(lang, snippet.query), snippet.label).toEqual([]);
    const panels = (sampleDashboard()["panels"] as readonly Record<string, unknown>[]).flatMap((p) => [p, ...((p["panels"] as readonly Record<string, unknown>[] | undefined) ?? [])]);
    for (const panel of panels) {
      const query = panel["query"] as { lang: QueryLang; text: string } | undefined;
      if (query !== undefined) expect(messages(query.lang, query.text), String(panel["title"])).toEqual([]);
    }
  });

  it("finds brackets and quotes that do not close, with their position", () => {
    expect(checkQuery("promql", "sum(rate(x[5m])")).toEqual([{ at: 3, message: "The bracket ( at 4 does not close." }]);
    expect(messages("promql", "sum(x])")).toEqual(["The bracket ] at 6 closes the bracket ( at 4."]);
    expect(messages("logql", '{service="a}')).toEqual(['The quote " at 10 does not close.', "The bracket { at 1 does not close."]);
    // A bracket in a string is text, not a bracket.
    expect(messages("logql", '{service="a"} |= "(("')).toEqual([]);
    expect(messages("promql", "")).toEqual(["The query is empty."]);
  });

  it("finds a matcher that is not correct, a range that is not a duration and a function that the language does not have", () => {
    expect(messages("promql", "up{service=api}")).toEqual(['The matcher "service=api" is not a label, an operator (=, !=, =~ or !~) and a quoted value.']);
    expect(messages("promql", "rate(x[5 minutes])")).toEqual(["The range [5 minutes] is not a duration, for example [5m]."]);
    expect(messages("promql", "max_over_time(x[30m:1m])")).toEqual([]);
    expect(messages("promql", "average(x)")).toEqual(['The language has no function "average".']);
    expect(messages("promql", "sum by (le) (rate(x[5m])) / on (le) group_left sum(y)")).toEqual([]);
    expect(messages("logql", 'rate({service="a"}[1m])')).toEqual([]);
    expect(messages("logql", 'histogram_quantile(0.9, {a="b"})')).toEqual(['The language has no function "histogram_quantile".']);
  });

  it("needs a stream selector in a LogQL query", () => {
    expect(messages("logql", '|= "error"')).toEqual(['A LogQL query needs a stream selector, for example {service="api"}.']);
    expect(messages("logql", '{service="a"} | json | line_format "{{.msg}}"')).toEqual([]);
  });

  it("needs a span set first in a TraceQL query, and finds its brackets that do not close", () => {
    expect(messages("traceql", "{ duration > 500ms } | select(statusMessage)")).toEqual([]);
    expect(checkQuery("traceql", "  duration > 500ms")).toEqual([{ at: 2, message: "A TraceQL query starts with a span set in braces, for example { duration > 500ms }." }]);
    expect(messages("traceql", '{ name = "a" ')).toEqual(["The bracket { at 1 does not close."]);
  });
});

describe.each(SEEDS)("the properties of the checks, seed %i", (seed) => {
  it("a quote or a bracket in a string of a matcher is text", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z(){}[\]']{0,12}$/), (value) => checkQuery("logql", `{service="${value}"}`).length === 0),
      { seed, numRuns: 200 },
    );
  });

  it("each problem has a position in the query", () => {
    fc.assert(
      fc.property(fc.constantFrom(...QUERY_LANGS), fc.string({ maxLength: 30 }), (lang, text) => checkQuery(lang, text).every((p) => Number.isInteger(p.at) && p.at >= 0 && p.at <= text.length)),
      { seed, numRuns: 300 },
    );
  });
});
