import type { FakeHostOptions } from "@mark1russell7/service/testing";
import { fakeHost } from "@mark1russell7/service/testing";
import { createPrinter } from "@mark1russell7/text/print";
import { describe, expect, it } from "vitest";
import { LAUNCH_RECORD_FILE, LAUNCHER_FILE, LAUNCHER_TEXT } from "./launch.ts";
import { RESTART_POLL_MS, SERVICE_NAME, discoveryHandle, serviceCommand, sinkDiscoveryPath, sinkServiceSpec } from "./service.ts";

const PROGRAM = { program: "Z:\\node\\node.exe", entry: "Z:\\npm\\otel-sink\\dist\\main.js" };
const ENV = "Z:\\home\\.otel-sink\\sink.env";
const TASK_FILE = "Z:\\home\\.otel-sink\\otel-sink.task.xml";
const LAUNCHER = `Z:\\home\\.otel-sink\\${LAUNCHER_FILE}`;
const LAUNCH_RECORD = `Z:\\home\\.otel-sink\\${LAUNCH_RECORD_FILE}`;
const DISCOVERY = "Z:\\home\\.otel-sink\\otel-sink.json";
const SINK_PID = 4242;
const SINK_START = Date.parse("2026-12-01T08:54:00Z");

/** This function gives the discovery file of a sink with the process SINK_PID, as the sink writes it. */
const sinkRecord = (): string =>
  `${JSON.stringify({ pid: SINK_PID, startedAt: new Date(SINK_START).toISOString(), port: 4318, url: "http://127.0.0.1:4318/" }, null, 2)}\n`;

const windows = (options: FakeHostOptions = {}) =>
  fakeHost({ platform: "win32", env: { SystemRoot: "Z:\\Windows" }, user: "HOST\\test", homeDir: "Z:\\home", ...options });

/** This function gives a printer and the text that it wrote. */
const capture = () => {
  const lines: string[] = [];
  const sink = { write: (text: string) => lines.push(text) };
  return { printer: createPrinter({ out: sink, err: sink }), text: () => lines.join("") };
};

const calls = (host: { commands: ReadonlyArray<{ file: string; args: readonly string[] }> }): string[] =>
  host.commands.map((command) => [command.file, ...command.args].join(" "));

const taskXml = (host: ReturnType<typeof windows>): string => {
  const bytes = host.files.get(TASK_FILE);
  if (!(bytes instanceof Uint8Array)) throw new Error("the task file is not bytes");
  return new TextDecoder("utf-16le").decode(bytes.slice(2));
};

describe("sinkServiceSpec", () => {
  it("starts the entry with Node at logon, again 1 minute after a stop, with its files in the home folder", () => {
    const host = windows();
    expect(sinkServiceSpec(PROGRAM, host.ports)).toMatchObject({
      name: SERVICE_NAME,
      program: PROGRAM.program,
      args: [PROGRAM.entry, "supervise"],
      start: "logon",
      restart: { after: { value: 1, unit: "min" } },
      stateDir: "Z:\\home\\.otel-sink",
    });
  });

  it("starts the supervisor, and gives it the env file for the sink", () => {
    const host = windows();
    expect(sinkServiceSpec({ ...PROGRAM, envFile: ENV }, host.ports).args).toEqual([PROGRAM.entry, "supervise", `--env-file=${ENV}`]);
  });

  it("keeps the discovery file in the folder of the files of the service", () => {
    expect(sinkDiscoveryPath(windows().ports)).toBe(DISCOVERY);
    expect(sinkDiscoveryPath(fakeHost({ platform: "linux", homeDir: "/srv/sink" }).ports)).toBe("/srv/sink/.otel-sink/otel-sink.json");
  });
});

describe("discoveryHandle", () => {
  const text = (value: unknown): string => (value instanceof Uint8Array ? new TextDecoder().decode(value) : String(value));

  it("writes the record of this process at the connect, and removes it at the close", async () => {
    const host = windows({ self: { pid: SINK_PID, startedAt: SINK_START } });
    const handle = discoveryHandle(4318, host.ports);
    await handle.connect(new AbortController().signal);
    expect(JSON.parse(text(host.files.get(DISCOVERY)))).toEqual(JSON.parse(sinkRecord()));
    await handle.close();
    expect(host.files.has(DISCOVERY)).toBe(false);
  });

  it("writes no port for the port 0, because the system gives the port after the record", async () => {
    const host = windows({ self: { pid: SINK_PID, startedAt: SINK_START } });
    await discoveryHandle(0, host.ports).connect(new AbortController().signal);
    expect(JSON.parse(text(host.files.get(DISCOVERY)))).toMatchObject({ pid: SINK_PID, port: null, url: null });
  });

  it("keeps the record of a newer sink at the close", async () => {
    const host = windows({ self: { pid: 7, startedAt: SINK_START } });
    host.files.set(DISCOVERY, sinkRecord());
    await discoveryHandle(4318, host.ports).close();
    expect(text(host.files.get(DISCOVERY))).toBe(sinkRecord());
  });
});

describe("serviceCommand", () => {
  it("installs and starts the task with the env file", async () => {
    const host = windows({ files: { [ENV]: "PORT=4318\n" } });
    const out = capture();
    expect(await serviceCommand(["install", "--env-file", ENV], host.ports, PROGRAM, out.printer)).toBe(0);
    expect(calls(host)).toEqual([`schtasks /Create /TN otel-sink /XML ${TASK_FILE} /F`, "schtasks /Run /TN otel-sink"]);
    expect(taskXml(host)).toContain(`--env-file=${ENV}`);
    expect(out.text()).toContain("otel-sink install: done");
    expect(out.text()).toContain(TASK_FILE);
  });

  it("takes the form --env-file=<path> too", async () => {
    const host = windows({ files: { [ENV]: "PORT=4318\n" } });
    expect(await serviceCommand([`install`, `--env-file=${ENV}`], host.ports, PROGRAM, capture().printer)).toBe(0);
    expect(taskXml(host)).toContain(`--env-file=${ENV}`);
  });

  it("refuses an env file that is relative or that does not exist, and installs nothing", async () => {
    for (const [file, text] of [
      ["sink.env", "not an absolute path"],
      [ENV, "does not exist"],
    ] as const) {
      const host = windows();
      const out = capture();
      expect(await serviceCommand(["install", "--env-file", file], host.ports, PROGRAM, out.printer)).toBe(2);
      expect(out.text()).toContain(text);
      expect(host.commands).toEqual([]);
    }
  });

  it("refuses an unknown action or option, and writes the usage", async () => {
    // test-ports: "--port 1" is data for the refusal of an unknown option. Nothing binds it.
    for (const args of [[], ["reload"], ["start", "--env-file", ENV], ["install", "--port", "1"], ["restart", "--port", "1"]]) {
      const host = windows();
      const out = capture();
      expect(await serviceCommand(args, host.ports, PROGRAM, out.printer)).toBe(2);
      expect(out.text()).toContain("Usage: otel-sink service");
      expect(host.commands).toEqual([]);
    }
  });

  it("stops, starts and removes the task", async () => {
    const host = windows();
    for (const action of ["stop", "start", "uninstall"]) expect(await serviceCommand([action], host.ports, PROGRAM, capture().printer)).toBe(0);
    const made = calls(host);
    expect(made).toContain("schtasks /Change /TN otel-sink /DISABLE");
    expect(made).toContain("schtasks /Change /TN otel-sink /ENABLE");
    expect(made).toContain("schtasks /Delete /TN otel-sink /F");
  });

  it("stops the process of the sink that the discovery file names, because the end of the task leaves it running", async () => {
    // A bug class: on Windows the end of a task does not end its Node process, so the old sink kept the port after a stop.
    for (const action of ["stop", "uninstall"]) {
      const host = windows();
      host.processes.set(SINK_PID, SINK_START);
      host.files.set(DISCOVERY, sinkRecord());
      expect(await serviceCommand([action], host.ports, PROGRAM, capture().printer)).toBe(0);
      expect(calls(host)).toContain(`taskkill /T /F /PID ${SINK_PID}`);
      expect(host.processes.has(SINK_PID)).toBe(false);
    }
  });

  it("stops no process when the discovery file is absent, or names a process that stopped", async () => {
    const absent = windows();
    expect(await serviceCommand(["stop"], absent.ports, PROGRAM, capture().printer)).toBe(0);
    const stale = windows({ files: { [DISCOVERY]: sinkRecord() } });
    expect(await serviceCommand(["stop"], stale.ports, PROGRAM, capture().printer)).toBe(0);
    for (const host of [absent, stale]) expect(calls(host).filter((call) => call.startsWith("taskkill"))).toEqual([]);
    expect(stale.files.has(DISCOVERY)).toBe(false);
  });

  it("tells the process and the port of the running sink in the status", async () => {
    const host = windows();
    host.processes.set(SINK_PID, SINK_START);
    host.files.set(DISCOVERY, sinkRecord());
    const out = capture();
    expect(await serviceCommand(["status"], host.ports, PROGRAM, out.printer)).toBe(0);
    expect(out.text()).toMatch(new RegExp(`instance\\s+process ${SINK_PID}, port 4318`));
  });

  it("gives 1 and the problem when Task Scheduler refuses", async () => {
    const host = windows({ answer: (command) => (command.args[0] === "/Create" ? { code: 1, out: "ERROR: Access is denied.\r\n" } : undefined) });
    const out = capture();
    expect(await serviceCommand(["install"], host.ports, PROGRAM, out.printer)).toBe(1);
    expect(out.text()).toContain("Access is denied");
  });

  it("tells if the task is installed, and its state", async () => {
    const host = windows({ answer: (command) => (command.args[0] === "/Query" ? { code: 1, out: "ERROR: The system cannot find the file specified.\r\n" } : undefined) });
    const out = capture();
    expect(await serviceCommand(["status"], host.ports, PROGRAM, out.printer)).toBe(0);
    expect(out.text()).toMatch(/installed\s+no/);
  });

  it("writes a systemd unit on Linux", async () => {
    const host = fakeHost({ platform: "linux", homeDir: "/srv/sink" });
    const out = capture();
    const program = { program: "/usr/bin/node", entry: "/usr/lib/node_modules/@mark1russell7/otel-sink/dist/main.js" };
    expect(await serviceCommand(["install"], host.ports, program, out.printer)).toBe(0);
    // The unit names the launcher, and the record of the launcher names the entry.
    expect(host.text("/srv/sink/.config/systemd/user/otel-sink.service")).toContain(`/srv/sink/.otel-sink/${LAUNCHER_FILE}`);
    expect(host.text("/srv/sink/.config/systemd/user/otel-sink.service")).not.toContain(program.entry);
    expect(host.text(`/srv/sink/.otel-sink/${LAUNCH_RECORD_FILE}`)).toContain(program.entry);
  });

  describe("the launcher", () => {
    const NVM = { program: PROGRAM.program, entry: "Z:\\nvm\\v24.21.0\\node_modules\\@mark1russell7\\otel-sink\\dist\\main.js" };
    const NEW_ENTRY = "Z:\\node\\node_modules\\@mark1russell7\\otel-sink\\dist\\main.js";
    const status = async (host: ReturnType<typeof windows>) => {
      const out = capture();
      return { code: await serviceCommand(["status"], host.ports, NVM, out.printer), text: out.text() };
    };

    it("puts no path of a Node version in the task: a switch of the version broke the task", async () => {
      const host = windows();
      expect(await serviceCommand(["install"], host.ports, NVM, capture().printer)).toBe(0);
      expect(taskXml(host)).toContain(LAUNCHER);
      expect(taskXml(host)).not.toContain("v24.21.0");
      expect(host.text(LAUNCHER)).toBe(LAUNCHER_TEXT);
      expect(JSON.parse(host.text(LAUNCH_RECORD) ?? "")).toEqual({ program: NVM.program, entries: [NVM.entry, NEW_ENTRY] });
    });

    it("tells the entry in the status, and gives 1 with the missing files when the service cannot start", async () => {
      const host = windows({ files: { [NVM.program]: "node", [NVM.entry]: "main" } });
      await serviceCommand(["install"], host.ports, NVM, capture().printer);
      const before = await status(host);
      expect(before.code).toBe(0);
      expect(before.text).toContain(NVM.entry);
      expect(before.text).not.toContain("missing");

      host.files.delete(NVM.entry);
      const gone = await status(host);
      expect(gone.code).toBe(1);
      expect(gone.text).toContain(`the service cannot start, because these files are missing: ${NVM.entry}, ${NEW_ENTRY}`);

      // An install of the package in the new version repairs the service with no new install of the task.
      host.files.set(NEW_ENTRY, "main");
      const after = await status(host);
      expect(after.code).toBe(0);
      expect(after.text).toContain(`${NEW_ENTRY} (missing: ${NVM.entry})`);
    });

    it("tells that an older version installed the service, and shows no entry for a service that is not installed", async () => {
      const old = await status(windows());
      expect([old.code, old.text.includes("unknown (an older version installed the service)")]).toEqual([0, true]);
      const absent = await status(windows({ answer: (command) => (command.args[0] === "/Query" ? { code: 1, out: "ERROR: The system cannot find the file specified.\r\n" } : undefined) }));
      expect([absent.code, absent.text.includes("entry")]).toEqual([0, false]);
    });

    it("removes the launcher at the uninstall, and keeps it when the task stays", async () => {
      const host = windows();
      await serviceCommand(["install"], host.ports, NVM, capture().printer);
      expect(await serviceCommand(["uninstall"], host.ports, NVM, capture().printer)).toBe(0);
      expect([host.files.has(LAUNCHER), host.files.has(LAUNCH_RECORD)]).toEqual([false, false]);
      const refused = windows({ answer: (command) => (command.args[0] === "/Delete" ? { code: 1, out: "ERROR: Access is denied.\r\n" } : undefined) });
      await serviceCommand(["install"], refused.ports, NVM, capture().printer);
      expect(await serviceCommand(["uninstall"], refused.ports, NVM, capture().printer)).toBe(1);
      expect(refused.files.has(LAUNCHER)).toBe(true);
    });

    it("installs no task when the launcher cannot be written", async () => {
      const host = windows();
      host.failFiles = (operation, path) => operation === "write" && path === LAUNCHER;
      expect(await serviceCommand(["install"], host.ports, NVM, capture().printer)).toBe(1);
      expect(host.commands).toEqual([]);
    });
  });

  describe("restart", () => {
    const HEALTH = "http://127.0.0.1:4328/api/health";
    const health = (pid: number, version: string): string => JSON.stringify({ version, pid, startedAt: "2026-12-06T20:09:01.211Z" });

    /** A host with a running sink 0.4.6 on the port of the env file. The run of the task gives the identity `after`. */
    const running = (after: { pid: number; version: string } | null) => {
      const box: { host?: ReturnType<typeof windows> } = {};
      const host = windows({
        files: { [ENV]: "PORT=4328\n" },
        answer: (command) => {
          if (command.args.includes("/Run") && after !== null) box.host?.bodies.set(HEALTH, health(after.pid, after.version));
          return undefined;
        },
      });
      box.host = host;
      host.processes.set(SINK_PID, SINK_START);
      host.files.set(DISCOVERY, sinkRecord());
      host.http.set(HEALTH, 200);
      host.bodies.set(HEALTH, health(SINK_PID, "0.4.6"));
      return host;
    };

    /** This function runs a command, and moves the fake clock until the command ends. */
    const settle = async (host: ReturnType<typeof windows>, run: Promise<number>): Promise<number> => {
      let code: number | undefined;
      void run.then((value) => (code = value));
      for (let step = 0; step < 200 && code === undefined; step += 1) await host.clock.advance(RESTART_POLL_MS);
      return code ?? -1;
    };

    it("stops the tree, starts the task, and prints the old pid, the new pid and the version as its last line", async () => {
      const host = running({ pid: 5151, version: "0.4.8" });
      const out = capture();
      expect(await settle(host, serviceCommand(["restart", "--env-file", ENV], host.ports, { ...PROGRAM, version: "0.4.8" }, out.printer))).toBe(0);
      expect(calls(host)).toContain(`taskkill /T /F /PID ${SINK_PID}`);
      expect(calls(host)).toContain("schtasks /Run /TN otel-sink");
      expect(out.text().trim().split("\n").at(-1)).toContain(`otel-sink restart: old pid ${SINK_PID}, new pid 5151, version 0.4.8`);
    });

    it("fails when the old process still answers: the class of the orphan that keeps the port", async () => {
      const host = running(null);
      const out = capture();
      expect(await settle(host, serviceCommand(["restart", "--env-file", ENV], host.ports, { ...PROGRAM, version: "0.4.8" }, out.printer))).toBe(1);
      expect(out.text()).toContain(`the sink answers with pid ${SINK_PID} and version 0.4.6`);
    });

    it("fails when a new process answers with another version than the installed one", async () => {
      const host = running({ pid: 5151, version: "0.4.6" });
      const out = capture();
      expect(await settle(host, serviceCommand(["restart", "--env-file", ENV], host.ports, { ...PROGRAM, version: "0.4.8" }, out.printer))).toBe(1);
      expect(out.text()).toContain("Expected a pid other than 4242 and version 0.4.8");
    });

    it("reads the port 4318 with no env file, and tells when no sink answers", async () => {
      const host = windows();
      const out = capture();
      expect(await settle(host, serviceCommand(["restart"], host.ports, PROGRAM, out.printer))).toBe(1);
      expect(out.text()).toContain("no sink answers on port 4318");
    });
  });

  it("refuses a platform with no user services", async () => {
    const host = fakeHost({ platform: "darwin", homeDir: "/srv/sink" });
    const out = capture();
    expect(await serviceCommand(["install"], host.ports, { program: "/usr/bin/node", entry: "/x/main.js" }, out.printer)).toBe(1);
    expect(out.text()).toContain("darwin");
  });
});
