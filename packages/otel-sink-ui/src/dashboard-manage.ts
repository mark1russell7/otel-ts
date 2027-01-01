/**
 * The model of the management of many dashboards, with no React and no store. A store adapter of the page keeps the
 * dashboards: this model only reads what it gives.
 *
 * - Folders, tags and stars keep the dashboards in order. The search finds a dashboard by the words of its title, its
 *   tags and its folder.
 * - A library panel is one panel that many dashboards use. A panel with a `libraryPanel` gets its type, title, query and
 *   options from it, and keeps its own id and place.
 * - A playlist shows dashboards one after the other, each for its interval. An item of a playlist is a dashboard or a
 *   tag, as in the playlists of Grafana.
 * - A snapshot keeps a dashboard with the answer of each panel. Its query function answers from the snapshot, so it
 *   draws with no sink.
 */
import { fieldOf, isRecord, numberOf, readArray, recordOf, textOf } from "@mark1russell7/optional/read";
import { EVENTS_CALL } from "./chart-events.ts";
import { LIVE_CALL } from "./live-panels.ts";
import { allPanels, isRow, readDashboard, type Dashboard, type DashboardItem, type DashboardPanel, type DashboardQuery } from "./dashboard.ts";
import type { SinkParams, SinkRoute } from "./model.ts";
import { intervalMs } from "./variables.ts";

/** The rule of a tag: a letter or a digit first, then letters, digits, space, `.`, `_`, `:`, `/` and `-`, up to 50 characters */
export const TAG_RULE: RegExp = /^[\p{L}\p{N}][\p{L}\p{N} ._:/-]{0,49}$/u;

/** The most tags of a dashboard */
export const TAGS_MAX = 20;

/** The id of the search for the dashboards with no folder */
export const GENERAL_FOLDER = "general";

/** One folder of dashboards. A folder can be in another folder. */
export interface DashboardFolder {
  readonly uid: string;
  readonly title: string;
  /** The uid of the folder that holds this folder, or undefined for a folder at the top */
  readonly parent?: string | undefined;
}

/** One dashboard of the list: the fields that the search and the cards read */
export interface DashboardCard {
  readonly uid: string;
  readonly title: string;
  readonly tags: readonly string[];
  /** The uid of the folder, or undefined for the folder "General" */
  readonly folder?: string | undefined;
  readonly starred: boolean;
  /** The time of the last save, in milliseconds since the epoch */
  readonly updatedMs?: number | undefined;
}

/** The result of the normal form of tags: the tags, or the problem of the first bad tag */
export type TagsRead = { readonly tags: readonly string[] } | { readonly problem: string };

/** This function gives tags in a normal form: trimmed, in lower case, each one time, in order. A bad tag gives a problem. */
export const normalTags = (tags: readonly string[]): TagsRead => {
  const out = [...new Set(tags.map((tag) => tag.trim().toLowerCase().replace(/\s+/g, " ")).filter((tag) => tag !== ""))].sort();
  const bad = out.find((tag) => !TAG_RULE.test(tag));
  if (bad !== undefined) return { problem: `The tag "${bad.slice(0, 50)}" has a character that a tag cannot have. A tag has letters, digits, space, ".", "_", ":", "/" and "-".` };
  if (out.length > TAGS_MAX) return { problem: `A dashboard has ${TAGS_MAX} tags at most.` };
  return { tags: out };
};

/** This function reads a folder from a value of the store, or gives undefined. */
export const readFolder = (value: unknown): DashboardFolder | undefined => {
  const uid = textOf(value, "uid");
  const title = textOf(value, "title");
  if (uid === undefined || uid === "" || title === undefined) return undefined;
  const parent = textOf(value, "parent");
  return { uid, title, ...(parent === undefined || parent === "" ? {} : { parent }) };
};

/** This function reads a card from a value of the store, or gives undefined. It keeps only the good tags. */
export const readCard = (value: unknown): DashboardCard | undefined => {
  const uid = textOf(value, "uid");
  if (uid === undefined || uid === "") return undefined;
  const tags = (readArray(fieldOf(value, "tags"), (tag) => (typeof tag === "string" && TAG_RULE.test(tag.toLowerCase()) ? tag.toLowerCase() : undefined)) ?? []).filter(
    (tag): tag is string => tag !== undefined,
  );
  const folder = textOf(value, "folder");
  const updatedMs = numberOf(value, "updatedMs");
  return {
    uid,
    title: textOf(value, "title") ?? "Dashboard",
    tags: [...new Set(tags)],
    ...(folder === undefined || folder === "" || folder === GENERAL_FOLDER ? {} : { folder }),
    starred: fieldOf(value, "starred") === true,
    ...(updatedMs === undefined ? {} : { updatedMs }),
  };
};

/** The search of the list of the dashboards. Each part that the search has must agree. */
export interface DashboardSearch {
  /** The words. Each word is in the title, in a tag or in the path of the folder. Case is not important. */
  readonly text?: string | undefined;
  /** The tags. The dashboard has each of them. */
  readonly tags?: readonly string[] | undefined;
  /** True gives only the dashboards with a star */
  readonly starred?: boolean | undefined;
  /**
   * The uid of a folder, or `general` for the dashboards with no folder or with a folder that is not in the list. A
   * folder search also finds the dashboards of its sub-folders.
   */
  readonly folder?: string | undefined;
}

/**
 * This function gives the path of a folder: the titles from the top folder down to the folder. A loop of parents ends
 * the path, so a bad store gives no endless loop.
 */
export const folderPath = (uid: string | undefined, folders: readonly DashboardFolder[]): DashboardFolder[] => {
  const byUid = new Map(folders.map((folder) => [folder.uid, folder]));
  const path: DashboardFolder[] = [];
  const seen = new Set<string>();
  for (let at = uid === undefined ? undefined : byUid.get(uid); at !== undefined && !seen.has(at.uid); at = at.parent === undefined ? undefined : byUid.get(at.parent)) {
    seen.add(at.uid);
    path.unshift(at);
  }
  return path;
};

/** This function tells if a dashboard agrees with a search. */
export const matchesSearch = (card: DashboardCard, search: DashboardSearch, folders: readonly DashboardFolder[] = []): boolean => {
  if (search.starred === true && !card.starred) return false;
  const path = folderPath(card.folder, folders);
  if (search.folder !== undefined && search.folder !== "") {
    // A card of a folder that is not in the list is in "General", as in `groupCards`.
    const general = card.folder === undefined || !folders.some((folder) => folder.uid === card.folder);
    if (search.folder === GENERAL_FOLDER ? !general : !path.some((folder) => folder.uid === search.folder) && card.folder !== search.folder) return false;
  }
  if (search.tags !== undefined && !search.tags.every((tag) => card.tags.includes(tag.toLowerCase()))) return false;
  const words = (search.text ?? "").toLowerCase().split(/\s+/).filter((word) => word !== "");
  const haystack = [card.title, ...card.tags, ...path.map((folder) => folder.title)].join(" ").toLowerCase();
  return words.every((word) => haystack.includes(word));
};

/** This function gives the dashboards that agree with a search, the starred first, then by title. */
export const searchCards = (cards: readonly DashboardCard[], search: DashboardSearch, folders: readonly DashboardFolder[] = []): DashboardCard[] =>
  cards
    .filter((card) => matchesSearch(card, search, folders))
    .sort((a, b) => Number(b.starred) - Number(a.starred) || a.title.localeCompare(b.title, "en") || a.uid.localeCompare(b.uid, "en"));

/** One tag with the count of its dashboards */
export interface TagCount {
  readonly tag: string;
  readonly count: number;
}

/** This function gives each tag of the dashboards with its count, the most used first. */
export const tagCounts = (cards: readonly { readonly tags: readonly string[] }[]): TagCount[] => {
  const counts = new Map<string, number>();
  for (const card of cards) for (const tag of new Set(card.tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "en"));
};

/** One group of the list: the starred dashboards, a folder or the folder "General" */
export interface CardGroup {
  /** `starred`, `general` or the uid of a folder */
  readonly id: string;
  readonly title: string;
  readonly cards: readonly DashboardCard[];
}

/**
 * This function gives the groups of the list: "Starred" first, then each folder in the order of its path, then
 * "General". A starred dashboard is also in its folder. A dashboard of an unknown folder is in "General". A group with
 * no dashboard does not show.
 */
export const groupCards = (cards: readonly DashboardCard[], folders: readonly DashboardFolder[]): CardGroup[] => {
  const known = new Set(folders.map((folder) => folder.uid));
  const sorted = searchCards(cards, {});
  const titled = folders
    .map((folder) => ({ folder, path: folderPath(folder.uid, folders).map((one) => one.title).join(" / ") }))
    .sort((a, b) => a.path.localeCompare(b.path, "en") || a.folder.uid.localeCompare(b.folder.uid, "en"));
  return [
    { id: "starred", title: "Starred", cards: sorted.filter((card) => card.starred) },
    ...titled.map(({ folder, path }) => ({ id: folder.uid, title: path, cards: sorted.filter((card) => card.folder === folder.uid) })),
    { id: GENERAL_FOLDER, title: "General", cards: sorted.filter((card) => card.folder === undefined || !known.has(card.folder)) },
  ].filter((group) => group.cards.length > 0);
};

// The library panels.

/** One library panel: a panel that many dashboards use. Its model has no id and no place: each dashboard keeps its own. */
export interface LibraryPanel {
  readonly uid: string;
  readonly name: string;
  /** The panel, with no id, no place and no link */
  readonly model: Omit<DashboardPanel, "id" | "gridPos" | "libraryPanel">;
  /** The version of the library panel. A save makes the next version. */
  readonly version: number;
}

/** This function gives the library panel of a panel: its type, title, description, query and options. */
export const toLibraryPanel = (panel: DashboardPanel, uid: string, name: string, version = 1): LibraryPanel => {
  const { id: _id, gridPos: _gridPos, libraryPanel: _link, ...model } = panel;
  return { uid, name, model, version };
};

/** This function links a panel to a library panel. The panel keeps its own content until `resolveLibrary`. */
export const linkLibrary = (panel: DashboardPanel, library: Pick<LibraryPanel, "uid" | "name">): DashboardPanel => ({ ...panel, libraryPanel: { uid: library.uid, name: library.name } });

/** This function removes the link of a panel to its library panel. The panel keeps its present content. */
export const unlinkLibrary = (panel: DashboardPanel): DashboardPanel => {
  const { libraryPanel: _link, ...rest } = panel;
  return rest;
};

/** This function gives the panel with the content of its library panel. A panel with no link, or with a link to a library panel that is not there, stays as it is. */
export const resolvePanel = (panel: DashboardPanel, byUid: ReadonlyMap<string, LibraryPanel>): DashboardPanel => {
  const library = panel.libraryPanel === undefined ? undefined : byUid.get(panel.libraryPanel.uid);
  if (library === undefined) return panel;
  const { description: _description, query: _query, ...own } = panel;
  return { ...own, ...library.model, id: panel.id, gridPos: panel.gridPos, libraryPanel: { uid: library.uid, name: library.name } };
};

/** This function puts the content of the library panels into each linked panel of a dashboard, also in a folded row. */
export const resolveLibrary = (dashboard: Dashboard, library: readonly LibraryPanel[]): Dashboard => {
  const byUid = new Map(library.map((panel) => [panel.uid, panel]));
  const resolve = (item: DashboardItem): DashboardItem => (isRow(item) ? { ...item, panels: item.panels.map((panel) => resolvePanel(panel, byUid)) } : resolvePanel(item, byUid));
  return { ...dashboard, panels: dashboard.panels.map(resolve) };
};

/** This function gives the count of the linked panels of each library panel in the dashboards. A library panel with a use must not go. */
export const libraryUses = (dashboards: readonly Dashboard[]): Map<string, number> => {
  const uses = new Map<string, number>();
  for (const dashboard of dashboards) for (const panel of allPanels(dashboard)) if (panel.libraryPanel !== undefined) uses.set(panel.libraryPanel.uid, (uses.get(panel.libraryPanel.uid) ?? 0) + 1);
  return uses;
};

// The playlists.

/** One item of a playlist, as in the playlists of Grafana: a dashboard by its uid, or each dashboard with a tag */
export interface PlaylistItem {
  readonly type: "dashboard_by_uid" | "dashboard_by_tag";
  readonly value: string;
}

/** One playlist, as in the playlists of Grafana */
export interface Playlist {
  readonly uid: string;
  readonly name: string;
  /** The time of each dashboard, as a Grafana interval, for example `5m` */
  readonly interval: string;
  readonly items: readonly PlaylistItem[];
}

/** The least time of a dashboard of a playlist, in milliseconds */
export const PLAYLIST_MIN_MS = 10_000;

const UNIT_MS: Readonly<Record<string, number>> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** This function gives the Grafana interval of a time in milliseconds: the largest unit that divides it. 0 gives the empty text. */
export const intervalText = (ms: number): string => {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const unit = (["d", "h", "m", "s"] as const).find((one) => ms % (UNIT_MS[one] ?? 1) === 0);
  return unit === undefined ? `${Math.round(ms)}ms` : `${ms / (UNIT_MS[unit] ?? 1)}${unit}`;
};

/** This function reads a playlist from a value of the store or of Grafana, or gives undefined. It skips a bad item. */
export const readPlaylist = (value: unknown): Playlist | undefined => {
  const uid = textOf(value, "uid");
  const name = textOf(value, "name");
  const interval = textOf(value, "interval") ?? "5m";
  if (uid === undefined || uid === "" || name === undefined || intervalMs(interval) === undefined) return undefined;
  const items = (readArray(fieldOf(value, "items"), (item): PlaylistItem | undefined => {
    const type = textOf(item, "type");
    const itemValue = textOf(item, "value");
    return (type === "dashboard_by_uid" || type === "dashboard_by_tag") && itemValue !== undefined && itemValue !== "" ? { type, value: itemValue } : undefined;
  }) ?? []).filter((item): item is PlaylistItem => item !== undefined);
  return { uid, name, interval, items };
};

/**
 * This function gives the uids of the dashboards of a playlist, in order. A tag item gives each dashboard with the tag,
 * in the order of their titles. A dashboard shows one time only, at its first place. A dashboard that is not in the
 * list (removed, or hidden from the reader) does not show.
 */
export const playlistOrder = (playlist: Playlist, cards: readonly DashboardCard[]): string[] => {
  const known = new Set(cards.map((card) => card.uid));
  const seen = new Set<string>();
  const out: string[] = [];
  const take = (uid: string): void => {
    if (seen.has(uid) || !known.has(uid)) return;
    seen.add(uid);
    out.push(uid);
  };
  for (const item of playlist.items) {
    if (item.type === "dashboard_by_uid") take(item.value);
    else for (const card of searchCards(cards, { tags: [item.value] }).sort((a, b) => a.title.localeCompare(b.title, "en") || a.uid.localeCompare(b.uid, "en"))) take(card.uid);
  }
  return out;
};

/** This function gives the time of each dashboard of a playlist, in milliseconds: its interval, and not less than `PLAYLIST_MIN_MS`. */
export const playlistStepMs = (playlist: Playlist): number => Math.max(PLAYLIST_MIN_MS, intervalMs(playlist.interval) ?? 300_000);

// The snapshots.

/** The most bytes of the JSON text of the answers of a snapshot */
export const SNAPSHOT_DATA_MAX: number = 1024 * 1024;

/** The answer of one call of a panel, as a snapshot keeps it */
export interface SnapshotAnswer {
  readonly route: SinkRoute;
  readonly params: SinkParams;
  readonly answer: unknown;
}

/** A snapshot: a dashboard at one time, with the answer of each panel */
export interface Snapshot {
  /** The dashboard, in the JSON form that `readDashboard` reads */
  readonly dashboard: Dashboard;
  /** The time range of the answers */
  readonly range: { readonly fromMs: number; readonly toMs: number };
  /** The time of the snapshot, in milliseconds since the epoch */
  readonly atMs: number;
  /** The end of the snapshot, in milliseconds since the epoch, or undefined for no end */
  readonly expiresMs?: number | undefined;
  /** The last answer of each panel, by the id of the panel, and the last events by the id `$events` */
  readonly answers: Readonly<Record<string, SnapshotAnswer>>;
}

/** The control characters that a snapshot does not keep. A tab and a new line stay. */
const CONTROL_CHARS: RegExp = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** This function gives a value with no control character in a text, and null for a value that JSON cannot keep. A depth over 32 gives null. */
export const cleanData = (value: unknown, depth = 0): unknown => {
  if (depth > 32) return null;
  if (typeof value === "string") return value.replace(CONTROL_CHARS, " ");
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value === null || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map((item) => cleanData(item, depth + 1));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key.replace(CONTROL_CHARS, " "), cleanData(item, depth + 1)]));
  return null;
};

/** The recorder of the answers of the panels of a dashboard, for a snapshot */
export interface AnswerRecorder {
  /** The query function: it calls the query function of the page and keeps the last answer of each panel. */
  readonly query: DashboardQuery;
  /** The last answer of each panel */
  readonly answers: () => Readonly<Record<string, SnapshotAnswer>>;
}

/**
 * This function wraps a query function, so that it keeps the last answer of each panel. A failed call removes the
 * answer that the panel had, so a snapshot does not show old data as the data of the time of the snapshot.
 */
export const recordAnswers = (query: DashboardQuery): AnswerRecorder => {
  const answers = new Map<string, SnapshotAnswer>();
  return {
    query: async (route, params, call) => {
      let answer: unknown;
      try {
        answer = await query(route, params, call);
      } catch (error) {
        answers.delete(call.panel);
        throw error;
      }
      answers.set(call.panel, { route, params, answer });
      return answer;
    },
    answers: () => Object.fromEntries(answers),
  };
};

/** The inputs of a snapshot */
export interface SnapshotInput {
  readonly dashboard: Dashboard;
  readonly range: { readonly fromMs: number; readonly toMs: number };
  readonly answers: Readonly<Record<string, SnapshotAnswer>>;
  readonly atMs: number;
  /** The life of the snapshot, in milliseconds, or 0 or undefined for no end */
  readonly lifeMs?: number | undefined;
}

/**
 * This function gives a snapshot of a dashboard, or the problem. A snapshot keeps only the answers of the panels of
 * the dashboard and the events of the time panels, with no control character. Its answers are `SNAPSHOT_DATA_MAX` bytes of JSON at most. The auto
 * refresh of a snapshot is off, because its data does not change.
 */
export const makeSnapshot = (input: SnapshotInput): Snapshot | { readonly problem: string } => {
  const ids = new Set([EVENTS_CALL, ...allPanels(input.dashboard).map((panel) => panel.id)]);
  const answers = Object.fromEntries(Object.entries(input.answers).filter(([id]) => ids.has(id)).map(([id, one]) => [id, cleanData(one) as SnapshotAnswer]));
  const bytes = new TextEncoder().encode(JSON.stringify(answers)).length;
  if (bytes > SNAPSHOT_DATA_MAX) return { problem: `The data of the panels is ${Math.ceil(bytes / 1024)} KiB, and a snapshot keeps ${SNAPSHOT_DATA_MAX / 1024} KiB at most. Make the time range shorter, or remove a large panel.` };
  const lifeMs = input.lifeMs ?? 0;
  return {
    dashboard: { ...input.dashboard, refreshMs: 0 },
    range: input.range,
    atMs: input.atMs,
    ...(lifeMs > 0 ? { expiresMs: input.atMs + lifeMs } : {}),
    answers,
  };
};

/** This function reads a snapshot from a value of the store, or gives undefined. */
export const readSnapshot = (value: unknown): Snapshot | undefined => {
  const range = fieldOf(value, "range");
  const fromMs = numberOf(range, "fromMs");
  const toMs = numberOf(range, "toMs");
  const atMs = numberOf(value, "atMs");
  const answers = recordOf(value, "answers");
  if (fromMs === undefined || toMs === undefined || atMs === undefined || answers === undefined || !isRecord(fieldOf(value, "dashboard"))) return undefined;
  const expiresMs = numberOf(value, "expiresMs");
  return {
    dashboard: { ...readDashboard(fieldOf(value, "dashboard")).dashboard, refreshMs: 0 },
    range: { fromMs, toMs },
    atMs,
    ...(expiresMs === undefined ? {} : { expiresMs }),
    answers: Object.fromEntries(Object.entries(answers).filter(([, one]) => isRecord(one)) as [string, SnapshotAnswer][]),
  };
};

/** This function tells if a snapshot is past its end. */
export const snapshotExpired = (snapshot: Pick<Snapshot, "expiresMs">, nowMs: number): boolean => snapshot.expiresMs !== undefined && snapshot.expiresMs <= nowMs;

/**
 * This function gives the query function of a snapshot. It gives the kept answer of each panel. A panel with no answer
 * fails. No record arrives in a snapshot, so the sizes for the live mode are empty.
 */
export const snapshotQuery =
  (snapshot: Snapshot): DashboardQuery =>
  async (route, _params, call) => {
    if (route === "stats" && call.panel === LIVE_CALL) return { sizes: {} };
    const kept = snapshot.answers[call.panel];
    if (kept === undefined) throw new Error(call.panel === EVENTS_CALL ? "The snapshot has no events." : "The snapshot has no data for this panel.");
    return kept.answer;
  };
