import { describe, expect, it } from "vitest";
import { firstSaved, firstTab } from "./start.ts";

describe("the first state of the page", () => {
  it("opens the logs and the search with no options", () => {
    expect([firstTab({}), firstSaved({})]).toEqual(["logs", "search"]);
  });

  it("opens the TraceQL view of the traces for a TraceQL query, and for its saved view with no query", () => {
    for (const options of [{ traceql: "{ }" }, { saved: "traceql" }] as const) expect([firstTab(options), firstSaved(options)]).toEqual(["traces", "traceql"]);
  });

  it("opens the profiles for a kind of profile, after each other option that selects a tab", () => {
    expect(firstTab({ profile: "inuse" })).toBe("profiles");
    expect(firstTab({ profile: "inuse", tab: "logs" })).toBe("logs");
    expect(firstTab({ profile: "inuse", promql: "up" })).toBe("metrics");
    expect(firstTab({ profile: "inuse", saved: "shape" })).toBe("traces");
  });

  it("keeps the named saved view and the named tab before a query", () => {
    expect([firstTab({ saved: "shape", traceql: "{ }" }), firstSaved({ saved: "shape", traceql: "{ }" })]).toEqual(["traces", "shape"]);
    expect(firstTab({ tab: "logs", traceql: "{ }" })).toBe("logs");
    expect(firstTab({ promql: "up", traceql: "{ }" })).toBe("metrics");
  });
});
