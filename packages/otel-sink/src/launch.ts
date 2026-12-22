/**
 * This file makes the launcher of the user service: a small program in the folder of the service (`~/.otel-sink`) that
 * starts the entry of the sink.
 *
 * A bug class: the task named the real path of the entry. With a manager of Node versions, for example nvm, that path is in
 * the folder of one version. After the removal of that version, the task failed each minute. The launcher has a path that
 * no version changes. Its record names the entries to try: the installed entry, then the entry of the global folder of the
 * Node program of the task. That folder has the package again after an install in the new version.
 */
import type { HostPorts } from "@mark1russell7/service/host";
import { joinPath } from "@mark1russell7/service/host";

/** The file name of the launcher in the folder of the service */
export const LAUNCHER_FILE = "otel-sink.launch.mjs";

/** The file name of the record of the launcher, in the same folder */
export const LAUNCH_RECORD_FILE = "otel-sink.launch.json";

/** The record of the launcher */
export interface LaunchRecord {
  /** This path is the path of the Node program of the task or of the unit. */
  readonly program: string;
  /** These paths are the entries of the sink, in the order that the launcher tries them. */
  readonly entries: readonly string[];
}

/**
 * This text is the program of the launcher. It uses only modules of Node.js, because the package can be gone. When no entry
 * exists, it names the entries that it tried, and its exit code is 1.
 */
export const LAUNCHER_TEXT: string = `// \`otel-sink service install\` writes this file, and \`otel-sink service uninstall\` removes it. Do not change it.
// It starts the first entry of ${LAUNCH_RECORD_FILE} that exists. Thus the service starts after a switch of the Node.js version.
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const { entries } = JSON.parse(readFileSync(new URL("./${LAUNCH_RECORD_FILE}", import.meta.url), "utf8"));
const entry = entries.find((path) => existsSync(path));
if (entry === undefined) {
  process.stderr.write(\`otel-sink: no entry of the sink exists: \${entries.join(", ")}. Install the package, then run "otel-sink service install" again.\\n\`);
  process.exitCode = 1;
} else await import(pathToFileURL(entry).href);
`;

/** The path of the entry of the package in a folder `node_modules` */
const PACKAGE_ENTRY = ["@mark1russell7", "otel-sink", "dist", "main.js"];

/**
 * This function gives the entry of the package in the global folder of a Node program, as npm installs it. The folder is
 * `node_modules` next to the program on Windows, and `lib/node_modules` next to the folder `bin` on Linux.
 * @param platform - The platform of the host.
 * @param program - The absolute path of the Node program.
 * @returns The path, or undefined when the program is not in such a folder.
 */
export const globalEntryOf = (platform: string, program: string): string | undefined => {
  if (platform === "win32") {
    const folder = /^(.+)[\\/][^\\/]+$/.exec(program)?.[1];
    return folder === undefined ? undefined : joinPath(platform, folder, "node_modules", ...PACKAGE_ENTRY);
  }
  const prefix = /^(.*)\/bin\/[^/]+$/.exec(program)?.[1];
  return prefix === undefined ? undefined : joinPath(platform, `${prefix}/lib`, "node_modules", ...PACKAGE_ENTRY);
};

/** This function gives the record of an install: the installed entry first, then the entry of the global folder of the Node program. */
export const launchRecordOf = (platform: string, program: string, entry: string): LaunchRecord => {
  const global = globalEntryOf(platform, program);
  return { program, entries: global === undefined || global === entry ? [entry] : [entry, global] };
};

/**
 * This function gives the entry that the supervisor starts as its child. A supervisor that the launcher started gives the
 * launcher again. Thus each start of the sink also finds its entry after a switch of the Node version.
 * @param started - The path of the program of this process: `process.argv[1]`.
 * @param entry - The path of the entry of this process.
 */
export const childEntryOf = (started: string | undefined, entry: string): string => (started !== undefined && /[^\\/]+$/.exec(started)?.[0] === LAUNCHER_FILE ? started : entry);

/** This function writes the launcher and its record in the folder of the service. */
export const writeLauncher = async (folder: string, record: LaunchRecord, ports: Pick<HostPorts, "platform" | "files">): Promise<void> => {
  await ports.files.write(joinPath(ports.platform, folder, LAUNCH_RECORD_FILE), `${JSON.stringify(record, null, 2)}\n`);
  await ports.files.write(joinPath(ports.platform, folder, LAUNCHER_FILE), LAUNCHER_TEXT);
};

/** This function removes the launcher and its record. A file that does not exist is not an error. */
export const removeLauncher = async (folder: string, ports: Pick<HostPorts, "platform" | "files">): Promise<void> => {
  for (const file of [LAUNCHER_FILE, LAUNCH_RECORD_FILE]) await ports.files.remove(joinPath(ports.platform, folder, file));
};

/** The state of the launcher of an installed service */
export type LaunchState =
  /** The folder has no record that this version reads: an older version installed the service. */
  | { readonly kind: "unknown" }
  /** The Node program and an entry exist. `missing` has the entries before it that do not exist. */
  | { readonly kind: "ready"; readonly entry: string; readonly missing: readonly string[] }
  /** The Node program or each entry is missing, so the service cannot start. `paths` has the missing files. */
  | { readonly kind: "missing"; readonly paths: readonly string[] };

/** This function reads the text of a record. A text that is not a record gives undefined. */
const parseRecord = (text: string): LaunchRecord | undefined => {
  try {
    const value = JSON.parse(text) as { program?: unknown; entries?: unknown } | null;
    const { program, entries } = value ?? {};
    return typeof program === "string" && Array.isArray(entries) && entries.every((entry) => typeof entry === "string") ? { program, entries } : undefined;
  } catch {
    return undefined;
  }
};

/** This function tells if the files that the service starts exist: the Node program and one entry of the record. */
export const launchState = async (folder: string, ports: Pick<HostPorts, "platform" | "files">): Promise<LaunchState> => {
  const text = await ports.files.read(joinPath(ports.platform, folder, LAUNCH_RECORD_FILE));
  const record = text === null ? undefined : parseRecord(text);
  if (record === undefined) return { kind: "unknown" };
  const exists = async (path: string): Promise<boolean> => (await ports.files.size(path)) !== null;
  const missing: string[] = [];
  let found: string | undefined;
  for (const entry of record.entries) {
    if (await exists(entry)) {
      found = entry;
      break;
    }
    missing.push(entry);
  }
  const program = (await exists(record.program)) ? [] : [record.program];
  if (found === undefined) return { kind: "missing", paths: [...program, ...missing] };
  return program.length > 0 ? { kind: "missing", paths: program } : { kind: "ready", entry: found, missing };
};
