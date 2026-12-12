/**
 * The size gate of the browser entries. For each entry (`.`, `./zone`, `./core`), the script makes the bundle of an app
 * with esbuild: browser, ES module, code splitting, minified. It gives the bytes and the gzip bytes of the start chunks
 * (the chunks that a page loads at the start) and of the lazy chunks (the chunks that it loads later with `import()`).
 *
 * The gate fails when a start chunk has the code of the monitors of lag (`LAZY_INPUTS`), or when the module that starts
 * them is not in a lazy chunk. The bundle reads the source files, so the script needs no build. A second tree, for
 * example the base of a pull request in a folder inside this tree, gives the sizes before the change. Its packages come
 * from the `node_modules` of this tree.
 *
 * The script writes a Markdown table to the output, and to the summary of the job when `GITHUB_STEP_SUMMARY` is set.
 *
 * Usage: `node bench/entry-size.ts [base tree]`
 */
import { appendFileSync, existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { createPrinter } from "@mark1russell7/text/print";
import { BROWSER_ENTRIES, LAZY_INPUTS, entryChunks, matchingInputs, sizeTable, type EntrySize } from "./entry-size-gate.ts";

const print = createPrinter({ out: process.stdout, err: process.stderr });
const summaryPath = process.env["GITHUB_STEP_SUMMARY"];
const summary = summaryPath ? createPrinter({ out: { write: (text: string) => appendFileSync(summaryPath, text) } }) : undefined;

const head = fileURLToPath(new URL("..", import.meta.url));
const trees: { readonly label: string; readonly path: string }[] = [];
if (process.argv[2]) trees.push({ label: "base", path: resolve(process.argv[2]) });
trees.push({ label: "head", path: head });

const sizes: EntrySize[] = [];
const failures: string[] = [];
for (const tree of trees) {
  for (const entry of BROWSER_ENTRIES) {
    const result = await build({
      absWorkingDir: tree.path,
      entryPoints: [entry.source],
      outdir: "entry-size-out",
      bundle: true,
      splitting: true,
      format: "esm",
      platform: "browser",
      minify: true,
      write: false,
      metafile: true,
      define: { "process.env.NODE_ENV": '"production"' },
      logLevel: "error",
    });
    const metafile = result.metafile;
    if (!metafile) throw new Error(`esbuild gave no metafile for ${entry.source}`);
    const files = new Map((result.outputFiles ?? []).map((file) => [relative(tree.path, file.path).replaceAll("\\", "/"), file.contents]));
    const chunks = entryChunks(metafile, entry.source);
    const bytes = (paths: readonly string[]): number => paths.reduce((sum, path) => sum + (files.get(path)?.byteLength ?? 0), 0);
    const gzip = (paths: readonly string[]): number =>
      paths.reduce((sum, path) => sum + gzipSync(files.get(path) ?? new Uint8Array(), { level: 9 }).byteLength, 0);
    sizes.push({
      entry: entry.name,
      tree: tree.label,
      startBytes: bytes(chunks.start),
      startGzip: gzip(chunks.start),
      lazyBytes: bytes(chunks.lazy),
      lazyGzip: gzip(chunks.lazy),
    });

    for (const input of matchingInputs(metafile, chunks.start, LAZY_INPUTS)) {
      failures.push(`${tree.label} ${entry.name}: a start chunk has ${input}`);
    }
    const starter = /(^|\/)src\/page-lag\.ts$/;
    if (existsSync(join(tree.path, "src/page-lag.ts")) && matchingInputs(metafile, chunks.lazy, [starter]).length === 0) {
      failures.push(`${tree.label} ${entry.name}: no lazy chunk has src/page-lag.ts`);
    }
  }
}

const lines = [
  "### The bundle size of the browser entries",
  "",
  "An app bundle of each entry: esbuild, browser, ES module, code splitting, minified. Start: the chunks of the start of a page. Lazy: the chunks of `import()`.",
  "",
  ...sizeTable(sizes),
  "",
  failures.length === 0 ? "The start chunks have no code of the monitors of lag." : `FAIL: ${failures.length} problems`,
  ...failures.map((failure) => `- ${failure}`),
  "",
];
for (const line of lines) {
  print.line(line);
  summary?.line(line);
}
if (failures.length > 0) process.exitCode = 1;
