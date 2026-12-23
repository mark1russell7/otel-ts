/**
 * The size of the profiles signal: the bytes and the stacks that one busy Node.js service adds to an otel-sink store.
 * Build the packages first: the script loads the `dist` of the collector and of the sink.
 *
 * The script starts an HTTP server with four routes in this process, and four clients that ask it without a pause. Thus
 * the process is busy for the full run, and each profile has the most samples. The numbers are an upper limit for one
 * process. The collector of `/node/profile` operates with its defaults: a capture of 10 s at the start of each minute, at
 * 10 ms. Each profile goes into a store in a temporary folder, as the receiver of the sink puts it.
 *
 * After each profile, the script prints one JSON line with the counts of the store. At the end it prints a summary:
 *
 * - `bytesPerProfile`: the mean bytes that the store counts for one profile, over the second half of the run. The store
 *   counts each stack once, so this count holds only the new stacks of each profile.
 * - `bytesPerDay`: `bytesPerProfile` times 1440, the profiles of one service in one day.
 * - `newStacksPerProfile`: the mean count of new stacks of one profile, in the first and in the second half of the run.
 *   A smaller count in the second half is the gain of the dedup of the stacks.
 * - `daysInRule`: the days of profiles of one service that the default rule of 192 MiB holds.
 *
 * Usage: `node bench/profiles-size.ts [minutes]` (default 60)
 */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { escapeHtml } from "@mark1russell7/text";
import { createPrinter } from "@mark1russell7/text/print";

/** The built entries. The paths are values and not literals, so the typecheck does not need a build. */
const NODE_PROFILE = "../dist/node-profile.js";
const SINK = "../packages/otel-sink/dist/index.js";

interface Collector {
  stop(): Promise<void>;
}
interface SignalSize {
  readonly rows: number;
  readonly bytes: number;
}
interface SinkProfileRow {
  readonly samples: readonly { readonly stack: { readonly hash: string } }[];
}
interface SinkStore {
  insert(rows: { readonly profiles: readonly unknown[] }): void;
  sizes(): { readonly profiles: SignalSize };
  fileBytes(): number;
  close(): void;
}
const { startNodeProfiles } = (await import(NODE_PROFILE)) as {
  startNodeProfiles(options: { serviceName: string; send: (body: unknown) => Promise<void>; onError: (error: unknown) => void }): Collector | undefined;
};
const { openStore, profileRows } = (await import(SINK)) as { openStore(path: string): SinkStore; profileRows(body: unknown): readonly SinkProfileRow[] };

/** The default rule of the profiles, in bytes: 192 MiB */
const RULE_BYTES = 192 * 1024 * 1024;

/** The count of the clients that ask the server at the same time */
const CLIENTS = 4;

const minutes = Number(process.argv[2] ?? "60");
if (!Number.isInteger(minutes) || minutes < 2) throw new RangeError(`the minutes must be an integer of 2 or more, not ${process.argv[2]}`);

const print = createPrinter({ out: process.stdout, err: process.stderr });

/** A seeded sequence of numbers from 0 to 1, so each run does the same work */
const seeded = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
};

// The four routes: each has its own stacks, as the functions of a real service do.
const catalog = (random: () => number): string => {
  const items = Array.from({ length: 300 }, (_, i) => ({ id: i, name: `item-${i}`, price: Math.round(random() * 10_000) / 100, tags: ["a", "b", "c"].slice(0, i % 4) }));
  const parsed = JSON.parse(JSON.stringify(items)) as { price: number }[];
  return String(parsed.reduce((sum, item) => sum + item.price, 0));
};
const hash = (): string => {
  let digest = Buffer.alloc(64 * 1024, 7);
  for (let i = 0; i < 16; i++) digest = Buffer.concat([createHash("sha256").update(digest).digest(), digest.subarray(32)]);
  return digest.subarray(0, 32).toString("hex");
};
const sort = (random: () => number): string => {
  const values = Array.from({ length: 20_000 }, () => random());
  values.sort((a, b) => a - b);
  return String(values[values.length >> 1]);
};
const render = (random: () => number): string => {
  const rows = Array.from({ length: 400 }, (_, i) => `<tr><td>${escapeHtml(`<row ${i} & ${Math.round(random() * 1000)}>`)}</td></tr>`);
  return `<table>${rows.join("")}</table>`.length.toString();
};
const PATHS = ["/catalog", "/hash", "/sort", "/render"] as const;

/** This function gives the answer of a path, or undefined for a path that the server does not have. */
const answerOf = (url: string | undefined, random: () => number): string | undefined => {
  switch (url) {
    case "/catalog":
      return catalog(random);
    case "/hash":
      return hash();
    case "/sort":
      return sort(random);
    case "/render":
      return render(random);
    default:
      return undefined;
  }
};

const serverRandom = seeded(1);
const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const answer = answerOf(req.url, serverRandom);
  if (answer === undefined) return void res.writeHead(404).end();
  res.writeHead(200, { "content-type": "text/plain" }).end(answer);
});
await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const folder = mkdtempSync(join(tmpdir(), "profiles-size-"));
const path = join(folder, "sink.db");
const store = openStore(path);
// The store keeps one row for each distinct stack hash, and the run prunes nothing. Thus the count of the distinct hashes
// is the count of the rows of the table stacks.
const stackHashes = new Set<string>();
let sampleRows = 0;

interface Reading {
  readonly profile: number;
  readonly bytes: number;
  readonly stacks: number;
  readonly samples: number;
  readonly fileBytes: number;
}
const readings: Reading[] = [];
const errors: string[] = [];

const collector = startNodeProfiles({
  serviceName: "profiles-size",
  send: async (body) => {
    const rows = profileRows(body);
    store.insert({ profiles: rows });
    for (const row of rows) {
      sampleRows += row.samples.length;
      for (const sample of row.samples) stackHashes.add(sample.stack.hash);
    }
    const size = store.sizes().profiles;
    const reading: Reading = {
      profile: size.rows,
      bytes: size.bytes,
      stacks: stackHashes.size,
      samples: sampleRows,
      fileBytes: store.fileBytes(),
    };
    readings.push(reading);
    print.line(JSON.stringify(reading));
  },
  onError: (error) => errors.push(String(error)),
});
if (collector === undefined) throw new Error("the collector did not start");

const stop = AbortSignal.timeout(minutes * 60_000);
const client = async (seed: number): Promise<number> => {
  const random = seeded(seed);
  let count = 0;
  while (!stop.aborted) {
    const answer = await fetch(base + PATHS[Math.floor(random() * PATHS.length)]);
    await answer.text();
    count += 1;
  }
  return count;
};
const requests = (await Promise.all(Array.from({ length: CLIENTS }, (_, i) => client(i + 2)))).reduce((a, b) => a + b, 0);
await collector.stop();
// The last capture can end early at the stop. It is not a full profile, so the summary leaves it out.
const full = readings.slice(0, minutes);
server.close();
store.close();
rmSync(folder, { recursive: true, force: true });

if (errors.length > 0) throw new Error(`the collector had errors: ${errors.join("; ")}`);
if (full.length < 2) throw new Error(`the run gave ${full.length} profiles, not 2 or more`);

const half = Math.floor(full.length / 2);
const mean = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0) / Math.max(values.length, 1);
const deltas = (key: keyof Reading): number[] => full.map((r, i) => r[key] - (i === 0 ? 0 : (full[i - 1] as Reading)[key]));
const bytes = deltas("bytes");
const stacks = deltas("stacks");
const bytesPerProfile = Math.round(mean(bytes.slice(half)));
const bytesPerDay = bytesPerProfile * 1440;
print.line(
  JSON.stringify({
    summary: true,
    minutes,
    requests,
    profiles: full.length,
    bytesPerProfile,
    bytesPerDay,
    fileBytesPerProfile: Math.round((full[full.length - 1] as Reading).fileBytes / full.length),
    newStacksPerProfile: { firstHalf: Number(mean(stacks.slice(0, half)).toFixed(1)), secondHalf: Number(mean(stacks.slice(half)).toFixed(1)) },
    stacks: (full[full.length - 1] as Reading).stacks,
    samples: (full[full.length - 1] as Reading).samples,
    daysInRule: Number((RULE_BYTES / bytesPerDay).toFixed(1)),
  }),
);
