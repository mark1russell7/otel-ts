import { superviseGroup } from "@mark1russell7/service/host";
import { fakeHost } from "@mark1russell7/service/testing";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SINK_PORT, sinkPortOf } from "./service.ts";
import { PROFILES } from "./index.ts";
import { SINK_PROGRAM, SUPERVISED_ENV, declareSupervisor, sinkGroupSpec } from "./supervise.ts";

const PROGRAM = { program: "Z:\\node\\node.exe", entry: "Z:\\npm\\otel-sink\\dist\\main.js", port: 4328 };
const ENV = "Z:\\home\\.otel-sink\\sink.env";

const windows = (files: Record<string, string> = {}) =>
  fakeHost({ platform: "win32", env: { SystemRoot: "Z:\\Windows" }, user: "HOST\\test", homeDir: "Z:\\home", files });

describe("sinkGroupSpec", () => {
  it("supervises one program, the sink, with an IPC channel, the mark of a supervised sink and the env file", () => {
    const host = windows();
    expect(sinkGroupSpec({ ...PROGRAM, envFile: ENV }, host.ports)).toEqual({
      name: "otel-sink",
      stateDir: "Z:\\home\\.otel-sink",
      programs: [{ name: SINK_PROGRAM, program: PROGRAM.program, args: [PROGRAM.entry], env: { [SUPERVISED_ENV]: "1" }, envFile: ENV, ipc: true, ready: { probe: { kind: "http", url: "http://127.0.0.1:4328/api/health" }, interval: { value: 250, unit: "ms" }, timeout: { value: 2, unit: "s" }, within: { value: 300, unit: "s" }, grow: { factor: 2, cap: { value: 3600, unit: "s" } } } }],
    });
  });

  it("gives the sink no env file when the service has none", () => {
    expect(sinkGroupSpec(PROGRAM, windows().ports).programs[0]).not.toHaveProperty("envFile");
  });

  it("starts the sink with an IPC channel, and its staged stop sends the message shutdown", async () => {
    const host = windows({ [ENV]: "PORT=4328\n" });
    host.polite = true;
    const group = superviseGroup(sinkGroupSpec({ ...PROGRAM, envFile: ENV }, host.ports), host.ports, { notesInLog: true });
    group.start();
    await vi.waitFor(() => expect(host.children).toHaveLength(1));
    const child = host.children[0];
    expect(child?.request).toMatchObject({ program: PROGRAM.program, args: [PROGRAM.entry], ipc: true });
    expect(child?.request.env).toMatchObject({ [SUPERVISED_ENV]: "1", PORT: "4328" });
    await group.stop();
    expect(child?.sent).toContain("shutdown");
    expect(child?.ended).toBe(true);
  });
});

describe("declareSupervisor", () => {
  // A bug class (0.4.8): the declaration had no policies, so run() threw at the start and the user service stopped at once.
  // describe() is the check of run(): it throws when a policy, the startup budget, the phases or the effect of a second signal is missing.
  for (const [name, profile] of Object.entries(PROFILES)) {
    it(`passes describe() with the profile ${name}`, () => {
      const description = declareSupervisor({ ...PROGRAM, envFile: ENV, profile }, windows().ports).describe();
      expect(description.name).toBe("otel-sink-supervisor");
    });
  }
});

describe("sinkPortOf", () => {
  it("reads the port of the API from the env file", async () => {
    expect(await sinkPortOf(ENV, windows({ [ENV]: "# the live sink\nPORT=4328\n" }).ports)).toBe(4328);
  });

  it("gives the default port with no env file, a file that does not exist, no PORT, or a PORT that is not a port", async () => {
    for (const [envFile, files] of [
      [undefined, {}],
      [ENV, {}],
      [ENV, { [ENV]: "PROFILE=dev\n" }],
      [ENV, { [ENV]: "PORT=http\n" }],
      [ENV, { [ENV]: "PORT=70000\n" }],
    ] as const) {
      expect(await sinkPortOf(envFile, windows(files).ports)).toBe(DEFAULT_SINK_PORT);
    }
  });
});
