/**
 * The start of the write-ahead log on a thread of its own. After a full copy of the log, the next write starts the log
 * again, and SQLite syncs the new header on the thread of that write. On a slow disk that sync took up to 214 ms in CI.
 * `node:sqlite` is synchronous, so the same write on the main thread stops the event loop for that time.
 *
 * The thread stays idle between two starts. It opens its connection at each start and closes it after, so it holds no
 * file between two starts.
 */
import { Worker } from "node:worker_threads";

/** The time that a start waits for the write lock of the file, in milliseconds: the same as the other writers of the store */
const BUSY_TIMEOUT_MS = 5000;

/**
 * The module of the thread. The smallest write that adds a page to the log sets `user_version` to its own value: SQLite
 * writes the page also when the value is the same. The read and the write are in one transaction with the write lock, so
 * no migration comes between them. It is a text and not a function, because the thread has no loader of TypeScript.
 */
const THREAD = `
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
// This module has no folder, so it finds the package from the module of the main thread.
const home = createRequire(workerData.from).resolve("@mark1russell7/sqlite");
const { openDatabase, transaction, userVersion } = await import(pathToFileURL(home).href);
const start = () => {
  const db = openDatabase(workerData.path, { wal: false, synchronous: "NORMAL", busyTimeoutMs: workerData.busyTimeoutMs, autocheckpointPages: 0 });
  try {
    transaction(db, () => db.exec("PRAGMA user_version = " + userVersion(db)));
  } finally {
    db.close();
  }
};
parentPort.on("message", () => {
  let fault;
  try {
    start();
  } catch (error) {
    fault = String(error?.message ?? error);
  }
  parentPort.postMessage({ fault });
});
parentPort.postMessage({ ready: true });
`;

/** What the thread sends: one `ready` when it can take a start, then one answer for each start */
interface ThreadMessage {
  readonly ready?: boolean;
  /** The text of the error of a start that failed */
  readonly fault?: string | undefined;
}

/** The thread that starts the write-ahead log of one file */
export interface LogStarter {
  /** This promise resolves when the thread runs. It rejects when the thread does not start. */
  readonly ready: Promise<void>;
  /** This method does one write that starts the log. It rejects when the write fails, or when the thread ended. */
  start(): Promise<void>;
  /** This method ends the thread. The promise resolves when the thread holds no file. */
  stop(): Promise<void>;
}

/** This function starts the thread for the file at an absolute path. The thread keeps the process alive until `stop`. */
export const startLogStarter = (path: string): LogStarter => {
  const thread = new Worker(new URL(`data:text/javascript,${encodeURIComponent(THREAD)}`), {
    workerData: { path, busyTimeoutMs: BUSY_TIMEOUT_MS, from: import.meta.url },
    env: {},
    execArgv: [],
  });
  const waiting: { readonly resolve: () => void; readonly reject: (error: Error) => void }[] = [];
  let ended: Error | undefined;
  const answer = (): Promise<void> =>
    new Promise((resolve, reject) => {
      if (ended === undefined) waiting.push({ resolve, reject });
      else reject(ended);
    });
  const end = (error: Error): void => {
    ended ??= error;
    for (const each of waiting.splice(0)) each.reject(ended);
  };
  // The thread answers in the order of the messages, and its first message is `ready`.
  const ready = answer();
  // A caller that does not read `ready` gets the error from `start`.
  ready.catch(() => undefined);
  thread.on("message", ({ fault }: ThreadMessage) => {
    const first = waiting.shift();
    if (fault === undefined) first?.resolve();
    else first?.reject(new Error(fault));
  });
  thread.on("error", (error: unknown) => end(error instanceof Error ? error : new Error(String(error))));
  thread.on("exit", () => end(new Error("the thread that starts the log ended")));
  return {
    ready,
    start() {
      const answered = answer();
      if (ended === undefined) thread.postMessage("start");
      return answered;
    },
    async stop() {
      await thread.terminate();
    },
  };
};
