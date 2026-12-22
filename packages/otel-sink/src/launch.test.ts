import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fakeHost } from "@mark1russell7/service/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { childEntryOf, globalEntryOf, LAUNCH_RECORD_FILE, LAUNCHER_FILE, LAUNCHER_TEXT, launchRecordOf, launchState, removeLauncher, writeLauncher } from "./launch.ts";

const NODE = "Z:\\node\\node.exe";
const OLD = "Z:\\nvm\\v24.21.0\\node_modules\\@mark1russell7\\otel-sink\\dist\\main.js";
const GLOBAL = "Z:\\node\\node_modules\\@mark1russell7\\otel-sink\\dist\\main.js";
const FOLDER = "Z:\\home\\.otel-sink";

describe("globalEntryOf", () => {
  it("gives the entry of the package in the global folder of the Node program", () => {
    expect(globalEntryOf("win32", NODE)).toBe(GLOBAL);
    expect(globalEntryOf("linux", "/usr/local/bin/node")).toBe("/usr/local/lib/node_modules/@mark1russell7/otel-sink/dist/main.js");
    expect(globalEntryOf("linux", "/bin/node")).toBe("/lib/node_modules/@mark1russell7/otel-sink/dist/main.js");
  });

  it("gives no entry for a program in no such folder", () => {
    expect(globalEntryOf("linux", "/opt/node")).toBeUndefined();
    expect(globalEntryOf("win32", "node.exe")).toBeUndefined();
  });
});

describe("launchRecordOf", () => {
  it("has the installed entry first, and one entry when the two are the same", () => {
    expect(launchRecordOf("win32", NODE, OLD)).toEqual({ program: NODE, entries: [OLD, GLOBAL] });
    expect(launchRecordOf("win32", NODE, GLOBAL).entries).toEqual([GLOBAL]);
    expect(launchRecordOf("linux", "/opt/node", "/x/main.js").entries).toEqual(["/x/main.js"]);
  });
});

describe("childEntryOf", () => {
  it("gives the launcher when the launcher started the process, and else the entry", () => {
    for (const launcher of [`${FOLDER}\\${LAUNCHER_FILE}`, `/srv/sink/.otel-sink/${LAUNCHER_FILE}`]) expect(childEntryOf(launcher, OLD)).toBe(launcher);
    for (const other of [OLD, undefined, `/srv/${LAUNCHER_FILE}/main.js`]) expect(childEntryOf(other, OLD)).toBe(OLD);
  });
});

describe("launchState", () => {
  const host = async (files: readonly string[]) => {
    const made = fakeHost({ platform: "win32", homeDir: "Z:\\home", files: Object.fromEntries(files.map((file) => [file, "x"])) });
    await writeLauncher(FOLDER, launchRecordOf("win32", NODE, OLD), made.ports);
    return made;
  };

  it("names the entry that the launcher starts, and the entries before it that are missing", async () => {
    expect(await launchState(FOLDER, (await host([NODE, OLD, GLOBAL])).ports)).toEqual({ kind: "ready", entry: OLD, missing: [] });
    expect(await launchState(FOLDER, (await host([NODE, GLOBAL])).ports)).toEqual({ kind: "ready", entry: GLOBAL, missing: [OLD] });
  });

  it("names each missing file when the service cannot start", async () => {
    expect(await launchState(FOLDER, (await host([NODE])).ports)).toEqual({ kind: "missing", paths: [OLD, GLOBAL] });
    expect(await launchState(FOLDER, (await host([OLD])).ports)).toEqual({ kind: "missing", paths: [NODE] });
    expect(await launchState(FOLDER, (await host([])).ports)).toEqual({ kind: "missing", paths: [NODE, OLD, GLOBAL] });
  });

  it("is unknown with no record, or with a text that is not a record", async () => {
    const made = await host([NODE, OLD]);
    for (const text of ["{", "null", "{}", '{"program":1,"entries":[]}', '{"program":"a","entries":[1]}']) {
      made.files.set(`${FOLDER}\\${LAUNCH_RECORD_FILE}`, text);
      expect(await launchState(FOLDER, made.ports)).toEqual({ kind: "unknown" });
    }
    await removeLauncher(FOLDER, made.ports);
    expect([...made.files.keys()].sort()).toEqual([NODE, OLD].sort());
    expect(await launchState(FOLDER, made.ports)).toEqual({ kind: "unknown" });
  });
});

describe("the launcher in a Node process", () => {
  let folder = "";
  beforeEach(() => (folder = mkdtempSync(join(tmpdir(), "sink-launch-"))));
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  /** This function writes an entry that prints its name and the words of its command line. */
  const entry = (name: string): string => {
    const file = join(folder, name, "main.js");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(join(folder, name, "package.json"), '{"type":"module"}');
    writeFileSync(file, `await Promise.resolve();\nconsole.log(JSON.stringify([${JSON.stringify(name)}, ...process.argv.slice(2)]));\n`);
    return file;
  };
  /** Node reads each `--env-file` of its command line, also after the program. Thus the file must exist. */
  const envFile = (): string => {
    const file = join(folder, "sink a.env");
    writeFileSync(file, "PORT=4318\n");
    return `--env-file=${file}`;
  };
  const launch = (entries: readonly string[]) => {
    writeFileSync(join(folder, LAUNCHER_FILE), LAUNCHER_TEXT);
    writeFileSync(join(folder, LAUNCH_RECORD_FILE), JSON.stringify({ program: process.execPath, entries }));
    return spawnSync(process.execPath, [join(folder, LAUNCHER_FILE), "supervise", envFile()], { encoding: "utf8", env: {} });
  };

  it("starts the installed entry with the words of the service", () => {
    const run = launch([entry("v24 a"), entry("v26")]);
    expect([run.status, run.stderr]).toEqual([0, ""]);
    expect(JSON.parse(run.stdout)).toEqual(["v24 a", "supervise", envFile()]);
  });

  it("starts the next entry when the folder of the old Node version is gone", () => {
    expect(JSON.parse(launch([join(folder, "gone", "main.js"), entry("v26")]).stdout)[0]).toBe("v26");
  });

  it("gives 1 and names the entries when no entry exists", () => {
    const gone = join(folder, "gone", "main.js");
    const run = launch([gone]);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(gone);
    expect(run.stderr).toContain("otel-sink service install");
  });
});
