import { describe, expect, it } from "vitest";
import * as root from "./index.ts";
import { sampleFlame } from "./sample-profiles.ts";

/**
 * A page that draws its own panels uses the rules of the views, not a copy of them. These modules have no React, so the
 * root entry has them. The test `node-entries.test.ts` holds the root entry to the dependencies of the manifest.
 */
describe("the root entry", () => {
  it("gives the lines of a list of log records with the options of the view", () => {
    const row = (timeMs: number, body: string): root.LogRow => ({ timeMs, body }) as root.LogRow;
    const rows = [row(1, "a"), row(3, "b"), row(2, "a")];
    expect(root.logEntries(rows, root.DEFAULT_LOG_OPTIONS).map((line) => [line.row.timeMs, line.count])).toEqual([[3, 1], [2, 1], [1, 1]]);
    expect(root.logEntries(rows, { order: "oldest", dedup: true }).map((line) => [line.row.timeMs, line.count])).toEqual([[1, 2], [3, 1]]);
  });

  it("gives the kinds of profiles, the flame graph and the spans of a function", () => {
    expect(root.PROFILE_KIND_IDS).toEqual(["cpu", "alloc", "inuse"]);
    expect(root.profileKindOf("inuse").unit).toBe("bytes");
    expect(root.readFlame(sampleFlame(root.flameParams({ fromMs: 0, toMs: 60_000 })))?.root.children.length).toBeGreaterThan(0);
    expect(root.readFlameSpans({ spans: [], profiles: 2, precision: "exact", linked: 0.5 })).toMatchObject({ profiles: 2, precision: "exact", linked: 0.5 });
  });

  it("gives the facts and the steps of a sink that is too old for a query", () => {
    expect(root.tooOldOf({ code: root.SINK_TOO_OLD, message: "The sink is older than version 0.4.12." })).toEqual({ needs: "0.4.12" });
    expect(root.tooOldOf({ code: "OTHER" })).toBeUndefined();
    expect(root.UPGRADE_STEPS.length).toBeGreaterThan(0);
  });
});
