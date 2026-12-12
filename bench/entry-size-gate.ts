/**
 * The pure part of the size gate of the browser entries (`bench/entry-size.ts`). It reads the metafile of one esbuild
 * bundle with code splitting: the chunks that a page loads at the start, the chunks that it loads later with `import()`,
 * and the inputs that must stay out of the start.
 */

/** The part of an esbuild metafile that the gate reads */
export interface SizeMetafile {
  readonly outputs: Readonly<
    Record<
      string,
      {
        readonly entryPoint?: string;
        readonly inputs: Readonly<Record<string, unknown>>;
        readonly imports: readonly { readonly path: string; readonly kind: string; readonly external?: boolean }[];
      }
    >
  >;
}

/** The chunks of one entry */
export interface EntryChunks {
  /** The output of the entry and each chunk that it imports with a static import, also through other chunks */
  readonly start: readonly string[];
  /** Each other JavaScript chunk: a page loads it later with `import()` */
  readonly lazy: readonly string[];
}

/** The browser entries of the package: the name of the export and its source file */
export const BROWSER_ENTRIES: readonly { readonly name: string; readonly source: string }[] = [
  { name: ".", source: "src/index.ts" },
  { name: "./zone", source: "src/zone.ts" },
  { name: "./core", source: "src/core.ts" },
];

/** The inputs that only `import()` loads: the monitors of lag and the module that starts them */
export const LAZY_INPUTS: readonly RegExp[] = [/\/node_modules\/@mark1russell7\/lag\//, /(^|\/)src\/page-lag\.ts$/];

/**
 * This function gives the start chunks and the lazy chunks of the entry `source` in `metafile`.
 *
 * @param metafile - The metafile of a bundle with code splitting.
 * @param source - The source file of the entry, as the metafile names it.
 * @returns The chunks, in the order of the outputs.
 */
export function entryChunks(metafile: SizeMetafile, source: string): EntryChunks {
  const outputs = Object.entries(metafile.outputs).filter(([path]) => path.endsWith(".js"));
  const entry = outputs.find(([, output]) => output.entryPoint === source);
  if (!entry) throw new Error(`The metafile has no output of the entry ${source}`);
  const start = new Set<string>();
  const queue = [entry[0]];
  for (let path = queue.pop(); path !== undefined; path = queue.pop()) {
    if (start.has(path)) continue;
    start.add(path);
    for (const imported of metafile.outputs[path]?.imports ?? []) {
      if (!imported.external && imported.kind === "import-statement") queue.push(imported.path);
    }
  }
  return {
    start: outputs.map(([path]) => path).filter((path) => start.has(path)),
    lazy: outputs.map(([path]) => path).filter((path) => !start.has(path)),
  };
}

/**
 * This function gives each input of `chunks` that a pattern of `patterns` matches.
 *
 * @param metafile - The metafile of the bundle.
 * @param chunks - The paths of the outputs to read.
 * @param patterns - The patterns of the inputs.
 * @returns The matching inputs, sorted, each one time.
 */
export function matchingInputs(metafile: SizeMetafile, chunks: readonly string[], patterns: readonly RegExp[]): string[] {
  const found = new Set<string>();
  for (const chunk of chunks) {
    for (const input of Object.keys(metafile.outputs[chunk]?.inputs ?? {})) {
      if (patterns.some((pattern) => pattern.test(input.replaceAll("\\", "/")))) found.add(input);
    }
  }
  return [...found].sort();
}

/** The sizes of one entry of one tree, in bytes */
export interface EntrySize {
  readonly entry: string;
  readonly tree: string;
  readonly startBytes: number;
  readonly startGzip: number;
  readonly lazyBytes: number;
  readonly lazyGzip: number;
}

/**
 * This function gives a Markdown table of `sizes`. Each row of a tree after the first has the change from the row of
 * the first tree for the same entry.
 *
 * @param sizes - The sizes, the rows of the first tree first.
 * @returns The lines of the table.
 */
export function sizeTable(sizes: readonly EntrySize[]): string[] {
  const kib = (bytes: number): string => (bytes / 1024).toFixed(1);
  const change = (now: number, before: number | undefined): string => {
    if (before === undefined) return "";
    const delta = now - before;
    return ` (${delta >= 0 ? "+" : "-"}${kib(Math.abs(delta))})`;
  };
  const firstTree = sizes[0]?.tree;
  const lines = [
    "| Entry | Tree | Start, KiB | Start gzip, KiB | Lazy, KiB | Lazy gzip, KiB |",
    "| --- | --- | ---: | ---: | ---: | ---: |",
  ];
  for (const size of sizes) {
    const before = size.tree === firstTree ? undefined : sizes.find((row) => row.tree === firstTree && row.entry === size.entry);
    lines.push(
      `| \`${size.entry}\` | ${size.tree} | ${kib(size.startBytes)}${change(size.startBytes, before?.startBytes)} | ` +
        `${kib(size.startGzip)}${change(size.startGzip, before?.startGzip)} | ${kib(size.lazyBytes)}${change(size.lazyBytes, before?.lazyBytes)} | ` +
        `${kib(size.lazyGzip)}${change(size.lazyGzip, before?.lazyGzip)} |`,
    );
  }
  return lines;
}
