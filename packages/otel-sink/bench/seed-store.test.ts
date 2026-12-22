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
/** The parts of a body: the driver of a lab joins as many items as fit, and it puts a value in place of each token. */
interface Content {
  readonly type: string;
  readonly open: string;
  readonly item: string;
  readonly between: string;
  readonly close: string;
}
interface Contract {
  readonly variables: readonly { readonly id: string; readonly min: number }[];
  readonly classes: readonly { readonly id: string; readonly entry: { readonly method: string; readonly path: string; readonly content: Content } }[];
  readonly metrics: readonly { readonly id: string; readonly of: { readonly rate?: string; readonly class?: string } }[];
  readonly start: { readonly install: Command; readonly seed: Command; readonly run: Command & { readonly ready: { readonly path: string } } };
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = <T>(path: string): T => JSON.parse(readFileSync(join(root, path), "utf8")) as T;
const contract = read<Contract>("capacity-app.json");
const NO_HOME = join(root, "capacity-app.json");
const folder = mkdtempSync(join(tmpdir(), "sink-start-"));
const fill = (text: string, values: Readonly<Record<string, string>>): string => text.replace(/\{([a-z.]+)\}/g, (all, name: string) => values[name] ?? all);
const filled = (command: Command, values: Readonly<Record<string, string>>): { program: string; args: string[]; options: { cwd: string; env: NodeJS.ProcessEnv } } => ({
  program: process.execPath,
  args: command.argv.slice(1).map((text) => fill(text, values)),
  // The home is a file, thus no process can write in it. The container of a lab has such a home, and the contract gives another one.
  options: { cwd: join(root, command.cwd), env: { ...process.env, HOME: NO_HOME, USERPROFILE: folder, ...Object.fromEntries(Object.entries(command.env).map(([name, text]) => [name, fill(text, values)])) } },
});
/** This function gives a body with `items` items, as the driver of the lab makes it. */
const bodyOf = ({ open, item, between, close }: Content, items: number): string => {
  const values = { "time.ns": `${Date.now()}000000`, "request.id": "1".padStart(32, "0") };
  const texts = Array.from({ length: items }, (_, index) => fill(item, { ...values, "item.id": String(index + 1).padStart(16, "0") }));
  return fill(open, values) + texts.join(between) + close;
};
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

  it("starts the sink on the seeded store, and the metrics of the contract count the exports of each class", async () => {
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
      const values = async (): Promise<Map<string, number>> => {
        const status = (await (await fetch(`${url}/api/metrics`)).json()) as { readings: { series: string; value: number }[] };
        return new Map(status.readings.map((each) => [each.series, each.value]));
      };
      const before = await values();
      const rowsOf = { traces: "spans", logs: "logs", metrics: "points" } as Readonly<Record<string, string>>;
      const seriesOfRows = (id: string): string => `otel_sink.store.rows{otel_sink.signal="${rowsOf[id]}"}`;
      expect(before.get(seriesOfRows("traces"))).toBeGreaterThan(0);
      const sent = new Map<string, number>();
      for (const { id, entry } of contract.classes) {
        const body = bodyOf(entry.content, 3);
        sent.set(id, Buffer.byteLength(body));
        const answer = await fetch(`${url}${entry.path}`, { method: entry.method, headers: { "content-type": entry.content.type }, body });
        expect(answer.status, id).toBe(200);
      }
      const after = await values();
      for (const { id } of contract.classes) expect(after.get(seriesOfRows(id))! - before.get(seriesOfRows(id))!, id).toBe(3);
      expect(contract.metrics).toHaveLength(2 * contract.classes.length);
      for (const { id, of } of contract.metrics) {
        expect(before.get(id), id).toBe(0);
        expect(after.get(id), id).toBe(of.rate === undefined ? sent.get(of.class!) : 1);
      }
    } finally {
      child.kill();
      await exit;
    }
  }, 60_000);

  it("has room for one item of each class in the smallest body", () => {
    const smallest = contract.variables.find((each) => each.id === "body")!.min;
    for (const { id, entry } of contract.classes) {
      expect(() => JSON.parse(bodyOf(entry.content, 2)), id).not.toThrow();
      expect(Buffer.byteLength(bodyOf(entry.content, 1)), id).toBeLessThanOrEqual(smallest);
    }
  });

  it("installs with a script of the repository", () => {
    const [program, verb, script] = contract.start.install.argv;
    expect([program, verb]).toEqual(["pnpm", "run"]);
    expect(read<{ scripts: Record<string, string> }>(`${contract.start.install.cwd}/package.json`).scripts).toHaveProperty([script!]);
  });
});
