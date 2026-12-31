/**
 * This program measures the sink on a large store: its memory and the time of its queries. The record is the reason of a
 * limit above the default of 1 GiB (`SINK_LIMIT_BYTES`).
 *
 * Usage: `node bench/large-store.ts <bytes>`. It fills a store until the rows have the bytes, as the retention counts
 * them. The rows spread evenly over 3 days. Then it starts the program of the sink on that store, and it sends each
 * query of `QUERIES` for each window of `WINDOWS`, one at a time.
 *
 * The last line of the output is a JSON record: the memory of the process after its start and at its peak, each query
 * with its times, and the slowest query. The memory comes from `/proc`, so the program runs on Linux only. A store of 4
 * GiB needs approximately 10 GB of free disk. Time on a shared computer tells only the order of a size.
 */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { median } from "@mark1russell7/rigor-statistics";
import { createPrinter } from "@mark1russell7/text/print";
import type { RetentionRules } from "../src/retention.ts";
import { openStore, type Rows, type Store } from "../src/store.ts";
import { startProgram, stopCommand } from "../test/sink.test-util.ts";
import { RARE_TEXT, SERVICES, seededLogs, seededPoints, seededSpans } from "./fixture.ts";

const target = Number(process.argv[2]);
if (!Number.isSafeInteger(target) || target <= 0) throw new RangeError("Usage: node bench/large-store.ts <bytes>");

const HOUR_MS = 3_600_000;
const FILL_MS = 72 * HOUR_MS;
/** The time from the end of the fill to the oldest row that a rule can drop: no rule drops a row in the measure. */
const MAX_AGE_MS = 30 * 24 * HOUR_MS;
const TRIES = 3;
/** The rows of each signal in one insert. A sink has more metric points than spans. */
const CHUNK = { spans: 1000, points: 2000, logs: 1000 } as const;

/** The windows of the queries by name, in milliseconds */
const WINDOWS = { "1h": HOUR_MS, "6h": 6 * HOUR_MS, "24h": 24 * HOUR_MS, "72h": FILL_MS } as const;

/** The widest window of the service graph: its route refuses a wider one. */
const GRAPH_MS = 24 * HOUR_MS;

/** The queries by name: a route and its parameters. The window adds `since`. */
const QUERIES: Readonly<Record<string, readonly [route: string, parameters: Readonly<Record<string, string>>]>> = {
  slowest: ["slowest", {}],
  errors: ["errors", {}],
  services: ["services", {}],
  "service graph": ["service-graph", {}],
  traces: ["traces", {}],
  "traces with an error": ["traces", { status: "2" }],
  "a page of traces": ["traces/page", {}],
  "a TraceQL query": ["traceql", { query: `{ resource.service.name = "${SERVICES[0]}" && status = error }` }],
  logs: ["logs", {}],
  "a page of logs": ["logs/page", {}],
  "a rare text in the logs": ["logs", { text: RARE_TEXT }],
  "names of the metrics": ["names", { of: "metrics" }],
  "names of the spans": ["names", { of: "spans" }],
  "names of the labels": ["names", { of: "labels" }],
  "a PromQL rate": ["promql", { query: "sum by (service) (rate(http_server_calls[5m]))", step: String(HOUR_MS / 4) }],
};

const sizeOf = (store: Store): number => {
  const { spans, logs, points } = store.sizes();
  return spans.bytes + logs.bytes + points.bytes;
};

/** This function gives the rows of a store with `rounds` inserts, spread evenly over the time before `nowMs`. */
function* rowsOf(rounds: number, nowMs: number): Generator<Rows> {
  const chunks = <Row>(signal: keyof typeof CHUNK, rows: (fixture: { seed: string; count: number; timeMs: (index: number) => number; chunk: number }) => Generator<Row[]>): Generator<Row[]> => {
    const count = rounds * CHUNK[signal];
    return rows({ seed: `large-store ${signal}`, count, chunk: CHUNK[signal], timeMs: (index) => nowMs - FILL_MS + (index / count) * FILL_MS });
  };
  const [spans, points, logs] = [chunks("spans", seededSpans), chunks("points", seededPoints), chunks("logs", seededLogs)];
  for (let round = 0; round < rounds; round++) yield { spans: spans.next().value ?? [], points: points.next().value ?? [], logs: logs.next().value ?? [] };
}

/** This function gives the memory of a process in bytes: now, and at its peak. */
function memoryOf(pid: number): { readonly rssBytes: number; readonly peakRssBytes: number } {
  const status = readFileSync(`/proc/${pid}/status`, "utf8");
  const bytesOf = (key: string): number => Number(new RegExp(`^${key}:\\s+(\\d+) kB$`, "m").exec(status)?.[1]) * 1024;
  return { rssBytes: bytesOf("VmRSS"), peakRssBytes: bytesOf("VmHWM") };
}

const folder = mkdtempSync(join(tmpdir(), "otel-sink-large-"));
const printer = createPrinter({ out: process.stdout, err: process.stderr });
try {
  const path = join(folder, "sink.db");
  const rule = { maxAgeMs: MAX_AGE_MS, maxBytes: 2 * target };
  const rules: RetentionRules = { spans: rule, logs: rule, points: rule, profiles: { ...rule, maxBytes: 2 ** 20 } };
  // The rules of the profiles and the exemplars also count
  const limitBytes = 8 * target + 2 ** 30;

  const sample = openStore(join(folder, "sample.db"), { rules, limitBytes });
  for (const rows of rowsOf(10, Date.now())) sample.insert(rows);
  const rounds = Math.ceil(target / (sizeOf(sample) / 10));
  sample.close();
  await sample.closed;

  const nowMs = Date.now();
  const store = openStore(path, { rules, limitBytes });
  for (const rows of rowsOf(rounds, nowMs)) store.insert(rows);
  store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const { spans, logs, points } = store.sizes();
  // A store that drops rows does not have the bytes of the target.
  const dropped = store.deleted();
  if ([dropped.spans, dropped.logs, dropped.points].some(({ aged, capped }) => aged + capped > 0)) throw new RangeError(`The retention dropped rows of a store of ${target} bytes.`);
  const rows = { spans: spans.rows, logs: logs.rows, points: points.rows };
  const bytes = sizeOf(store);
  store.close();
  await store.closed;
  const fileBytes = statSync(path).size;
  const fillMs = Date.now() - nowMs;

  const rulesPath = join(folder, "retention.json");
  writeFileSync(rulesPath, JSON.stringify(rules));
  const started = performance.now();
  const server = await startProgram({
    args: [fileURLToPath(new URL("../src/main.ts", import.meta.url))],
    env: { PATH: process.env["PATH"] ?? "", HOME: folder, XDG_STATE_HOME: folder, SINK_DB: path, SINK_RETENTION: rulesPath, SINK_LIMIT_BYTES: String(limitBytes), PORT: "0", PROBE_PORT: "0" },
  });
  try {
    const url = `http://127.0.0.1:${String(server.port)}/api`;
    const { pid } = (await (await fetch(`${url}/health`)).json()) as { pid: number };
    const startMs = performance.now() - started;
    const atStart = memoryOf(pid);
    const queries: { query: string; window: string; firstMs: number; medianMs: number; answerBytes: number }[] = [];
    for (const [window, windowMs] of Object.entries(WINDOWS))
      for (const [query, [route, parameters]] of Object.entries(QUERIES)) {
        if (route === "service-graph" && windowMs > GRAPH_MS) continue;
        const times: number[] = [];
        let answerBytes = 0;
        for (let index = 0; index < TRIES; index++) {
          const start = performance.now();
          const answer = await fetch(`${url}/${route}?${new URLSearchParams({ ...parameters, since: String(nowMs - windowMs), ...(route === "service-graph" ? { until: String(nowMs) } : {}) }).toString()}`);
          const text = await answer.text();
          times.push(performance.now() - start);
          if (answer.status !== 200) throw new Error(`${query} over ${window}: ${answer.status} ${text}`);
          answerBytes = Buffer.byteLength(text);
        }
        queries.push({ query, window, firstMs: Math.round(times[0]!), medianMs: Math.round(median(times)), answerBytes });
      }
    const slowest = queries.reduce((worst, each) => (each.medianMs > worst.medianMs ? each : worst));
    const { rssBytes, peakRssBytes } = memoryOf(pid);
    const record = { record: "large-store", node: process.version, cpu: cpus()[0]?.model, bytes, fileBytes, rows, fillMs, startMs: Math.round(startMs), startRssBytes: atStart.rssBytes, rssBytes, peakRssBytes, slowest, queries };
    printer.line(JSON.stringify(record));
  } finally {
    await stopCommand(server);
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
