import { describe, expect, it } from "vitest";
import { firstSaved, firstTab } from "./start.ts";

describe("the first state of the page", () => {
  it("opens the logs and the search with no options", () => {
    expect([firstTab({}), firstSaved({})]).toEqual(["logs", "search"]);
  });

  it("opens the TraceQL view of the traces for a TraceQL query, and for its saved view with no query", () => {
    for (const options of [{ traceql: "{ }" }, { saved: "traceql" }] as const) expect([firstTab(options), firstSaved(options)]).toEqual(["traces", "traceql"]);
  });

  it("keeps the named saved view and the named tab before a query", () => {
    expect([firstTab({ saved: "shape", traceql: "{ }" }), firstSaved({ saved: "shape", traceql: "{ }" })]).toEqual(["traces", "shape"]);
    expect(firstTab({ tab: "logs", traceql: "{ }" })).toBe("logs");
    expect(firstTab({ promql: "up", traceql: "{ }" })).toBe("metrics");
  });
});
