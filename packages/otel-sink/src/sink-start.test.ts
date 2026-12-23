/** The start of a sink on a port that another server holds, and the ports of `startSink` and `startCommand` */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { embeddedProcess, localDev } from "@mark1russell7/service";
import { afterEach, describe, expect, it } from "vitest";
import { declare } from "./index.ts";
import { startCommand, startSink, stopCommand } from "../test/sink.test-util.ts";

const undo: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const each of undo.splice(0).reverse()) await each();
});

/** This function gives the port of a server that holds it until the end of the test. */
const heldPort = async (): Promise<number> => {
  const holder = createServer();
  await new Promise<void>((resolve, reject) => {
    holder.once("error", reject);
    holder.listen(0, () => resolve());
  });
  undo.push(() => new Promise((resolve) => holder.close(resolve)));
  return (holder.address() as AddressInfo).port;
};

const status = async (port: number, path: string): Promise<number> => (await fetch(`http://127.0.0.1:${String(port)}${path}`)).status;

describe("the start of the sink on a port that another server holds", () => {
  // A bug class: a test took a free port, closed it and gave it to the sink. Another test took the port first. run()
  // resolved, no test read the state, and the first request of the test failed with ECONNREFUSED.
  it.each(["port", "probePort"] as const)("resolves run() with a service that is not running and that names the cause: %s", async (name) => {
    const taken = await heldPort();
    const life = await declare({ port: 0, probePort: 0, [name]: taken, profile: localDev, path: ":memory:" }).run({ process: embeddedProcess() });
    expect(life.state).not.toBe("running");
    expect(life.errors.join("\n")).toMatch(new RegExp(`the startup failed: .*EADDRINUSE.*:${String(taken)}`));
    expect(await life.done).toBe(1);
  });
});

describe("startSink", () => {
  it("gives the real ports of the API and of the probes, also for two sinks at a time", async () => {
    const first = await startSink({ profile: localDev, path: ":memory:" });
    undo.push(() => first.life.shutdown("the test ended"));
    const second = await startSink({ profile: localDev, path: ":memory:" });
    undo.push(() => second.life.shutdown("the test ended"));
    expect(new Set([first.port, first.probePort, second.port, second.probePort]).size).toBe(4);
    for (const { port, probePort } of [first, second]) {
      expect([await status(port, "/api/health"), await status(probePort, "/readiness")]).toEqual([200, 200]);
    }
  });

  it("rejects with the cause when the sink does not start", async () => {
    const discovery = {
      connect: () => {
        throw new Error("no place for the file");
      },
      close: () => undefined,
    };
    await expect(startSink({ profile: localDev, path: ":memory:", discovery })).rejects.toThrow(/the sink did not start: .*no place for the file/);
  });
});

describe("startCommand", () => {
  it("gives the real port of the API of the command", { timeout: 60_000 }, async () => {
    const folder = mkdtempSync(join(tmpdir(), "otel-sink-start-"));
    undo.push(() => rmSync(folder, { recursive: true, force: true }));
    const server = await startCommand(folder, {});
    undo.push(() => stopCommand(server));
    expect(await status(server.port, "/api/health")).toBe(200);
  });
});
