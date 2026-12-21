/**
 * The manager of many dashboards: the list with a search, folders, tags and stars, the import of a Grafana file, and
 * each dashboard with its save, its export to Grafana JSON, its versions with a diff and a restore, its snapshot,
 * a kiosk mode and the playlists. A store adapter of the page keeps the dashboards: the manager has no store of its
 * own. Each call of the store gets its own `traceparent`, and a failed call shows as a record with its trace.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { Alert, Button, EmptyState, IconButton, Input, TextArea } from "@grafana/ui";
import { realClock, type Clock } from "@mark1russell7/algebra/clock";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { newTraceparent, readDashboard, traceIdsOf, type Dashboard, type DashboardQuery, type PanelFailure } from "./dashboard.ts";
import { fromGrafana, toGrafana, type GrafanaImport } from "./dashboard-grafana.ts";
import {
  folderPath,
  GENERAL_FOLDER,
  groupCards,
  makeSnapshot,
  normalTags,
  playlistOrder,
  playlistStepMs,
  readCard,
  readFolder,
  readPlaylist,
  recordAnswers,
  resolveLibrary,
  searchCards,
  tagCounts,
  type DashboardCard,
  type DashboardFolder,
  type LibraryPanel,
  type Playlist,
  type Snapshot,
  type SnapshotAnswer,
} from "./dashboard-manage.ts";
import { diffWords, versionList, type DashboardVersion } from "./dashboard-versions.ts";
import { DashboardView } from "./dashboard-view.tsx";
import { problemOf, type TimeRange } from "./model.ts";
import { colorsOf } from "./shared.ts";

/** The operations of a store adapter */
export type StoreOperation =
  | "list"
  | "folders"
  | "saveFolder"
  | "load"
  | "save"
  | "star"
  | "versions"
  | "version"
  | "libraryPanels"
  | "saveLibraryPanel"
  | "playlists"
  | "saveSnapshot";

/** The facts of one call of the store: its trace context and its operation */
export interface StoreCall {
  /** The W3C `traceparent` of the call. The store sends it with its request, so the store and the page join one trace. */
  readonly traceparent: string;
  readonly operation: StoreOperation;
}

/** A dashboard as the store keeps it */
export interface StoredDashboard {
  readonly uid: string;
  /** The version of the dashboard. A save names the version that it read. */
  readonly version: number;
  /** The dashboard, in the JSON form that `readDashboard` reads */
  readonly dashboard: unknown;
  readonly tags?: readonly string[] | undefined;
  /** The uid of the folder, or undefined for the folder "General" */
  readonly folder?: string | undefined;
}

/** The save of a dashboard */
export interface DashboardSave {
  /** The uid of the dashboard, or undefined for a new dashboard. A new dashboard from a Grafana file has the uid of the file. */
  readonly uid?: string | undefined;
  readonly dashboard: Dashboard;
  readonly tags: readonly string[];
  readonly folder?: string | undefined;
  /** The version that the writer read, or undefined for a new dashboard. The store refuses a save of an old version. */
  readonly version?: number | undefined;
  /** The note of the save */
  readonly message?: string | undefined;
  /** The version that a restore takes back */
  readonly restored?: number | undefined;
}

/**
 * The store adapter of the manager. The page gives it, for example as calls of its procedures. Only `list`, `load` and
 * `save` are necessary: the manager shows the other parts only when the store has their functions.
 */
export interface DashboardStore {
  /** The cards of the dashboards that the reader can see, as values that `readCard` reads */
  readonly list: (call: StoreCall) => Promise<readonly unknown[]>;
  readonly load: (uid: string, call: StoreCall) => Promise<StoredDashboard>;
  readonly save: (save: DashboardSave, call: StoreCall) => Promise<{ readonly uid: string; readonly version: number }>;
  /** The folders, as values that `readFolder` reads */
  readonly folders?: ((call: StoreCall) => Promise<readonly unknown[]>) | undefined;
  readonly saveFolder?: ((folder: { readonly title: string; readonly parent?: string | undefined }, call: StoreCall) => Promise<DashboardFolder>) | undefined;
  readonly star?: ((uid: string, starred: boolean, call: StoreCall) => Promise<void>) | undefined;
  /** The versions of a dashboard, as values that `readVersion` reads. The store keeps the versions, for example with the entry `/versions` of coeval and `dashboardAlgebra`. */
  readonly versions?: ((uid: string, call: StoreCall) => Promise<readonly unknown[]>) | undefined;
  /** The dashboard at a version, in the JSON form that `readDashboard` reads */
  readonly version?: ((uid: string, version: number, call: StoreCall) => Promise<unknown>) | undefined;
  readonly libraryPanels?: ((call: StoreCall) => Promise<readonly LibraryPanel[]>) | undefined;
  readonly saveLibraryPanel?: ((panel: LibraryPanel, call: StoreCall) => Promise<void>) | undefined;
  /** The playlists, as values that `readPlaylist` reads */
  readonly playlists?: ((call: StoreCall) => Promise<readonly unknown[]>) | undefined;
  /** This function keeps a snapshot and gives its link */
  readonly saveSnapshot?: ((snapshot: Snapshot, call: StoreCall) => Promise<{ readonly url: string }>) | undefined;
}

/** The record of a failed call of the store, with the trace of the call */
export interface StoreFailure {
  readonly kind: "store-failure";
  readonly operation: StoreOperation;
  readonly message: string;
  readonly traceId: string;
  readonly spanId: string;
  readonly atMs: number;
}

/** The lives of a snapshot that the manager offers, in milliseconds. 0 is no end. */
export const SNAPSHOT_LIVES: readonly { readonly label: string; readonly ms: number }[] = [
  { label: "1 hour", ms: 3_600_000 },
  { label: "1 day", ms: 86_400_000 },
  { label: "7 days", ms: 604_800_000 },
  { label: "No end", ms: 0 },
];

/** The props of the manager of dashboards */
export interface DashboardManagerProps {
  readonly store: DashboardStore;
  /** The query function of the panels */
  readonly query: DashboardQuery;
  readonly theme: GrafanaTheme2;
  /** The time range of the panels */
  readonly range: TimeRange;
  /** The preset id of the time range, for the export. The default is `1h`. */
  readonly rangeId?: string | undefined;
  /** The uid of the dashboard to open first */
  readonly open?: string | undefined;
  /** This function gives the `traceparent` of each call of the store and of the panels. The default is a new root trace context for each call. */
  readonly traceparent?: (() => string) | undefined;
  /** The wall clock of the failure records and the snapshots, in milliseconds since the epoch. The default is `Date.now`. */
  readonly now?: (() => number) | undefined;
  /** The clock of a playlist and of the auto refresh. The default is the monotonic clock of the platform. */
  readonly clock?: Clock | undefined;
  /** This function gets the record of each failed call of the store or of a panel. */
  readonly onFailure?: ((failure: StoreFailure | PanelFailure) => void) | undefined;
  /** This function gives the file of an export to the person. The default is a download in the browser. */
  readonly download?: ((name: string, text: string) => void) | undefined;
}

/** The screen of the manager */
type Screen = { readonly kind: "list" } | { readonly kind: "open"; readonly uid: string } | { readonly kind: "import" } | { readonly kind: "play"; readonly playlist: Playlist };

/** The run of a call of the store: its result, or undefined after a failure */
type Run = <T>(operation: StoreOperation, work: (call: StoreCall) => Promise<T>) => Promise<T | undefined>;

/** This function gives a file to the person as a download, through a link of a blob. */
const browserDownload = (name: string, text: string): void => {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
};

/** The manager of many dashboards */
export const DashboardManager = (props: DashboardManagerProps): ReactNode => {
  const { onFailure } = props;
  const [screen, setScreen] = useState<Screen>(props.open === undefined ? { kind: "list" } : { kind: "open", uid: props.open });
  const [failure, setFailure] = useState<StoreFailure | undefined>(undefined);
  const traceparent = props.traceparent ?? newTraceparent;
  const now = props.now ?? Date.now;
  const run: Run = useCallback(
    async (operation, work) => {
      const call = { traceparent: traceparent(), operation };
      try {
        return await work(call);
      } catch (error) {
        const ids = traceIdsOf(call.traceparent);
        const record: StoreFailure = { kind: "store-failure", operation, message: problemOf(error), traceId: ids?.traceId ?? "", spanId: ids?.spanId ?? "", atMs: now() };
        setFailure(record);
        onFailure?.(record);
        return undefined;
      }
    },
    [traceparent, now, onFailure],
  );
  const go = useCallback((next: Screen): void => {
    setFailure(undefined);
    setScreen(next);
  }, []);
  return (
    <div data-view="dashboard-manager" style={{ display: "grid", gap: 12 }}>
      {failure === undefined ? null : <StoreFailureView failure={failure} theme={props.theme} onClose={() => setFailure(undefined)} />}
      {screen.kind === "list" ? (
        <ListScreen {...props} run={run} go={go} />
      ) : screen.kind === "import" ? (
        <ImportScreen {...props} run={run} go={go} />
      ) : screen.kind === "play" ? (
        <PlayScreen {...props} run={run} go={go} playlist={screen.playlist} />
      ) : (
        <OpenScreen key={screen.uid} {...props} run={run} go={go} uid={screen.uid} />
      )}
    </div>
  );
};

interface ScreenProps extends DashboardManagerProps {
  readonly run: Run;
  readonly go: (screen: Screen) => void;
}

/** The record of a failed call of the store */
const StoreFailureView = ({ failure, theme, onClose }: { readonly failure: StoreFailure; readonly theme: GrafanaTheme2; readonly onClose: () => void }): ReactNode => (
  <Alert severity="error" title={`The ${failure.operation} call of the store failed`} onRemove={onClose}>
    <div data-testid="store-failure" data-trace={failure.traceId} style={{ display: "grid", gap: 2 }}>
      <span style={{ overflowWrap: "anywhere" }}>{failure.message}</span>
      <span style={{ fontFamily: theme.typography.fontFamilyMonospace, overflowWrap: "anywhere" }}>{`Trace ${failure.traceId || "none"}`}</span>
    </div>
  </Alert>
);

/** A native select of a folder, with the folder "General" first */
const FolderSelect = ({ label, value, folders, theme, onChange, any }: { readonly label: string; readonly value: string; readonly folders: readonly DashboardFolder[]; readonly theme: GrafanaTheme2; readonly onChange: (value: string) => void; readonly any?: boolean }): ReactNode => {
  const c = colorsOf(theme);
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
      style={{ height: 32, padding: "0 8px", background: c.canvas, color: c.text, border: `1px solid ${c.border}`, borderRadius: 2 }}
    >
      {any === true ? <option value="">All folders</option> : null}
      <option value={GENERAL_FOLDER}>General</option>
      {folders.map((folder) => (
        <option key={folder.uid} value={folder.uid}>
          {folderPath(folder.uid, folders).map((one) => one.title).join(" / ")}
        </option>
      ))}
    </select>
  );
};

/** A tag as a small button */
const TagButton = ({ tag, pressed, theme, onClick }: { readonly tag: string; readonly pressed?: boolean; readonly theme: GrafanaTheme2; readonly onClick?: () => void }): ReactNode => {
  const c = colorsOf(theme);
  const style = { padding: "0 6px", borderRadius: 2, border: `1px solid ${c.border}`, fontSize: theme.typography.bodySmall.fontSize, lineHeight: "20px", color: c.text, background: pressed === true ? c.border : "none" };
  return onClick === undefined ? (
    <span data-tag={tag} style={style}>
      {tag}
    </span>
  ) : (
    <button type="button" data-tag={tag} aria-pressed={pressed === true} onClick={onClick} style={{ ...style, cursor: "pointer" }}>
      {tag}
    </button>
  );
};

/** The list of the dashboards, with the search, the folders, the tags, the stars and the playlists */
const ListScreen = (props: ScreenProps): ReactNode => {
  const { store, run, go, theme } = props;
  const c = colorsOf(theme);
  const [cards, setCards] = useState<DashboardCard[] | undefined>(undefined);
  const [folders, setFolders] = useState<DashboardFolder[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [text, setText] = useState("");
  const [tags, setTags] = useState<readonly string[]>([]);
  const [starred, setStarred] = useState(false);
  const [folder, setFolder] = useState("");
  const [newFolder, setNewFolder] = useState<string | undefined>(undefined);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let live = true;
    void run("list", (call) => store.list(call)).then((list) => {
      if (live && list !== undefined) setCards(list.flatMap((one) => readCard(one) ?? []));
    });
    if (store.folders !== undefined) {
      const read = store.folders;
      void run("folders", (call) => read(call)).then((list) => {
        if (live && list !== undefined) setFolders(list.flatMap((one) => readFolder(one) ?? []));
      });
    }
    if (store.playlists !== undefined) {
      const read = store.playlists;
      void run("playlists", (call) => read(call)).then((list) => {
        if (live && list !== undefined) setPlaylists(list.flatMap((one) => readPlaylist(one) ?? []));
      });
    }
    return () => {
      live = false;
    };
  }, [store, run, reload]);
  const searching = text.trim() !== "" || tags.length > 0 || starred || folder !== "";
  const groups = useMemo(() => {
    if (cards === undefined) return [];
    if (!searching) return groupCards(cards, folders);
    return [{ id: "results", title: "Results", cards: searchCards(cards, { text, tags, starred, folder }, folders) }];
  }, [cards, folders, searching, text, tags, starred, folder]);
  const counts = useMemo(() => tagCounts(cards ?? []).slice(0, 30), [cards]);
  const star = async (card: DashboardCard): Promise<void> => {
    if (store.star === undefined) return;
    const write = store.star;
    const done = await run("star", async (call) => {
      await write(card.uid, !card.starred, call);
      return true;
    });
    if (done === true) setCards((list) => list?.map((one) => (one.uid === card.uid ? { ...one, starred: !card.starred } : one)));
  };
  const saveFolder = async (): Promise<void> => {
    const title = (newFolder ?? "").trim();
    if (title === "" || store.saveFolder === undefined) return;
    const write = store.saveFolder;
    const made = await run("saveFolder", (call) => write({ title, ...(folder !== "" && folder !== GENERAL_FOLDER ? { parent: folder } : {}) }, call));
    if (made !== undefined) {
      setNewFolder(undefined);
      setReload((n) => n + 1);
    }
  };
  return (
    <div data-screen="list" style={{ display: "grid", gap: 12 }}>
      <div role="search" style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <div style={{ flex: "1 1 240px" }}>
          <Input aria-label="Search the dashboards" placeholder="Search by title, tag or folder" prefix={<span aria-hidden="true">⌕</span>} value={text} onChange={(event) => setText(event.currentTarget.value)} />
        </div>
        <FolderSelect label="Folder" value={folder} folders={folders} theme={theme} onChange={setFolder} any />
        <Button size="md" variant={starred ? "primary" : "secondary"} icon="star" aria-pressed={starred} onClick={() => setStarred((on) => !on)}>
          Starred
        </Button>
        <Button size="md" variant="secondary" icon="upload" onClick={() => go({ kind: "import" })}>
          Import
        </Button>
        {store.saveFolder === undefined ? null : (
          <Button size="md" variant="secondary" icon="folder-plus" onClick={() => setNewFolder("")}>
            New folder
          </Button>
        )}
      </div>
      {newFolder === undefined ? null : (
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <Input aria-label="The title of the new folder" placeholder="Folder title" value={newFolder} onChange={(event) => setNewFolder(event.currentTarget.value)} width={30} />
          <Button size="md" onClick={() => void saveFolder()} disabled={newFolder.trim() === ""}>
            Make folder
          </Button>
          <Button size="md" variant="secondary" fill="text" onClick={() => setNewFolder(undefined)}>
            Cancel
          </Button>
        </div>
      )}
      {counts.length === 0 ? null : (
        <div role="group" aria-label="Tags" style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
          {counts.map(({ tag, count }) => (
            <TagButton key={tag} tag={`${tag} ${count}`} pressed={tags.includes(tag)} theme={theme} onClick={() => setTags((list) => (list.includes(tag) ? list.filter((one) => one !== tag) : [...list, tag]))} />
          ))}
        </div>
      )}
      {cards === undefined ? null : groups.length === 0 ? (
        <EmptyState variant={searching ? "not-found" : "call-to-action"} message={searching ? "No dashboard agrees with the search" : "No dashboard yet"}>
          {searching ? "Change the words, the tags, the folder or the star of the search." : "Import a dashboard of Grafana JSON."}
        </EmptyState>
      ) : (
        groups.map((group) => (
          <section key={group.id} data-group={group.id} aria-label={group.title} style={{ display: "grid", gap: 4 }}>
            <h3 style={{ margin: 0, fontSize: theme.typography.h5.fontSize }}>{group.title}</h3>
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 2 }}>
              {group.cards.map((card) => (
                <li key={card.uid} data-card={card.uid} style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", padding: "6px 8px", border: `1px solid ${c.border}`, borderRadius: 2 }}>
                  {store.star === undefined ? null : (
                    <IconButton name={card.starred ? "favorite" : "star"} aria-pressed={card.starred} aria-label={`${card.starred ? "Remove the star of" : "Star"} ${card.title}`} onClick={() => void star(card)} />
                  )}
                  <button type="button" data-open={card.uid} onClick={() => go({ kind: "open", uid: card.uid })} style={{ border: 0, padding: 0, background: "none", color: c.link, cursor: "pointer", fontSize: theme.typography.body.fontSize, textAlign: "left", flex: "1 1 auto" }}>
                    {card.title}
                  </button>
                  {card.folder === undefined ? null : <span style={{ color: c.muted }}>{folderPath(card.folder, folders).map((one) => one.title).join(" / ")}</span>}
                  {card.tags.map((tag) => (
                    <TagButton key={tag} tag={tag} theme={theme} />
                  ))}
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
      {playlists.length === 0 ? null : (
        <section aria-label="Playlists" style={{ display: "grid", gap: 4 }}>
          <h3 style={{ margin: 0, fontSize: theme.typography.h5.fontSize }}>Playlists</h3>
          {playlists.map((playlist) => (
            <div key={playlist.uid} data-playlist={playlist.uid} style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <span style={{ flex: "1 1 auto" }}>{`${playlist.name}, each ${playlist.interval}`}</span>
              <Button size="sm" icon="play" onClick={() => go({ kind: "play", playlist })} disabled={cards === undefined}>
                {`Play ${playlist.name}`}
              </Button>
            </div>
          ))}
        </section>
      )}
    </div>
  );
};

/** The import of a Grafana file: the text or the file, the report, the folder and the tags, then the save */
const ImportScreen = (props: ScreenProps): ReactNode => {
  const { store, run, go, theme } = props;
  const [text, setText] = useState("");
  const [read, setRead] = useState<GrafanaImport | { readonly problem: string } | undefined>(undefined);
  const [folders, setFolders] = useState<DashboardFolder[]>([]);
  const [folder, setFolder] = useState(GENERAL_FOLDER);
  const [tags, setTags] = useState("");
  useEffect(() => {
    if (store.folders === undefined) return;
    const list = store.folders;
    void run("folders", (call) => list(call)).then((values) => setFolders((values ?? []).flatMap((one) => readFolder(one) ?? [])));
  }, [store, run]);
  const readText = (value: string): void => {
    let data: unknown;
    try {
      data = JSON.parse(value);
    } catch (error) {
      setRead({ problem: `The text is not JSON: ${problemOf(error)}` });
      return;
    }
    const next = fromGrafana(data);
    setRead(next);
    if (!("problem" in next)) setTags(next.tags.join(", "));
  };
  const tagRead = normalTags(tags.split(","));
  const save = async (found: GrafanaImport): Promise<void> => {
    if ("problem" in tagRead) return;
    if (store.saveLibraryPanel !== undefined) {
      const write = store.saveLibraryPanel;
      for (const panel of found.library) if ((await run("saveLibraryPanel", (call) => write(panel, call).then(() => true))) !== true) return;
    }
    const saved = await run("save", (call) =>
      store.save({ ...(found.uid === undefined ? {} : { uid: found.uid }), dashboard: found.dashboard, tags: tagRead.tags, ...(folder === GENERAL_FOLDER ? {} : { folder }), message: "Import of a Grafana file" }, call),
    );
    if (saved !== undefined) go({ kind: "open", uid: saved.uid });
  };
  return (
    <div data-screen="import" style={{ display: "grid", gap: 12 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <Button size="sm" variant="secondary" icon="arrow-left" onClick={() => go({ kind: "list" })}>
          Dashboards
        </Button>
        <h2 style={{ margin: 0, fontSize: theme.typography.h4.fontSize }}>Import a Grafana dashboard</h2>
      </div>
      <label style={{ display: "grid", gap: 4 }}>
        <span>A JSON file of a Grafana dashboard</span>
        <input
          type="file"
          accept=".json,application/json"
          aria-label="A JSON file of a Grafana dashboard"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            if (file !== undefined)
              void file.text().then((value) => {
                setText(value);
                readText(value);
              });
          }}
        />
      </label>
      <TextArea aria-label="The JSON model of a Grafana dashboard" placeholder="Or paste the JSON model here" rows={10} value={text} onChange={(event) => setText(event.currentTarget.value)} />
      <div>
        <Button onClick={() => readText(text)} disabled={text.trim() === ""}>
          Read
        </Button>
      </div>
      {read === undefined ? null : "problem" in read ? (
        <Alert severity="error" title="The import cannot read this file">
          {read.problem}
        </Alert>
      ) : (
        <div data-testid="import-read" style={{ display: "grid", gap: 8 }}>
          <p style={{ margin: 0 }}>{`"${read.dashboard.title}": ${read.dashboard.panels.length} panels and rows, ${Object.keys(read.dashboard.variables).length} variables, ${read.library.length} library panels.`}</p>
          {read.report.length === 0 ? null : (
            <Alert severity="warning" title={`${read.report.length} parts do not import as they are`}>
              <ul data-testid="import-report" style={{ margin: 0, paddingLeft: 16 }}>
                {read.report.slice(0, 50).map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            </Alert>
          )}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <FolderSelect label="Folder of the dashboard" value={folder} folders={folders} theme={theme} onChange={setFolder} />
            <div style={{ flex: "1 1 200px" }}>
              <Input aria-label="Tags" placeholder="Tags, with commas between them" value={tags} onChange={(event) => setTags(event.currentTarget.value)} invalid={"problem" in tagRead} />
            </div>
            <Button icon="save" onClick={() => void save(read)} disabled={"problem" in tagRead}>
              Save dashboard
            </Button>
          </div>
          {"problem" in tagRead ? <span role="alert">{tagRead.problem}</span> : null}
        </div>
      )}
    </div>
  );
};

/** The state of an open dashboard */
interface OpenState {
  readonly stored: StoredDashboard;
  /** The dashboard as the store gave it */
  readonly saved: Dashboard;
  /** The dashboard with the changes of the person */
  readonly dashboard: Dashboard;
  readonly library: readonly LibraryPanel[];
  readonly tags: string;
  readonly folder: string;
  readonly problems: readonly string[];
}

/** One open dashboard: its bar, its versions, its export, its snapshot, its kiosk mode and its panels */
const OpenScreen = (props: ScreenProps & { readonly uid: string }): ReactNode => {
  const { store, run, go, theme, uid } = props;
  const c = colorsOf(theme);
  const [state, setState] = useState<OpenState | undefined>(undefined);
  const [folders, setFolders] = useState<DashboardFolder[]>([]);
  const [tool, setTool] = useState<"none" | "export" | "versions" | "snapshot">("none");
  const [kiosk, setKiosk] = useState(false);
  const [starred, setStarred] = useState<boolean | undefined>(undefined);
  const [reload, setReload] = useState(0);
  const [note, setNote] = useState<string | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void (async () => {
      const stored = await run("load", (call) => store.load(uid, call));
      if (stored === undefined || !live) return;
      const readLibrary = store.libraryPanels;
      const library = readLibrary === undefined ? [] : ((await run("libraryPanels", (call) => readLibrary(call))) ?? []);
      const read = readDashboard(stored.dashboard);
      const saved = resolveLibrary(read.dashboard, library);
      if (live) setState({ stored, saved, dashboard: saved, library, tags: (stored.tags ?? []).join(", "), folder: stored.folder ?? GENERAL_FOLDER, problems: read.problems });
    })();
    void run("list", (call) => store.list(call)).then((list) => {
      if (live) setStarred((list ?? []).flatMap((one) => readCard(one) ?? []).find((card) => card.uid === uid)?.starred);
    });
    if (store.folders !== undefined) {
      const list = store.folders;
      void run("folders", (call) => list(call)).then((values) => {
        if (live) setFolders((values ?? []).flatMap((one) => readFolder(one) ?? []));
      });
    }
    return () => {
      live = false;
    };
  }, [store, run, uid, reload]);
  const recorder = useMemo(() => recordAnswers(props.query), [props.query]);
  useEffect(() => {
    if (!kiosk) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setKiosk(false);
    };
    globalThis.document?.addEventListener("keydown", onKey);
    return () => globalThis.document?.removeEventListener("keydown", onKey);
  }, [kiosk]);
  if (state === undefined) return <div data-screen="open" aria-busy="true" />;
  const tagRead = normalTags(state.tags.split(","));
  const dirty = state.dashboard !== state.saved || state.tags !== (state.stored.tags ?? []).join(", ") || state.folder !== (state.stored.folder ?? GENERAL_FOLDER);
  const save = async (dashboard: Dashboard, extra: { readonly message?: string; readonly restored?: number } = {}): Promise<void> => {
    if ("problem" in tagRead) return;
    const saved = await run("save", (call) => store.save({ uid, dashboard, tags: tagRead.tags, ...(state.folder === GENERAL_FOLDER ? {} : { folder: state.folder }), version: state.stored.version, ...extra }, call));
    if (saved === undefined) return;
    setNote(extra.restored === undefined ? `Saved as version ${saved.version}.` : `Version ${extra.restored} is back as version ${saved.version}.`);
    setReload((n) => n + 1);
  };
  const star = async (): Promise<void> => {
    if (store.star === undefined || starred === undefined) return;
    const write = store.star;
    const done = await run("star", (call) => write(uid, !starred, call).then(() => true));
    if (done === true) setStarred(!starred);
  };
  const view = (
    <DashboardView
      query={recorder.query}
      dashboard={state.dashboard}
      range={props.range}
      theme={theme}
      traceparent={props.traceparent}
      onFailure={props.onFailure}
      onChange={(dashboard) => setState((now) => (now === undefined ? now : { ...now, dashboard }))}
      clock={props.clock}
      now={props.now}
      kiosk={kiosk}
    />
  );
  if (kiosk)
    return (
      <div data-screen="open" data-kiosk="" style={{ display: "grid", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <h2 style={{ margin: 0, fontSize: theme.typography.h4.fontSize, flex: "1 1 auto" }}>{state.dashboard.title}</h2>
          <Button size="sm" variant="secondary" fill="text" icon="times" onClick={() => setKiosk(false)}>
            Exit kiosk (Escape)
          </Button>
        </div>
        {view}
      </div>
    );
  return (
    <div data-screen="open" style={{ display: "grid", gap: 8 }}>
      <div role="toolbar" aria-label="Dashboard" style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <Button size="sm" variant="secondary" icon="arrow-left" onClick={() => go({ kind: "list" })}>
          Dashboards
        </Button>
        {store.star === undefined || starred === undefined ? null : (
          <IconButton name={starred ? "favorite" : "star"} aria-pressed={starred} aria-label={starred ? "Remove the star" : "Star this dashboard"} onClick={() => void star()} />
        )}
        <FolderSelect label="Folder of the dashboard" value={state.folder} folders={folders} theme={theme} onChange={(folder) => setState({ ...state, folder })} />
        <div style={{ flex: "1 1 160px" }}>
          <Input aria-label="Tags" placeholder="Tags, with commas between them" value={state.tags} onChange={(event) => setState({ ...state, tags: event.currentTarget.value })} invalid={"problem" in tagRead} />
        </div>
        <Button size="sm" icon="save" disabled={!dirty || "problem" in tagRead} onClick={() => void save(state.dashboard)}>
          Save
        </Button>
        <Button size="sm" variant={tool === "export" ? "primary" : "secondary"} icon="download-alt" aria-pressed={tool === "export"} onClick={() => setTool(tool === "export" ? "none" : "export")}>
          Export
        </Button>
        {store.versions === undefined ? null : (
          <Button size="sm" variant={tool === "versions" ? "primary" : "secondary"} icon="history" aria-pressed={tool === "versions"} onClick={() => setTool(tool === "versions" ? "none" : "versions")}>
            Versions
          </Button>
        )}
        {store.saveSnapshot === undefined ? null : (
          <Button size="sm" variant={tool === "snapshot" ? "primary" : "secondary"} icon="camera" aria-pressed={tool === "snapshot"} onClick={() => setTool(tool === "snapshot" ? "none" : "snapshot")}>
            Snapshot
          </Button>
        )}
        <Button size="sm" variant="secondary" icon="monitor" onClick={() => setKiosk(true)}>
          Kiosk
        </Button>
      </div>
      {"problem" in tagRead ? <span role="alert">{tagRead.problem}</span> : null}
      {note === undefined ? null : (
        <span role="status" style={{ color: c.muted }}>
          {note}
        </span>
      )}
      {state.problems.length === 0 ? null : (
        <Alert severity="warning" title="Some parts of the dashboard are not shown">
          <ul style={{ margin: 0, paddingLeft: 16 }}>
            {state.problems.slice(0, 10).map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </Alert>
      )}
      {tool === "export" ? <ExportTool {...props} state={state} tags={"problem" in tagRead ? [] : tagRead.tags} /> : null}
      {tool === "versions" ? <VersionsTool {...props} state={state} onRestore={(dashboard, version) => void save(dashboard, { restored: version, message: `Restore of version ${version}` })} /> : null}
      {tool === "snapshot" ? <SnapshotTool {...props} state={state} answers={recorder.answers} /> : null}
      {view}
    </div>
  );
};

/** The export of a dashboard as the JSON model of Grafana */
const ExportTool = ({ state, tags, rangeId, download, uid }: ScreenProps & { readonly uid: string; readonly state: OpenState; readonly tags: readonly string[] }): ReactNode => {
  const text = useMemo(
    () => JSON.stringify(toGrafana(state.dashboard, { uid, tags, range: rangeId, version: state.stored.version, library: state.library }), null, 2),
    [state.dashboard, state.library, state.stored.version, uid, tags, rangeId],
  );
  const name = `${state.dashboard.title.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "") || "dashboard"}.json`;
  return (
    <section aria-label="Export" style={{ display: "grid", gap: 8 }}>
      <p style={{ margin: 0 }}>The JSON model of Grafana. The import of Grafana asks for a data source of each kind.</p>
      <TextArea aria-label="The Grafana JSON of the dashboard" readOnly rows={8} value={text} />
      <div>
        <Button icon="download-alt" onClick={() => (download ?? browserDownload)(name, text)}>
          {`Download ${name}`}
        </Button>
      </div>
    </section>
  );
};

/** The versions of a dashboard: the list, the diff of a version with the open dashboard, and the restore */
const VersionsTool = (props: ScreenProps & { readonly uid: string; readonly state: OpenState; readonly onRestore: (dashboard: Dashboard, version: number) => void }): ReactNode => {
  const { store, run, uid, state, theme } = props;
  const c = colorsOf(theme);
  const [versions, setVersions] = useState<DashboardVersion[] | undefined>(undefined);
  const [diff, setDiff] = useState<{ readonly version: number; readonly dashboard: Dashboard; readonly words: readonly string[] } | undefined>(undefined);
  useEffect(() => {
    if (store.versions === undefined) return;
    const list = store.versions;
    void run("versions", (call) => list(uid, call)).then((values) => setVersions(versionList(values ?? [])));
  }, [store, run, uid, state.stored.version]);
  const compare = async (version: number): Promise<void> => {
    if (store.version === undefined) return;
    const at = store.version;
    const value = await run("version", (call) => at(uid, version, call));
    if (value === undefined) return;
    const old = resolveLibrary(readDashboard(value).dashboard, state.library);
    setDiff({ version, dashboard: old, words: diffWords(old, state.dashboard) });
  };
  const timeText = (ms: number): string => new Date(ms).toISOString().replace("T", " ").slice(0, 16);
  return (
    <section aria-label="Versions" style={{ display: "grid", gap: 8 }}>
      {versions === undefined ? null : versions.length === 0 ? (
        <span style={{ color: c.muted }}>The store has no version of this dashboard.</span>
      ) : (
        <ol style={{ margin: 0, paddingLeft: 0, listStyle: "none", display: "grid", gap: 2 }}>
          {versions.map((one) => (
            <li key={one.version} data-version={one.version} style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
              <strong>{`Version ${one.version}`}</strong>
              <span style={{ color: c.muted }}>{`${timeText(one.atMs)} UTC${one.by === "" ? "" : `, ${one.by}`}`}</span>
              <span style={{ flex: "1 1 auto" }}>{one.restored === undefined ? (one.message ?? "") : `Restore of version ${one.restored}`}</span>
              {one.version === state.stored.version ? (
                <span style={{ color: c.muted }}>The head</span>
              ) : store.version === undefined ? null : (
                <Button size="sm" variant="secondary" onClick={() => void compare(one.version)}>
                  {`Compare version ${one.version}`}
                </Button>
              )}
            </li>
          ))}
        </ol>
      )}
      {diff === undefined ? null : (
        <div data-testid="version-diff" style={{ display: "grid", gap: 4, borderLeft: `3px solid ${c.border}`, paddingLeft: 8 }}>
          <strong>{`The changes from version ${diff.version} to the open dashboard`}</strong>
          {diff.words.length === 0 ? (
            <span>No change.</span>
          ) : (
            <ul style={{ margin: 0, paddingLeft: 16 }}>
              {diff.words.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          )}
          <div>
            <Button size="sm" variant="destructive" icon="history-alt" onClick={() => props.onRestore(diff.dashboard, diff.version)}>
              {`Restore version ${diff.version}`}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
};

/** The snapshot of a dashboard: the panels with the data that they show now, kept by the store, with a link */
const SnapshotTool = (props: ScreenProps & { readonly state: OpenState; readonly answers: () => Readonly<Record<string, SnapshotAnswer>> }): ReactNode => {
  const { store, run, state, range } = props;
  const [life, setLife] = useState(SNAPSHOT_LIVES[2]?.ms ?? 0);
  const [result, setResult] = useState<{ readonly url: string } | { readonly problem: string } | undefined>(undefined);
  const theme = props.theme;
  const c = colorsOf(theme);
  const take = async (): Promise<void> => {
    if (store.saveSnapshot === undefined) return;
    const write = store.saveSnapshot;
    const snapshot = makeSnapshot({ dashboard: state.dashboard, range, answers: props.answers(), atMs: (props.now ?? Date.now)(), lifeMs: life });
    if ("problem" in snapshot) {
      setResult(snapshot);
      return;
    }
    const saved = await run("saveSnapshot", (call) => write(snapshot, call));
    if (saved !== undefined) setResult(saved);
  };
  return (
    <section aria-label="Snapshot" style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
      <span>A snapshot keeps the panels with the data that they show now. Its link opens with no query.</span>
      <select aria-label="The life of the snapshot" value={life} onChange={(event) => setLife(Number(event.currentTarget.value))} style={{ height: 32, padding: "0 8px", background: c.canvas, color: c.text, border: `1px solid ${c.border}`, borderRadius: 2 }}>
        {SNAPSHOT_LIVES.map((one) => (
          <option key={one.ms} value={one.ms}>
            {one.label}
          </option>
        ))}
      </select>
      <Button icon="camera" onClick={() => void take()}>
        Take snapshot
      </Button>
      {result === undefined ? null : "problem" in result ? (
        <span role="alert">{result.problem}</span>
      ) : (
        <a data-testid="snapshot-link" href={result.url} style={{ color: c.link, overflowWrap: "anywhere" }}>
          {result.url}
        </a>
      )}
    </section>
  );
};

/** A playlist in the kiosk mode: each dashboard for the interval of the playlist, then the next one, from the start again after the last */
const PlayScreen = (props: ScreenProps & { readonly playlist: Playlist }): ReactNode => {
  const { store, run, go, playlist, theme } = props;
  const [order, setOrder] = useState<string[] | undefined>(undefined);
  const [index, setIndex] = useState(0);
  const [shown, setShown] = useState<Dashboard | undefined>(undefined);
  const [paused, setPaused] = useState(false);
  const clock = props.clock ?? realClock;
  useEffect(() => {
    void run("list", (call) => store.list(call)).then((list) => setOrder(playlistOrder(playlist, (list ?? []).flatMap((one) => readCard(one) ?? []))));
  }, [store, run, playlist]);
  const uid = order === undefined || order.length === 0 ? undefined : order[index % order.length];
  useEffect(() => {
    if (uid === undefined) return undefined;
    let live = true;
    void (async () => {
      const stored = await run("load", (call) => store.load(uid, call));
      if (stored === undefined || !live) return;
      const readLibrary = store.libraryPanels;
      const library = readLibrary === undefined ? [] : ((await run("libraryPanels", (call) => readLibrary(call))) ?? []);
      if (live) setShown(resolveLibrary(readDashboard(stored.dashboard).dashboard, library));
    })();
    return () => {
      live = false;
    };
  }, [store, run, uid]);
  useEffect(() => {
    if (order === undefined || order.length < 2 || paused) return undefined;
    return clock.after(playlistStepMs(playlist), () => setIndex((n) => (n + 1) % order.length));
  }, [clock, order, playlist, index, paused]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") go({ kind: "list" });
    };
    globalThis.document?.addEventListener("keydown", onKey);
    return () => globalThis.document?.removeEventListener("keydown", onKey);
  }, [go]);
  const count = order?.length ?? 0;
  return (
    <div data-screen="play" data-kiosk="" style={{ display: "grid", gap: 8 }}>
      <div role="toolbar" aria-label="Playlist" style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <h2 style={{ margin: 0, fontSize: theme.typography.h4.fontSize, flex: "1 1 auto" }}>{shown === undefined ? playlist.name : `${shown.title}`}</h2>
        <span data-testid="play-place">{count === 0 ? "" : `${(index % count) + 1} of ${count}`}</span>
        <IconButton name="step-backward" aria-label="The dashboard before" disabled={count < 2} onClick={() => setIndex((n) => (n - 1 + count) % Math.max(1, count))} />
        <IconButton name={paused ? "play" : "pause"} aria-label={paused ? "Play" : "Pause"} aria-pressed={paused} onClick={() => setPaused((on) => !on)} />
        <IconButton name="forward" aria-label="The next dashboard" disabled={count < 2} onClick={() => setIndex((n) => (n + 1) % Math.max(1, count))} />
        <Button size="sm" variant="secondary" fill="text" icon="times" onClick={() => go({ kind: "list" })}>
          Stop (Escape)
        </Button>
      </div>
      {order !== undefined && count === 0 ? (
        <EmptyState variant="not-found" message="The playlist has no dashboard that you can see" />
      ) : shown === undefined ? null : (
        <DashboardView
          key={uid}
          query={props.query}
          dashboard={shown}
          range={props.range}
          theme={theme}
          traceparent={props.traceparent}
          onFailure={props.onFailure}
          clock={props.clock}
          now={props.now}
          kiosk
        />
      )}
    </div>
  );
};
