/**
 * This program writes the store of a start of the sink, for the contract `capacity-app.json` at the root of the
 * repository. A lab then starts the sink on that store and measures its time and its memory.
 *
 * Usage: `node bench/seed-store.ts <folder> <bytes>`. It writes `<folder>/sink.db` with seeded spans and metric points
 * until the file has the bytes. The last line of the output is a JSON record: `amounts.store` is the bytes of the file.
 */
import { join } from "node:path";
import { createPrinter } from "@mark1russell7/text/print";
import { openStore } from "../src/store.ts";
import { seededPoints, seededSpans } from "./fixture.ts";

/** The time of the oldest row before the start of the seed: 12 hours. No rule of the retention drops a row of that age. */
const AGE_MS = 12 * 3_600_000;
/** The time between two rows of a signal, in milliseconds. A store of 400 MB then ends less than 12 hours after its oldest row. */
const STEP_MS = 20;
/** The rows of one signal in 12 hours */
const COUNT = AGE_MS / STEP_MS;

const [folder, size] = process.argv.slice(2);
const target = Number(size);
if (folder === undefined || !Number.isFinite(target) || target <= 0) throw new RangeError("Usage: node bench/seed-store.ts <folder> <bytes>");

const from = Date.now() - AGE_MS;
const timeMs = (index: number): number => from + index * STEP_MS;
const spans = seededSpans({ seed: "seed-store spans", count: COUNT, timeMs });
const points = seededPoints({ seed: "seed-store points", count: COUNT, timeMs });

const store = openStore(join(folder, "sink.db"));
let bytes = 0;
while (bytes < target) {
  const [nextSpans, nextPoints] = [spans.next(), points.next()];
  if (nextSpans.done === true || nextPoints.done === true) throw new RangeError(`The rows of 12 hours give ${bytes} bytes, less than ${target}.`);
  store.insert({ spans: nextSpans.value, points: nextPoints.value });
  // The file has the rows only after a checkpoint of the write-ahead log.
  store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  bytes = store.fileBytes();
}
// A store past a size of the retention drops rows at each insert. Then the file does not have the shape of the seed.
const deleted = store.deleted();
if (deleted.spans.aged + deleted.spans.capped + deleted.points.aged + deleted.points.capped > 0) throw new RangeError(`The retention dropped rows of a store of ${target} bytes.`);
store.close();
await store.closed;
createPrinter({ out: process.stdout, err: process.stderr }).line(JSON.stringify({ amounts: { store: bytes } }));
