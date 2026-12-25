/**
 * This program measures the schema step that writes the ids of the old rows as bytes (`../src/ids.ts`), on a full store.
 * The step occurs one time, at the first start of the sink with it, and the sink takes no export in that time.
 *
 * Usage: `node bench/migrate-ids.ts <share>`. It fills the spans and the log records to a share of the sizes of the
 * default retention. A share of 1 is a full store.
 *
 * Then it takes the ids back to text, and it opens the store two times.
 * The first open does the step, and the second one does no step, so the difference is the time of the step. The last line
 * of the output is a JSON record. Time on a shared computer tells nothing, thus `measure-prune.yml` runs it in CI.
 */
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@mark1russell7/sqlite";
import { createPrinter } from "@mark1russell7/text/print";
import { DEFAULT_RETENTION } from "../src/retention.ts";
import { openStore, type Rows, type SignalSize, type Store } from "../src/store.ts";
import { seededLogs, seededSpans, withTextIds } from "./fixture.ts";

const share = Number(process.argv[2]);
if (!(share > 0 && share <= 1)) throw new RangeError("Usage: node bench/migrate-ids.ts <share>, a share above 0 and at most 1");

/** The time between two rows in milliseconds. The rows are younger than the age of their rule. */
const STEP_MS = 40;
/** The part of the size of a rule that the fill reaches. A store at its full size drops its oldest rows at each insert. */
const FILL = 0.99;

/** This function fills one signal of a store to the share of its size. */
function fill<Row>(store: Store, signal: "spans" | "logs", chunks: Generator<Row[]>, rowsOf: (rows: Row[]) => Rows): SignalSize {
  const target = share * FILL * DEFAULT_RETENTION[signal].maxBytes;
  for (const chunk of chunks) {
    store.insert(rowsOf(chunk));
    if (store.sizes()[signal].bytes >= target) break;
  }
  return store.sizes()[signal];
}

/** This function opens a store and closes it. It gives the time of the open and the size of the write-ahead log after it. */
function timedOpen(path: string): { readonly ms: number; readonly walBytes: number } {
  const start = performance.now();
  const store = openStore(path);
  const ms = performance.now() - start;
  const walBytes = statSync(`${path}-wal`, { throwIfNoEntry: false })?.size ?? 0;
  store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  store.close();
  return { ms, walBytes };
}

const folder = mkdtempSync(join(tmpdir(), "otel-sink-ids-"));
try {
  const path = join(folder, "sink.db");
  const from = Date.now() - 24 * 3_600_000;
  const timeMs = (index: number): number => from + index * STEP_MS;
  const store = openStore(path);
  const spans = fill(store, "spans", seededSpans({ seed: "migrate-ids spans", count: 2_000_000, timeMs }), (rows) => ({ spans: rows }));
  const logs = fill(store, "logs", seededLogs({ seed: "migrate-ids logs", count: 2_000_000, timeMs }), (rows) => ({ logs: rows }));
  store.close();
  const db = openDatabase(path, { synchronous: "NORMAL" });
  withTextIds(db);
  // The rows of a live store are not in the holes that the way back leaves.
  db.exec("VACUUM");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  const before = statSync(path).size;
  const step = timedOpen(path);
  const again = timedOpen(path);
  const record = { record: "migrate-ids", share, spans: spans.rows, logs: logs.rows, fileBytes: before, fileBytesAfter: statSync(path).size, walBytes: step.walBytes, stepMs: step.ms - again.ms, openMs: again.ms, node: process.versions.node, sqlite: process.versions["sqlite"] };
  createPrinter({ out: process.stdout, err: process.stderr }).line(JSON.stringify(record));
} finally {
  rmSync(folder, { recursive: true, force: true });
}
