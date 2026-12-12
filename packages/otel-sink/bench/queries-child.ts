/**
 * One child of the query gate (refer to `queries-gate.ts`). It opens a fixture file, times one query with `timeArm` of
 * rigor-bench and prints one JSON line. `queries.ts` starts it through `freshRun` of rigor-bench. The child only reads,
 * so each child of an arm opens the same file.
 *
 * The line has `ms` (the median time of one query), `calls`, `warm`, `rows` (the rows of the answer) and `answer` (the
 * SHA-256 of the canonical JSON of the answer).
 *
 * Usage: `node bench/queries-child.ts --db <file> --case <id>`
 */
import { parseArgs } from "node:util";
import { timeArm } from "@mark1russell7/rigor-bench";
import { canonicalJson, sha256Hex } from "@mark1russell7/rigor-generators";
import { createPrinter } from "@mark1russell7/text/print";
import { openStore } from "../src/store.ts";
import { caseQuery, isQueryCase, QUERY_CASES } from "./queries-gate.ts";

/** The counted samples of each child. An odd count makes the median one of the samples. */
const SAMPLES = 7;

const { values } = parseArgs({ options: { db: { type: "string" }, case: { type: "string" } }, strict: true });
const id = values.case ?? "";
if (!isQueryCase(id) || values.db === undefined) throw new RangeError(`Usage: node bench/queries-child.ts --db <file> --case <${QUERY_CASES.join(" | ")}>`);

const store = openStore(values.db);
const query = caseQuery(id);
const answer = query.run(store.db);
const time = timeArm(() => query.run(store.db), { samples: SAMPLES });
store.close();
await store.closed;
createPrinter({ out: process.stdout, err: process.stderr }).line(
  JSON.stringify({ ms: time.ms, calls: time.calls, ...(time.warm === undefined ? {} : { warm: time.warm }), rows: answer.length, answer: sha256Hex(canonicalJson(answer)) }),
);
