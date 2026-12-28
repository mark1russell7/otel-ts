// @vitest-environment happy-dom
/**
 * The UI test of the manager of many dashboards, on a store in memory: the search, the star, the folder and the tags of
 * the list, the import of a Grafana file with its report, the export, the versions with a diff and a restore, a
 * snapshot with its link, the kiosk mode, a playlist on a test clock, and the record of a failed call of the store.
 */
import { fakeClock } from "@mark1russell7/algebra/clock";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { readDashboard, traceIdsOf, type DashboardQuery } from "./dashboard.ts";
import { fromGrafana } from "./dashboard-grafana.ts";
import type { DashboardFolder, LibraryPanel, Snapshot } from "./dashboard-manage.ts";
import type { DashboardSave, DashboardStore, StoreCall, StoredDashboard, StoreFailure } from "./dashboard-store.ts";
import { DashboardManagerPage, type ManagerMountOptions } from "./dashboards.tsx";
import type { SinkParams, SinkRoute } from "./model.ts";
import { sampleDashboard } from "./sample-dashboard.ts";
import { sampleQuery } from "./sample.ts";
import { restoreLayout, stubLayout } from "../test/dom-stubs.ts";
import { GRAFANA_FILE } from "../test/grafana-file.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);

beforeAll(() => stubLayout(1280));
afterAll(restoreLayout);

/** One dashboard of the store in memory, with each version */
interface Kept {
  readonly title: string;
  tags: readonly string[];
  folder: string | undefined;
  starred: boolean;
  versions: { readonly version: number; readonly atMs: number; readonly by: string; readonly dashboard: unknown; readonly restored?: number; readonly message?: string }[];
}

/** A store in memory, with the record of each call */
const memoryStore = (): DashboardStore & { readonly kept: Map<string, Kept>; readonly calls: StoreCall[]; readonly saves: DashboardSave[]; readonly snapshots: Snapshot[]; readonly library: LibraryPanel[]; fail: string | undefined } => {
  const kept = new Map<string, Kept>();
  const calls: StoreCall[] = [];
  const saves: DashboardSave[] = [];
  const snapshots: Snapshot[] = [];
  const library: LibraryPanel[] = [];
  const folders: DashboardFolder[] = [
    { uid: "ops", title: "Operations" },
    { uid: "ops-db", title: "Databases", parent: "ops" },
  ];
  const sample = sampleDashboard();
  const add = (uid: string, title: string, tags: string[], folder: string | undefined, starred: boolean): void => {
    kept.set(uid, { title, tags, folder, starred, versions: [{ version: 1, atMs: NOW - 7_200_000, by: "ann", dashboard: { ...sample, title } }] });
  };
  add("runtime", "Node.js runtime", ["nodejs", "runtime"], "ops", true);
  add("db", "Postgres", ["db"], "ops-db", false);
  add("shop", "Checkout", ["shop", "nodejs"], undefined, false);
  const runtime = kept.get("runtime");
  runtime?.versions.push({ version: 2, atMs: NOW - 3_600_000, by: "bob", dashboard: { ...sample, title: "Node.js runtime", panels: (sample["panels"] as unknown[]).slice(1) }, message: "No note" });
  const store = {
    kept,
    calls,
    saves,
    snapshots,
    library,
    fail: undefined as string | undefined,
    list: async (call: StoreCall) => {
      calls.push(call);
      return [...kept].map(([uid, one]) => ({ uid, title: one.title, tags: one.tags, folder: one.folder, starred: one.starred }));
    },
    folders: async (call: StoreCall) => {
      calls.push(call);
      return folders;
    },
    saveFolder: async (folder: { title: string; parent?: string | undefined }, call: StoreCall) => {
      calls.push(call);
      const made = { uid: `f${folders.length + 1}`, ...folder };
      folders.push(made);
      return made;
    },
    load: async (uid: string, call: StoreCall): Promise<StoredDashboard> => {
      calls.push(call);
      if (store.fail === uid) throw new Error(`The store has no dashboard "${uid}".`);
      const one = kept.get(uid);
      const head = one?.versions.at(-1);
      if (one === undefined || head === undefined) throw new Error(`The store has no dashboard "${uid}".`);
      return { uid, version: head.version, dashboard: head.dashboard, tags: one.tags, folder: one.folder };
    },
    save: async (save: DashboardSave, call: StoreCall) => {
      calls.push(call);
      saves.push(save);
      const uid = save.uid ?? `d${kept.size + 1}`;
      const one = kept.get(uid);
      const head = one?.versions.at(-1)?.version ?? 0;
      if (save.version === undefined && one !== undefined) throw new Error(`CONFLICT: the store has the dashboard "${uid}"`);
      if (save.version !== undefined && save.version !== head) throw new Error(`CONFLICT: the head is version ${head}`);
      const next = { version: head + 1, atMs: NOW, by: "me", dashboard: JSON.parse(JSON.stringify(save.dashboard)), ...(save.restored === undefined ? {} : { restored: save.restored }) };
      if (one === undefined) kept.set(uid, { title: save.dashboard.title, tags: save.tags, folder: save.folder, starred: false, versions: [next] });
      else Object.assign(one, { tags: save.tags, folder: save.folder, versions: [...one.versions, next] });
      return { uid, version: next.version };
    },
    star: async (uid: string, starred: boolean, call: StoreCall) => {
      calls.push(call);
      const one = kept.get(uid);
      if (one !== undefined) one.starred = starred;
    },
    versions: async (uid: string, call: StoreCall) => {
      calls.push(call);
      return (kept.get(uid)?.versions ?? []).map(({ dashboard: _dashboard, ...rest }) => rest);
    },
    version: async (uid: string, version: number, call: StoreCall) => {
      calls.push(call);
      return kept.get(uid)?.versions.find((one) => one.version === version)?.dashboard;
    },
    libraryPanels: async (call: StoreCall) => {
      calls.push(call);
      return library;
    },
    saveLibraryPanel: async (panel: LibraryPanel, call: StoreCall) => {
      calls.push(call);
      library.push(panel);
    },
    playlists: async (call: StoreCall) => {
      calls.push(call);
      return [{ uid: "tv", name: "Wall", interval: "1m", items: [{ type: "dashboard_by_tag", value: "nodejs" }, { type: "dashboard_by_uid", value: "db" }] }];
    },
    saveSnapshot: async (snapshot: Snapshot, call: StoreCall) => {
      calls.push(call);
      snapshots.push(JSON.parse(JSON.stringify(snapshot)) as Snapshot);
      return { url: `https://sink.example/snapshot/s${snapshots.length}` };
    },
  };
  return store;
};

const sinkCalls: { route: SinkRoute; params: SinkParams }[] = [];
const sample = sampleQuery(NOW);
const query: DashboardQuery = (route, params) => {
  sinkCalls.push({ route, params });
  return sample(route, params);
};

let remove: (() => void) | undefined;
afterEach(() => {
  remove?.();
  remove = undefined;
});

/** This function renders the manager. */
const render = (props: Omit<ManagerMountOptions, "query"> & { readonly clock?: ReturnType<typeof fakeClock> }): void => {
  const container = document.createElement("div");
  document.body.append(container);
  let root: Root | undefined = createRoot(container);
  act(() => root?.render(createElement(DashboardManagerPage, { query, now: () => NOW, ...props })));
  remove = () => {
    act(() => root?.unmount());
    root = undefined;
    container.remove();
  };
};

/** This function waits until `find` gives a value, and lets React apply each answer. */
const until = async <T,>(find: () => T | null | undefined | false, what: string): Promise<T> => {
  for (let i = 0; i < 300; i++) {
    const found = find();
    if (found !== null && found !== undefined && found !== false) return found;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error(`${what} did not come. The page is: ${document.body.textContent?.slice(0, 600)}`);
};

const $ = <T extends Element = HTMLElement>(selector: string): T | null => document.querySelector<T>(selector);
const button = (name: string | RegExp): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((one) => (typeof name === "string" ? one.textContent?.trim() === name || one.getAttribute("aria-label") === name : name.test(one.textContent ?? "") || name.test(one.getAttribute("aria-label") ?? "")));
const click = async (element: Element | null | undefined): Promise<void> => {
  if (element === null || element === undefined) throw new Error("No element to click.");
  await act(async () => (element as HTMLElement).click());
};
/** This function types a value into an input or a text area, as React reads it. */
const type = async (element: HTMLInputElement | HTMLTextAreaElement | null, value: string): Promise<void> => {
  if (element === null) throw new Error("No field to type into.");
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element) as object, "value")?.set;
  await act(async () => {
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
/** This function picks the option of a select with `value`. A select fires "change", not "input". */
const choose = async (select: HTMLSelectElement | null, value: string): Promise<void> => {
  const option = [...(select?.options ?? [])].find((one) => one.value === value);
  if (select === null || option === undefined) throw new Error(`No option "${value}" to pick.`);
  await act(async () => {
    option.selected = true;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
};
const cards = (): string[] => [...document.querySelectorAll("[data-group] [data-card]")].map((one) => `${one.closest("[data-group]")?.getAttribute("data-group")}:${one.getAttribute("data-card")}`);

describe("the list of the dashboards", () => {
  it("shows the groups, and finds a dashboard by its words, tags, folder and star", async () => {
    const store = memoryStore();
    render({ store });
    await until(() => $("[data-card]"), "the cards");
    await until(() => cards().includes("ops-db:db"), "the folders");
    expect(cards()).toEqual(["starred:runtime", "ops:runtime", "ops-db:db", "general:shop"]);
    await type($<HTMLInputElement>('input[aria-label="Search the dashboards"]'), "datab");
    expect(cards()).toEqual(["results:db"]);
    await type($<HTMLInputElement>('input[aria-label="Search the dashboards"]'), "");
    await click($('[role="group"][aria-label="Tags"] [data-tag="nodejs 2"]'));
    expect(cards()).toEqual(["results:runtime", "results:shop"]);
    await click($('[role="group"][aria-label="Tags"] [data-tag="nodejs 2"]'));
    await choose($<HTMLSelectElement>('select[aria-label="Folder"]'), "ops");
    expect(cards()).toEqual(["results:runtime", "results:db"]);
    await choose($<HTMLSelectElement>('select[aria-label="Folder"]'), "");
    await click(button("Starred"));
    expect(cards()).toEqual(["results:runtime"]);
    await click(button("Starred"));
    await click(button("Star Checkout"));
    await until(() => cards().includes("starred:shop"), "the star of Checkout");
    expect(store.kept.get("shop")?.starred).toBe(true);
    for (const call of store.calls) expect(traceIdsOf(call.traceparent)).toBeDefined();
  });

  it("makes a folder in the folder of the search", async () => {
    const store = memoryStore();
    render({ store });
    await until(() => $("[data-card]"), "the cards");
    await choose($<HTMLSelectElement>('select[aria-label="Folder"]'), "ops");
    await click(button("New folder"));
    await type($<HTMLInputElement>('input[aria-label="The title of the new folder"]'), "Queues");
    await click(button("Make folder"));
    await until(() => [...document.querySelectorAll('select[aria-label="Folder"] option')].some((one) => one.textContent === "Operations / Queues"), "the new folder");
  });
});

describe("the dashboard list panel of an open dashboard", () => {
  it("shows the dashboards of the store and opens one of them", async () => {
    const store = memoryStore();
    const head = store.kept.get("runtime")?.versions;
    head?.push({ version: 3, atMs: NOW, by: "ann", dashboard: { title: "Home", panels: [{ id: "boards", type: "dashlist", title: "All", gridPos: { x: 0, y: 0, w: 12, h: 8 }, options: { folder: "ops" } }] } });
    render({ store, open: "runtime" });
    const db = await until(() => $('[data-panel="boards"] [data-dashboard="db"] button'), "the dashboard of the sub-folder");
    expect($('[data-panel="boards"] [data-dashboard="shop"]')).toBeNull();
    await click(db);
    await until(() => $('[data-panel="busy"]'), "the panels of the other dashboard");
    expect($('[data-panel="boards"][data-state]')?.textContent).toContain("Checkout");
  });
});

describe("the import and the export", () => {
  it("imports a Grafana file with its report, saves it with its library panel, and exports the same panels", async () => {
    const store = memoryStore();
    const files: { name: string; text: string }[] = [];
    render({ store, download: (name, text) => files.push({ name, text }) });
    await until(() => $("[data-card]"), "the cards");
    await click(button("Import"));
    await type($<HTMLTextAreaElement>('textarea[aria-label="The JSON model of a Grafana dashboard"]'), "{ not json");
    await click(button("Read"));
    expect(document.body.textContent).toContain("The text is not JSON");
    await type($<HTMLTextAreaElement>('textarea[aria-label="The JSON model of a Grafana dashboard"]'), JSON.stringify(GRAFANA_FILE));
    await click(button("Read"));
    const report = await until(() => $('[data-testid="import-report"]'), "the report");
    expect(report.textContent).toContain('The variable "ds" of the type "datasource" does not import');
    expect($<HTMLInputElement>('input[aria-label="Tags"]')?.value).toBe("nodejs, runtime");
    await choose($<HTMLSelectElement>('select[aria-label="Folder of the dashboard"]'), "ops-db");
    await click(button("Save dashboard"));
    await until(() => $('[data-screen="open"] [data-panel="1"]'), "the imported dashboard");
    expect(store.saves.at(-1)).toMatchObject({ uid: "node-runtime", tags: ["nodejs", "runtime"], folder: "ops-db", message: "Import of a Grafana file" });
    expect(store.library.map((one) => one.uid)).toEqual(["lib-errors"]);
    await click(button("Export"));
    const exported = $<HTMLTextAreaElement>('textarea[aria-label="The Grafana JSON of the dashboard"]')?.value ?? "";
    const again = fromGrafana(JSON.parse(exported));
    const first = fromGrafana(GRAFANA_FILE);
    if ("problem" in again || "problem" in first) throw new Error("The export does not import.");
    expect(again.dashboard).toEqual(first.dashboard);
    expect(again.library).toEqual(first.library);
    await click(button("Download Node.js-runtime.json"));
    expect(files).toEqual([{ name: "Node.js-runtime.json", text: exported }]);
  });
});

describe("an import of a file that the store has", () => {
  /** This function reads the Grafana file on the import screen. */
  const readFile = async (): Promise<void> => {
    await until(() => $("[data-card]"), "the cards");
    await click(button("Import"));
    await type($<HTMLTextAreaElement>('textarea[aria-label="The JSON model of a Grafana dashboard"]'), JSON.stringify(GRAFANA_FILE));
    await click(button("Read"));
    await until(() => $('[data-testid="import-read"]'), "the read");
  };

  it("keeps a library panel of the store, and does not write over it", async () => {
    const store = memoryStore();
    const first = fromGrafana(GRAFANA_FILE);
    if ("problem" in first) throw new Error(first.problem);
    const kept = first.library.map((panel) => ({ ...panel, name: "The panel of the store", version: 7 }));
    store.library.push(...kept);
    render({ store });
    await readFile();
    await click(button("Save dashboard"));
    await until(() => $('[data-screen="open"] [data-panel="1"]'), "the imported dashboard");
    expect(store.library).toEqual(kept);
    expect(store.calls.some((call) => call.operation === "saveLibraryPanel")).toBe(false);
    expect(store.calls.some((call) => call.operation === "libraryPanels")).toBe(true);
  });

  it("does not write over a dashboard with the uid of the file, and imports a copy with a new uid", async () => {
    const store = memoryStore();
    render({ store });
    await readFile();
    await click(button("Save dashboard"));
    await until(() => $('[data-screen="open"] [data-panel="1"]'), "the first import");
    expect(store.kept.get("node-runtime")?.versions).toHaveLength(1);
    expect(store.library.map((one) => one.uid)).toEqual(["lib-errors"]);
    await click(button("Dashboards"));
    await readFile();
    await click(button("Save dashboard"));
    const clash = await until(() => $('[data-testid="import-clash"]'), "the offer of a copy");
    expect(clash.textContent).toContain('The dashboard "node-runtime" is in the store.');
    expect(store.saves).toHaveLength(1);
    expect(store.kept.get("node-runtime")?.versions).toHaveLength(1);
    await click(button("Import as a copy"));
    await until(() => $('[data-screen="open"] [data-panel="1"]'), "the copy");
    expect(store.saves).toHaveLength(2);
    expect(store.saves.at(-1)?.uid).toBeUndefined();
    expect(store.kept.get("node-runtime")?.versions).toHaveLength(1);
    expect(store.kept.size).toBe(5);
    expect(store.library.map((one) => one.uid)).toEqual(["lib-errors"]);
  });

  it("gets a refusal from the store in memory for a new save with the uid of a dashboard that it has", async () => {
    const store = memoryStore();
    const dashboard = readDashboard(sampleDashboard()).dashboard;
    const call: StoreCall = { traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01", operation: "save" };
    await expect(store.save({ uid: "runtime", dashboard, tags: [] }, call)).rejects.toThrow('the store has the dashboard "runtime"');
    expect(store.kept.get("runtime")?.versions).toHaveLength(2);
  });
});

describe("an open dashboard", () => {
  it("shows the diff of an old version, and restores it as a new version", async () => {
    const store = memoryStore();
    render({ store, open: "runtime" });
    await until(() => $('[data-screen="open"] [data-panel]'), "the panels");
    await click(button("Versions"));
    await until(() => $('[data-version="1"]'), "the versions");
    expect($('[data-version="2"]')?.textContent).toContain("The head");
    expect($('[data-version="1"]')?.textContent).toContain("ann");
    await click(button("Compare version 1"));
    const diff = await until(() => $('[data-testid="version-diff"]'), "the diff");
    expect(diff.textContent).toContain('The panel "About" is removed.');
    await click(button("Restore version 1"));
    await until(() => $('[role="status"]')?.textContent?.includes("Version 1 is back as version 3"), "the restore");
    expect(store.saves.at(-1)).toMatchObject({ uid: "runtime", version: 2, restored: 1 });
    expect(readDashboard(store.kept.get("runtime")?.versions.at(-1)?.dashboard).dashboard).toEqual(readDashboard(store.kept.get("runtime")?.versions[0]?.dashboard).dashboard);
    await until(() => $('[data-version="3"]')?.textContent?.includes("Restore of version 1"), "the new version in the list");
  });

  it("saves a change of the tags and the folder, and takes a snapshot of the shown data", async () => {
    const store = memoryStore();
    render({ store, open: "db" });
    await until(() => $('[data-screen="open"] [data-panel="busy"][data-state="done"]'), "the panels");
    expect(button("Save")?.disabled).toBe(true);
    await type($<HTMLInputElement>('[role="toolbar"] input[aria-label="Tags"]'), "db, Main");
    await choose($<HTMLSelectElement>('[role="toolbar"] select[aria-label="Folder of the dashboard"]'), "general");
    await click(button("Save"));
    await until(() => store.saves.length === 1, "the save");
    expect(store.saves[0]).toMatchObject({ uid: "db", tags: ["db", "main"], version: 1 });
    expect(store.saves[0]?.folder).toBeUndefined();
    await click(button("Snapshot"));
    await choose($<HTMLSelectElement>('select[aria-label="The life of the snapshot"]'), "3600000");
    await click(button("Take snapshot"));
    const link = await until(() => $<HTMLAnchorElement>('[data-testid="snapshot-link"]'), "the snapshot link");
    expect(link.href).toBe("https://sink.example/snapshot/s1");
    const snapshot = store.snapshots[0];
    expect(snapshot?.expiresMs).toBe(NOW + 3_600_000);
    expect(Object.keys(snapshot?.answers ?? {})).toContain("busy");
    expect(snapshot?.dashboard.refreshMs).toBe(0);
  });

  it("keeps the live mode in the kiosk mode, and gives a snapshot the range of the live panels", async () => {
    const store = memoryStore();
    let nowMs = NOW;
    render({ store, open: "db", now: () => nowMs });
    const live = () => $('[data-testid="dashboard-bar"] button[aria-pressed]');
    await until(() => $('[data-screen="open"] [data-panel="busy"][data-state="done"]'), "the panels");
    nowMs = NOW + 90_000;
    await click(button("Live"));
    await until(() => sinkCalls.some(({ params }) => params["until"] === NOW + 90_000), "the live read");
    await click(button("Kiosk"));
    expect(live()?.getAttribute("aria-pressed")).toBe("true");
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(live()?.getAttribute("aria-pressed")).toBe("true");
    await until(() => $('[data-screen="open"] [data-panel="busy"][data-state="done"]'), "the panels");
    await click(button("Snapshot"));
    await click(button("Take snapshot"));
    await until(() => store.snapshots.length === 1, "the snapshot");
    expect(store.snapshots[0]?.range.toMs).toBe(NOW + 90_000);
    expect(Object.keys(store.snapshots[0]?.answers ?? {})).not.toContain("$live");
  });

  it("shows only the panels in the kiosk mode, and leaves it with Escape", async () => {
    const store = memoryStore();
    render({ store, open: "runtime" });
    await until(() => $('[data-screen="open"] [data-panel]'), "the panels");
    await click(button("Kiosk"));
    expect($("[data-kiosk]")).not.toBeNull();
    expect($('[role="toolbar"][aria-label="Dashboard"]')).toBeNull();
    expect($<HTMLElement>('[data-testid="dashboard-bar"]')?.hidden).toBe(true);
    expect(button("Edit")?.closest("[hidden]")).not.toBeNull();
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect($("[data-kiosk]")).toBeNull();
    expect($('[role="toolbar"][aria-label="Dashboard"]')).not.toBeNull();
  });

  it("shows the record of a failed call of the store, with its trace", async () => {
    const store = memoryStore();
    store.fail = "runtime";
    const failures: StoreFailure[] = [];
    render({ store, open: "runtime", onFailure: (failure) => void (failure.kind === "store-failure" && failures.push(failure)) });
    const record = await until(() => $('[data-testid="store-failure"]'), "the failure record");
    expect(record.textContent).toContain('The store has no dashboard "runtime".');
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ kind: "store-failure", operation: "load", atMs: NOW });
    expect(record.getAttribute("data-trace")).toBe(failures[0]?.traceId);
    expect(failures[0]?.traceId).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe("a playlist", () => {
  it("plays the dashboards of the playlist in the kiosk mode, the next one after the interval", async () => {
    // The order: the dashboards of the tag "nodejs" by title (Checkout, Node.js runtime), then the dashboard "db".
    const store = memoryStore();
    const clock = fakeClock(0);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const { DashboardManager } = await import("./dashboard-manager.tsx");
    const { createTheme } = await import("@grafana/data");
    act(() => root.render(createElement(DashboardManager, { store, query, theme: createTheme(), range: { fromMs: NOW - 3_600_000, toMs: NOW }, clock, now: () => NOW })));
    remove = () => {
      act(() => root.unmount());
      container.remove();
    };
    await click(await until(() => button("Play Wall"), "the playlist"));
    const place = await until(() => ($('[data-testid="play-place"]')?.textContent === "1 of 3" ? $('[data-testid="play-place"]') : null), "the first dashboard");
    await until(() => $('[data-screen="play"] h2')?.textContent === "Checkout", "the title of the first dashboard");
    expect($<HTMLElement>('[data-testid="dashboard-bar"]')?.hidden).toBe(true);
    await act(async () => clock.tick(60_000));
    expect(place.textContent).toBe("2 of 3");
    await until(() => $('[data-screen="play"] h2')?.textContent === "Node.js runtime", "the second dashboard");
    // A hidden tab takes no step, so it loads no dashboard. A shown tab gives the dashboard its full interval.
    let hidden = true;
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
    try {
      await act(async () => document.dispatchEvent(new Event("visibilitychange")));
      await act(async () => clock.tick(120_000));
      expect(place.textContent).toBe("2 of 3");
      hidden = false;
      await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    } finally {
      Reflect.deleteProperty(document, "visibilityState");
    }
    await click(button("Pause"));
    await act(async () => clock.tick(120_000));
    expect(place.textContent).toBe("2 of 3");
    await click(button("The next dashboard"));
    expect(place.textContent).toBe("3 of 3");
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect($('[data-screen="list"]')).not.toBeNull();
  });
});
