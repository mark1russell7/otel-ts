import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The contract tells a lab how to seed and start the sink. These tests do its commands as the lab does: with no shell, and
 * with a value in place of each placeholder. Thus a rename of a route, of a variable or of a script fails here.
 */
interface Command {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}
interface Contract {
  readonly variables: readonly { readonly id: string; readonly min: number }[];
  readonly classes: readonly { readonly id: string; readonly entry: { readonly method: string; readonly path: string } }[];
  readonly start: { readonly install: Command; readonly seed: Command; readonly run: Command & { readonly ready: { readonly path: string } } };
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = <T>(path: string): T => JSON.parse(readFileSync(join(root, path), "utf8")) as T;
const contract = read<Contract>("capacity-app.json");
const folder = mkdtempSync(join(tmpdir(), "sink-start-"));
const fill = (text: string, values: Readonly<Record<string, string>>): string => text.replace(/\{([a-z.]+)\}/g, (all, name: string) => values[name] ?? all);
const filled = (command: Command, values: Readonly<Record<string, string>>): { program: string; args: string[]; options: { cwd: string; env: NodeJS.ProcessEnv } } => ({
  program: process.execPath,
  args: command.argv.slice(1).map((text) => fill(text, values)),
  // The home folder is temporary, because the sink writes its discovery file there.
  options: { cwd: join(root, command.cwd), env: { ...process.env, HOME: folder, USERPROFILE: folder, ...Object.fromEntries(Object.entries(command.env).map(([name, text]) => [name, fill(text, values)])) } },
});
const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

let amounts: Readonly<Record<string, number>> = {};
const size = contract.variables.find((each) => each.id === "store")!.min;

describe("the start contract of the sink", () => {
  beforeAll(() => {
    const { program, args, options } = filled(contract.start.seed, { store: folder, "variable.store": String(size) });
    const output = execFileSync(program, args, { ...options, encoding: "utf8" }).trimEnd().split("\n");
    amounts = (JSON.parse(output.at(-1)!) as { amounts: Record<string, number> }).amounts;
  }, 60_000);
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it("seeds a file of the size that it reports, near the amount of the variable", () => {
    expect(amounts["store"]).toBe(statSync(join(folder, "sink.db")).size);
    expect(amounts["store"]).toBeGreaterThanOrEqual(size);
    expect(amounts["store"]).toBeLessThan(size * 1.5);
  });

  it("starts the sink on the seeded store, and each class of the contract is a route of the receiver", async () => {
    const port = await freePort();
    const { program, args, options } = filled(contract.start.run, { store: folder, port: String(port) });
    const child = spawn(program, args, { ...options, stdio: "ignore" });
    const exit = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    try {
      const url = `http://127.0.0.1:${port}`;
      let ready = false;
      for (let wait = 0; wait < 150 && !ready && child.exitCode === null; wait++) {
        ready = await fetch(`${url}${contract.start.run.ready.path}`).then((answer) => answer.status === 200, () => false);
        if (!ready) await sleep(200);
      }
      expect(ready).toBe(true);
      const status = (await (await fetch(`${url}/api/metrics`)).json()) as { readings: { series: string; value: number }[] };
      expect(status.readings.find((each) => each.series === 'otel_sink.store.rows{otel_sink.signal="spans"}')?.value).toBeGreaterThan(0);
      for (const { id, entry } of contract.classes) {
        const answer = await fetch(`${url}${entry.path}`, { method: entry.method, headers: { "content-type": "application/json" }, body: "{}" });
        expect(answer.status, id).toBe(200);
      }
    } finally {
      child.kill();
      await exit;
    }
  }, 60_000);

  it("installs with a script of the repository", () => {
    const [program, verb, script] = contract.start.install.argv;
    expect([program, verb]).toEqual(["pnpm", "run"]);
    expect(read<{ scripts: Record<string, string> }>(`${contract.start.install.cwd}/package.json`).scripts).toHaveProperty([script!]);
  });
});
