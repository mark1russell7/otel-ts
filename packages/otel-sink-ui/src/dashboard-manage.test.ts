/**
 * The tests of the model of many dashboards: tags, the search, folders and groups, library panels, playlists and
 * snapshots.
 */
import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { allPanels, readDashboard, type DashboardQuery } from "./dashboard.ts";
import { intervalMs } from "./variables.ts";
import {
  cleanData,
  folderPath,
  groupCards,
  intervalText,
  libraryUses,
  linkLibrary,
  makeSnapshot,
  matchesSearch,
  normalTags,
  playlistOrder,
  playlistStepMs,
  readCard,
  readPlaylist,
  readSnapshot,
  recordAnswers,
  resolveLibrary,
  resolvePanel,
  searchCards,
  snapshotExpired,
  snapshotQuery,
  SNAPSHOT_DATA_MAX,
  tagCounts,
  toLibraryPanel,
  unlinkLibrary,
  type DashboardCard,
  type DashboardFolder,
  type DashboardSearch,
  type Snapshot,
} from "./dashboard-manage.ts";
import { sampleDashboard } from "./sample-dashboard.ts";
import { sampleQuery } from "./sample.ts";
import { dashboardArb } from "../test/dashboard-arb.ts";

const FOLDERS: DashboardFolder[] = [
  { uid: "ops", title: "Operations" },
  { uid: "ops-db", title: "Databases", parent: "ops" },
  { uid: "team", title: "Team" },
  { uid: "loop-a", title: "Loop A", parent: "loop-b" },
  { uid: "loop-b", title: "Loop B", parent: "loop-a" },
];

const CARDS: DashboardCard[] = [
  { uid: "a", title: "Node.js runtime", tags: ["nodejs", "runtime"], folder: "ops", starred: true },
  { uid: "b", title: "Postgres", tags: ["db"], folder: "ops-db", starred: false },
  { uid: "c", title: "Checkout", tags: ["shop", "nodejs"], starred: false },
  { uid: "d", title: "Cart", tags: ["shop"], folder: "gone", starred: true },
];

const uids = (cards: readonly DashboardCard[]): string[] => cards.map((card) => card.uid);

describe("tags, the search and the folders", () => {
  it("gives tags in a normal form, and refuses a bad tag", () => {
    expect(normalTags([" Ops ", "ops", "Team  A", ""])).toEqual({ tags: ["ops", "team a"] });
    expect(normalTags(["a<b"])).toEqual({ problem: expect.stringContaining('"a<b"') });
    expect(normalTags(Array.from({ length: 21 }, (_, i) => `t${i}`))).toEqual({ problem: "A dashboard has 20 tags at most." });
  });

  it("reads a card of the store", () => {
    expect(readCard({ uid: "x", title: "X", tags: ["A", "a", 3, "<"], folder: "general", starred: true, updatedMs: 5 })).toEqual({ uid: "x", title: "X", tags: ["a"], starred: true, updatedMs: 5 });
    expect(readCard({ title: "no uid" })).toBeUndefined();
  });

  it("finds a dashboard by its words, tags, star and folder, also in a sub-folder", () => {
    expect(uids(searchCards(CARDS, { text: "NODE" }, FOLDERS))).toEqual(["a", "c"]);
    expect(uids(searchCards(CARDS, { text: "node.js" }, FOLDERS))).toEqual(["a"]);
    expect(uids(searchCards(CARDS, { text: "databases" }, FOLDERS))).toEqual(["b"]);
    expect(uids(searchCards(CARDS, { tags: ["nodejs"] }, FOLDERS))).toEqual(["a", "c"]);
    expect(uids(searchCards(CARDS, { starred: true }, FOLDERS))).toEqual(["d", "a"]);
    expect(uids(searchCards(CARDS, { folder: "ops" }, FOLDERS))).toEqual(["a", "b"]);
    // "Cart" is in a folder that is not in the list, so it is in "General", as in the groups of the list.
    expect(uids(searchCards(CARDS, { folder: "general" }, FOLDERS))).toEqual(["d", "c"]);
    expect(uids(searchCards(CARDS, { text: "shop cart" }, FOLDERS))).toEqual(["d"]);
  });

  it("gives fewer or the same dashboards for each part that a search adds", () => {
    const card = fc.record({
      uid: fc.string({ minLength: 1, maxLength: 4 }),
      title: fc.string({ maxLength: 10 }),
      tags: fc.array(fc.constantFrom("a", "b", "c"), { maxLength: 3 }),
      folder: fc.option(fc.constantFrom("ops", "ops-db", "team"), { nil: undefined }),
      starred: fc.boolean(),
    });
    const search = fc.record({ text: fc.string({ maxLength: 3 }), tags: fc.array(fc.constantFrom("a", "b"), { maxLength: 2 }), starred: fc.boolean(), folder: fc.constantFrom("", "ops", "general") }, { requiredKeys: [] });
    fc.assert(
      fc.property(fc.array(card, { maxLength: 12 }), search, search, (cards, one, two) => {
        const both: DashboardSearch = { ...one, ...two, text: `${one.text ?? ""} ${two.text ?? ""}`, tags: [...(one.tags ?? []), ...(two.tags ?? [])], starred: one.starred === true || two.starred === true };
        for (const each of cards) if (matchesSearch(each, both, FOLDERS) && (two.folder === undefined || one.folder === undefined || one.folder === two.folder)) expect(matchesSearch(each, one, FOLDERS)).toBe(true);
        expect(searchCards(cards, {}, FOLDERS)).toHaveLength(cards.length);
      }),
      { seed: seedOf("otel-sink-ui dashboard search"), numRuns: 200 },
    );
  });

  it("finds the same dashboards in the folder search \"general\" as in the group \"General\"", () => {
    const card = fc.record({
      uid: fc.string({ minLength: 1, maxLength: 4 }),
      title: fc.string({ maxLength: 10 }),
      tags: fc.constant([]),
      folder: fc.option(fc.constantFrom("ops", "ops-db", "team", "gone", "old"), { nil: undefined }),
      starred: fc.boolean(),
    });
    fc.assert(
      fc.property(fc.uniqueArray(card, { selector: (one) => one.uid, maxLength: 12 }), fc.subarray(FOLDERS), (cards, folders) => {
        const group = groupCards(cards, folders).find((one) => one.id === "general")?.cards ?? [];
        expect(uids(searchCards(cards, { folder: "general" }, folders))).toEqual(uids(group));
      }),
      { seed: seedOf("otel-sink-ui dashboard general folder"), numRuns: 200 },
    );
  });

  it("gives the path of a folder, and ends a loop of parents", () => {
    expect(folderPath("ops-db", FOLDERS).map((folder) => folder.title)).toEqual(["Operations", "Databases"]);
    expect(folderPath("loop-a", FOLDERS).map((folder) => folder.uid)).toEqual(["loop-b", "loop-a"]);
    expect(folderPath(undefined, FOLDERS)).toEqual([]);
  });

  it("gives the groups of the list and the count of each tag", () => {
    expect(groupCards(CARDS, FOLDERS).map((group) => [group.id, group.title, uids(group.cards)])).toEqual([
      ["starred", "Starred", ["d", "a"]],
      ["ops", "Operations", ["a"]],
      ["ops-db", "Operations / Databases", ["b"]],
      ["general", "General", ["d", "c"]],
    ]);
    expect(tagCounts(CARDS)).toEqual([
      { tag: "nodejs", count: 2 },
      { tag: "shop", count: 2 },
      { tag: "db", count: 1 },
      { tag: "runtime", count: 1 },
    ]);
  });
});

describe("the library panels", () => {
  const sample = readDashboard(sampleDashboard()).dashboard;
  const busy = allPanels(sample).find((panel) => panel.id === "busy");
  if (busy === undefined) throw new Error("The sample has no panel busy.");
  const library = toLibraryPanel(busy, "lib-busy", "Busiest loop");

  it("gives back the same panel: a library panel of a panel, then the resolve of a linked panel", () => {
    fc.assert(
      fc.property(dashboardArb, (doc) => {
        for (const panel of allPanels(doc)) {
          const lib = toLibraryPanel(panel, "u", "n");
          expect(resolvePanel(linkLibrary({ ...panel, title: "other", options: {} }, lib), new Map([["u", lib]]))).toEqual(linkLibrary(panel, lib));
        }
      }),
      { seed: seedOf("otel-sink-ui library panel"), numRuns: 100 },
    );
  });

  it("puts the content of the library panel into each linked panel, and keeps the id and the place", () => {
    const linked = { ...sample, panels: sample.panels.map((item) => (item.id === "mean" && item.type !== "row" ? linkLibrary(item, library) : item)) };
    const resolved = resolveLibrary(linked, [{ ...library, model: { ...library.model, title: "Changed" } }]);
    const mean = allPanels(resolved).find((panel) => panel.id === "mean");
    expect(mean).toMatchObject({ id: "mean", type: "stat", title: "Changed", gridPos: { x: 13, y: 0, w: 5, h: 5 }, libraryPanel: { uid: "lib-busy" } });
    expect(resolveLibrary(linked, [])).toEqual(linked);
    expect(libraryUses([linked, linked, sample])).toEqual(new Map([["lib-busy", 2]]));
    expect(unlinkLibrary(mean ?? busy).libraryPanel).toBeUndefined();
  });
});

describe("the playlists", () => {
  it("reads a playlist of Grafana, and skips a bad item", () => {
    expect(
      readPlaylist({ uid: "tv", name: "TV", interval: "1m", items: [{ type: "dashboard_by_uid", value: "a" }, { type: "dashboard_by_id", value: "3" }, { type: "dashboard_by_tag", value: "shop" }] }),
    ).toEqual({ uid: "tv", name: "TV", interval: "1m", items: [{ type: "dashboard_by_uid", value: "a" }, { type: "dashboard_by_tag", value: "shop" }] });
    expect(readPlaylist({ uid: "tv", name: "TV", interval: "soon", items: [] })).toBeUndefined();
  });

  it("gives each dashboard one time, a tag in the order of the titles, and no unknown dashboard", () => {
    const playlist = { uid: "tv", name: "TV", interval: "5s", items: [{ type: "dashboard_by_uid", value: "d" }, { type: "dashboard_by_tag", value: "shop" }, { type: "dashboard_by_uid", value: "gone" }] } as const;
    expect(playlistOrder(playlist, CARDS)).toEqual(["d", "c"]);
    expect(playlistStepMs(playlist)).toBe(10_000);
  });

  it("gives back the same time: the text of an interval, then its milliseconds", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 10_000_000 }), (ms) => {
        expect(intervalMs(intervalText(ms))).toBe(ms);
      }),
      { seed: seedOf("otel-sink-ui interval"), numRuns: 300 },
    );
    expect(intervalText(90_000)).toBe("90s");
    expect(intervalText(0)).toBe("");
  });
});

describe("the snapshots", () => {
  const sample = readDashboard(sampleDashboard()).dashboard;
  const range = { fromMs: 1_000, toMs: 3_601_000 };

  it("keeps the answer of each panel, and answers from it with no sink", async () => {
    const sink = sampleQuery(range.toMs);
    let calls = 0;
    const query: DashboardQuery = (route, params) => {
      calls += 1;
      return sink(route, params);
    };
    const recorder = recordAnswers(query);
    const answer = await recorder.query("promql", { query: "up", start: "1", end: "2", step: "15" }, { traceparent: "x", panel: "busy" });
    const snapshot = makeSnapshot({ dashboard: { ...sample, refreshMs: 30_000 }, range, answers: { ...recorder.answers(), stray: { route: "promql", params: {}, answer: 1 } }, atMs: 5, lifeMs: 3_600_000 });
    if ("problem" in snapshot) throw new Error(snapshot.problem);
    expect(Object.keys(snapshot.answers)).toEqual(["busy"]);
    expect(snapshot.dashboard.refreshMs).toBe(0);
    expect(snapshot.expiresMs).toBe(3_600_005);
    const replay = snapshotQuery(readSnapshot(JSON.parse(JSON.stringify(snapshot))) as Snapshot);
    expect(await replay("promql", {}, { traceparent: "y", panel: "busy" })).toEqual(JSON.parse(JSON.stringify(answer)));
    await expect(replay("promql", {}, { traceparent: "y", panel: "mean" })).rejects.toThrow("no data for this panel");
    expect(calls).toBe(1);
  });

  it("removes the answer of a panel when its next call fails, so a snapshot shows no old data", async () => {
    let fail = false;
    const query: DashboardQuery = async () => {
      if (fail) throw new Error("The sink is down.");
      return { rows: [1] };
    };
    const recorder = recordAnswers(query);
    const params = { query: "up", start: "1", end: "2", step: "15" };
    await recorder.query("promql", params, { traceparent: "x", panel: "busy" });
    await recorder.query("promql", params, { traceparent: "x", panel: "mean" });
    expect(Object.keys(recorder.answers()).sort()).toEqual(["busy", "mean"]);
    fail = true;
    await expect(recorder.query("promql", params, { traceparent: "x", panel: "busy" })).rejects.toThrow("The sink is down.");
    expect(Object.keys(recorder.answers())).toEqual(["mean"]);
    const snapshot = makeSnapshot({ dashboard: sample, range, answers: recorder.answers(), atMs: 5 });
    if ("problem" in snapshot) throw new Error(snapshot.problem);
    expect(snapshot.answers["busy"]).toBeUndefined();
  });

  it("refuses a snapshot that is too large, and tells its end", () => {
    const big = { route: "logql" as const, params: {}, answer: "x".repeat(SNAPSHOT_DATA_MAX) };
    expect(makeSnapshot({ dashboard: sample, range, answers: { logs: big }, atMs: 0 })).toEqual({ problem: expect.stringContaining("a snapshot keeps 1024 KiB at most") });
    expect(snapshotExpired({ expiresMs: 10 }, 10)).toBe(true);
    expect(snapshotExpired({ expiresMs: undefined }, 10)).toBe(false);
  });

  it("removes each control character and each value that JSON cannot keep", () => {
    expect(cleanData({ "a\u0000": ["b\u0007c\n", Number.NaN, 1, undefined, () => 1], d: { e: true } })).toEqual({ "a ": ["b c\n", null, 1, null, null], d: { e: true } });
  });
});
