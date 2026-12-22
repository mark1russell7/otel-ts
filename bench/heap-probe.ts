/**
 * The heap probe of the memory gate. It answers two questions about the heap read of a fresh child:
 *
 * - Does the read change with a second or a third full GC before it?
 * - Does the read change with the install of the harness that the child loads?
 *
 * It is a report, not a gate. It does not change the child of the gate or its limits. Build the package first.
 *
 * Usage:
 * - `node bench/heap-probe.ts measure <job> <rounds> <name>=<folder>...` starts one fresh child for each arm of each
 *   harness in each round. A folder is an install of `@mark1russell7/rigor-bench` and `@mark1russell7/text`.
 * - `node bench/heap-probe.ts report <folder>` reads each `records.jsonl` in the folder and prints the rows.
 */
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { freshArms } from "@mark1russell7/rigor-bench/fresh";
import { createPrinter } from "@mark1russell7/text/print";
import { heapRows, PROBE_ARMS, type HeapChild } from "./heap-probe-read.ts";

const CHILD = fileURLToPath(new URL("./heap-probe-child.ts", import.meta.url));
const out = createPrinter({ out: process.stdout, err: process.stderr });

/** One install of the harness: its name in the records and its folder. */
interface Harness {
  readonly name: string;
  readonly folder: string;
}

/** This function reads one argument `<name>=<folder>`. */
function harnessOf(text: string): Harness {
  const at = text.indexOf("=");
  if (at < 1) throw new RangeError(`A harness is <name>=<folder>, not ${JSON.stringify(text)}.`);
  return { name: text.slice(0, at), folder: resolve(text.slice(at + 1)) };
}

/** This function gives the version and the file of the package that an import of `name` from `base` gets. */
function installed(name: string, base: string): { readonly version: string; readonly file: string } {
  const file = findPackageJSON(name, pathToFileURL(base));
  if (file === undefined) throw new Error(`heap-probe: no package ${name} from ${base}.`);
  // pnpm links a package into node_modules, and its dependencies are beside its real path.
  return { version: (JSON.parse(readFileSync(file, "utf8")) as { version: string }).version, file: realpathSync(file) };
}

/**
 * This function gives the versions that a child of one harness loads. Two copies of `text` show as two versions:
 * the copy that the child imports and the copy that the harness imports.
 */
function versionsOf({ folder }: Harness): Readonly<Record<string, string>> {
  const root = join(folder, "package.json");
  const bench = installed("@mark1russell7/rigor-bench", root);
  return {
    "rigor-bench": bench.version,
    "rigor-statistics": installed("@mark1russell7/rigor-statistics", bench.file).version,
    "text of the child": installed("@mark1russell7/text", root).version,
    "text of rigor-bench": installed("@mark1russell7/text", bench.file).version,
  };
}

/** This function measures one job and prints its records. */
async function measure(job: string, rounds: number, harnesses: readonly Harness[]): Promise<void> {
  const arms = harnesses.flatMap(({ name, folder }) =>
    PROBE_ARMS.map((arm) => ({
      id: `${name}:${arm}`,
      case: arm.startsWith("api") ? "api" : "context",
      // The same flags as the memory gate.
      command: [process.execPath, "--expose-gc", "--single-threaded", CHILD, "--harness", folder],
    })),
  );
  const run = await freshArms({ arms, args: (id) => ["--case", id], job, rounds, warmUp: 1 });
  for (const warning of run.warnings) out.warn(warning);
  for (const harness of harnesses) out.line(JSON.stringify({ record: "harness", job, name: harness.name, versions: versionsOf(harness) }));
  for (const child of run.processes) {
    const [harness, arm] = child.arm.split(":");
    out.line(JSON.stringify({ record: "child", job, harness, arm, round: child.round, position: child.position, heaps: child.fields?.extra?.["heaps"] }));
  }
  out.line(JSON.stringify({ record: "env", job, env: run.env, rounds: run.rounds, balanced: run.balanced }));
}

/** This function reads each file `records.jsonl` in a folder and its folders, and prints the rows. */
function report(folder: string): void {
  const children: HeapChild[] = [];
  const harnesses = new Set<string>();
  const nodes = new Set<string>();
  for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || entry.name !== "records.jsonl") continue;
    for (const text of readFileSync(join(entry.parentPath, entry.name), "utf8").split("\n")) {
      if (text.trim() === "") continue;
      const line = JSON.parse(text) as { record?: string; name?: string; versions?: unknown; env?: { node?: string } } & HeapChild;
      if (line.record === "child") children.push(line);
      else if (line.record === "harness") harnesses.add(`${line.name}: ${JSON.stringify(line.versions)}`);
      else if (line.record === "env" && line.env?.node !== undefined) nodes.add(line.env.node);
    }
  }
  if (children.length === 0) throw new Error(`heap-probe: no child record in ${folder}.`);
  out.line(`Node.js: ${[...nodes].join(", ")}`);
  for (const harness of [...harnesses].sort()) out.line(harness);
  out.line("");
  out.line("The bytes that /node/context adds to the bare API, by harness and count of GCs:");
  for (const row of heapRows(children)) {
    out.line(JSON.stringify({ record: "heap row", ...row }));
  }
}

const [mode, ...rest] = process.argv.slice(2);
const [first, rounds, ...harnesses] = rest;
if (mode === "measure" && first !== undefined && rounds !== undefined && harnesses.length > 0) await measure(first, Number(rounds), harnesses.map(harnessOf));
else if (mode === "report" && first !== undefined) report(first);
else throw new Error("Usage: node bench/heap-probe.ts measure <job> <rounds> <name>=<folder>... | report <folder>");
