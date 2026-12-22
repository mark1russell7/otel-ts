/**
 * One child of the read of the text search (refer to `queries-text.ts`). It opens the store of a rung, does one search
 * many times and prints one JSON line. `queries.ts` starts it through `freshRun` of rigor-bench. The child only reads.
 *
 * The line has `ms` (the median time of one search), `samples` (the time of each search) and `rows` (the rows of the
 * answer). The first search is not in the samples, because it fills the page cache.
 *
 * Usage: `node bench/queries-text-child.ts --db <file> --case <id>`
 */
import { parseArgs } from "node:util";
import { median } from "@mark1russell7/rigor-statistics";
import { createPrinter } from "@mark1russell7/text/print";
import { openStore } from "../src/store.ts";
import { isTextCase, TEXT_CASE_IDS, TEXT_RULES, textSearch } from "./queries-text.ts";

/** The searches with a time in each child */
const SAMPLES = 12;

const { values } = parseArgs({ options: { db: { type: "string" }, case: { type: "string" } }, strict: true });
const id = values.case ?? "";
if (!isTextCase(id) || values.db === undefined) throw new RangeError(`Usage: node bench/queries-text-child.ts --db <file> --case <${TEXT_CASE_IDS.join(" | ")}>`);

const store = openStore(values.db, { rules: TEXT_RULES });
const rows = textSearch(store.db, id).length;
const samples: number[] = [];
for (let index = 0; index < SAMPLES; index++) {
  const start = performance.now();
  textSearch(store.db, id);
  samples.push(performance.now() - start);
}
store.close();
await store.closed;
createPrinter({ out: process.stdout, err: process.stderr }).line(JSON.stringify({ ms: median(samples), samples, rows }));
