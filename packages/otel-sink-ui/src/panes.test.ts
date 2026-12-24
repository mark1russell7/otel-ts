import { describe, expect, it } from "vitest";
import { changePane, closePane, firstPanes, paneLink, splitPanes } from "./panes.ts";

describe("the panes of the page", () => {
  it("opens one pane, or two panes for a link with a right pane, each with the rules of the first state", () => {
    expect(firstPanes({}, undefined)).toHaveLength(1);
    const [left, right] = firstPanes({ promql: "up" }, { traceql: "{ }", service: "api" });
    expect([left.tab, right?.tab, right?.saved, right?.service]).toEqual(["metrics", "traces", "traceql", "api"]);
  });

  it("splits into a copy of the pane, and closes either pane", () => {
    const one = firstPanes({ tab: "traces", service: "api" }, undefined);
    const two = splitPanes(one);
    expect(two[1]).toEqual({ ...one[0], id: 1 });
    expect(splitPanes(two)).toBe(two);
    expect(closePane(two, 0).map((p) => p.id)).toEqual([1]);
    expect(closePane(two, 1).map((p) => p.id)).toEqual([0]);
    expect(closePane(one, 0)).toBe(one);
    // A split after a close gives a key that no open pane has.
    expect(splitPanes(closePane(two, 0)).map((p) => p.id)).toEqual([1, 2]);
  });

  it("changes one pane only, and gives the same panes for no change", () => {
    const two = splitPanes(firstPanes({ tab: "logs" }, undefined));
    const changed = changePane(two, 1, { tab: "metrics" });
    expect(changed[0]).toBe(two[0]);
    expect(changed[1]?.tab).toBe("metrics");
    expect(changePane(changed, 1, { tab: "metrics", logql: undefined })).toBe(changed);
    expect(changePane(changed, 7, { tab: "logs" })).toBe(changed);
  });

  it("keeps the span of the flame graph in the link, and has none at the start", () => {
    const [plain] = firstPanes({ tab: "profiles" }, undefined);
    expect(paneLink(plain).flameSpan).toBeUndefined();
    const [left] = firstPanes({ flameSpan: "00f067aa0ba902b7" }, undefined);
    expect([left.tab, paneLink(left).flameSpan]).toEqual(["profiles", "00f067aa0ba902b7"]);
  });

  it("starts with the CPU profiles, and writes only another kind of profile", () => {
    const [cpu] = firstPanes({ tab: "profiles" }, undefined);
    expect([cpu.profile, paneLink(cpu).profile]).toEqual(["cpu", undefined]);
    const [left, right] = firstPanes({ profile: "alloc" }, { profile: "inuse" });
    expect([left.tab, paneLink(left).profile, right?.tab, right === undefined ? "" : paneLink(right).profile]).toEqual(["profiles", "alloc", "profiles", "inuse"]);
  });

  it("writes no span for a pane with no open trace", () => {
    const [pane] = firstPanes({ span: "00000000abc00001" }, undefined);
    expect(paneLink(pane).span).toBeUndefined();
  });
});
