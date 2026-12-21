/**
 * The store adapter of the manager of many dashboards, as types with no React. The page gives a store, for example as
 * calls of its procedures. The manager has no store of its own.
 */
import type { Dashboard } from "./dashboard.ts";
import type { DashboardFolder, LibraryPanel, Snapshot } from "./dashboard-manage.ts";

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
  /**
   * The uid of the dashboard, or undefined for a new dashboard with a new uid from the store. A new dashboard from a
   * Grafana file has the uid of the file.
   */
  readonly uid?: string | undefined;
  readonly dashboard: Dashboard;
  readonly tags: readonly string[];
  readonly folder?: string | undefined;
  /**
   * The version that the writer read, or undefined for a new dashboard. The store refuses a save of an old version. The
   * store also refuses a save with no version and the uid of a dashboard that it has, so a new dashboard does not
   * write over another one.
   */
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
