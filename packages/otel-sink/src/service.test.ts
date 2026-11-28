import type { FakeHostOptions } from "@mark1russell7/service/testing";
import { fakeHost } from "@mark1russell7/service/testing";
import { createPrinter } from "@mark1russell7/text/print";
import { describe, expect, it } from "vitest";
import { SERVICE_NAME, serviceCommand, sinkServiceSpec } from "./service.ts";

const PROGRAM = { program: "Z:\\node\\node.exe", entry: "Z:\\npm\\otel-sink\\dist\\main.js" };
const ENV = "Z:\\home\\.otel-sink\\sink.env";
const TASK_FILE = "Z:\\home\\.otel-sink\\otel-sink.task.xml";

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
      args: [PROGRAM.entry],
      start: "logon",
      restart: { after: { value: 1, unit: "min" } },
      stateDir: "Z:\\home\\.otel-sink",
    });
  });

  it("gives Node the env file before the entry, because Node reads its own options first", () => {
    const host = windows();
    expect(sinkServiceSpec({ ...PROGRAM, envFile: ENV }, host.ports).args).toEqual([`--env-file=${ENV}`, PROGRAM.entry]);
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
    for (const args of [[], ["restart"], ["start", "--env-file", ENV], ["install", "--port", "1"]]) {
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
    expect(host.text("/srv/sink/.config/systemd/user/otel-sink.service")).toContain(program.entry);
  });

  it("refuses a platform with no user services", async () => {
    const host = fakeHost({ platform: "darwin", homeDir: "/srv/sink" });
    const out = capture();
    expect(await serviceCommand(["install"], host.ports, { program: "/usr/bin/node", entry: "/x/main.js" }, out.printer)).toBe(1);
    expect(out.text()).toContain("darwin");
  });
});
