import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { RANGE_PRESETS, TAB_IDS } from "../model.ts";
import { labelOf, SINK_LABELS, SINK_PROP_NAMES, startOf } from "./props.ts";
import { SINK_RECORD_OF } from "./records.ts";

const TRACE = "0AF7651916CD43DD8448EB211C80319C";
const SPAN = "b7ad6b7169203331";

describe("startOf", () => {
  it("gives an empty start for no props", () => {
    for (const view of TAB_IDS) {
      expect(startOf(view, undefined)).toStrictEqual({ start: {}, problems: [] });
      expect(startOf(view, null)).toStrictEqual({ start: {}, problems: [] });
      expect(startOf(view, {})).toStrictEqual({ start: {}, problems: [] });
    }
  });

  it("reads the props of each view and gives the ids in lower case", () => {
    expect(startOf("logs", { service: "api", range: "6h", logql: "{}" }).start).toStrictEqual({ service: "api", range: "6h", logql: "{}" });
    expect(startOf("traces", { trace: TRACE, span: SPAN, saved: "shape", traceql: "{}" }).start).toStrictEqual({
      trace: TRACE.toLowerCase(),
      span: SPAN,
      saved: "shape",
      traceql: "{}",
    });
    expect(startOf("metrics", { promql: "up", from: 10, to: 20 }).start).toStrictEqual({ promql: "up", from: 10, to: 20 });
    expect(startOf("profiles", { service: "web" }).start).toStrictEqual({ service: "web" });
    expect(startOf("profiles", { profile: "alloc" })).toStrictEqual({ start: { profile: "alloc" }, problems: [] });
  });

  it("names each prop that the view cannot use, and leaves it out of the start", () => {
    const { start, problems } = startOf("logs", { range: "2h", promql: "up", service: "", from: 5 });
    expect(start).toStrictEqual({});
    expect(problems.map((p) => p.prop).sort()).toStrictEqual(["from", "promql", "range", "service"]);
    expect(startOf("traces", { trace: "abc", span: 3 }).problems.map((p) => p.prop)).toStrictEqual(["trace", "span"]);
    expect(startOf("alerts", { service: "api", range: "6h" })).toStrictEqual({ start: { range: "6h" }, problems: [{ prop: "service", reason: "the alerts view has no prop service" }] });
    expect(startOf("profiles", { profile: "goroutine" })).toStrictEqual({ start: {}, problems: [{ prop: "profile", reason: "expected one of cpu, alloc, inuse" }] });
    expect(startOf("logs", { profile: "cpu" }).problems.map((p) => p.prop)).toStrictEqual(["profile"]);
    expect(startOf("logs", 5).problems).toStrictEqual([{ prop: "", reason: "the props are not an object" }]);
  });

  it("needs both ends of an absolute range, with the start before the end", () => {
    expect(startOf("logs", { from: 5, to: 5 }).start).toStrictEqual({});
    expect(startOf("logs", { from: 5 }).problems).toHaveLength(1);
    expect(startOf("logs", { from: 1.5, to: 9 }).problems).toHaveLength(1);
    expect(startOf("logs", { from: 5, to: 9 }).start).toStrictEqual({ from: 5, to: 9 });
  });

  it("never throws, and gives only fields that the view lists, for any props", () => {
    fc.assert(
      fc.property(fc.constantFrom(...TAB_IDS), fc.anything(), (view, props) => {
        const { start } = startOf(view, props);
        const names: readonly string[] = SINK_PROP_NAMES[view];
        for (const key of Object.keys(start)) expect(names).toContain(key);
      }),
      { seed: seedOf("otel-sink-ui catalog start of any props"), numRuns: 300 },
    );
  });
});

describe("names of the views", () => {
  it("gives the label prop or the default name", () => {
    expect(labelOf("logs", { label: "The logs of the API" })).toBe("The logs of the API");
    expect(labelOf("logs", { label: "" })).toBe(SINK_LABELS.logs);
    expect(labelOf("profiles", undefined)).toBe("Profiles");
  });

  it("lists the same props in the record schema as in the names of the props", () => {
    for (const view of TAB_IDS) {
      expect(Object.keys(SINK_RECORD_OF[view].props.properties).sort()).toStrictEqual([...SINK_PROP_NAMES[view]].sort());
    }
  });

  it("has the time range presets of the page in the schema of each record", () => {
    for (const view of TAB_IDS) expect(SINK_RECORD_OF[view].props.properties.range.enum).toStrictEqual(RANGE_PRESETS.map((preset) => preset.id));
  });
});
