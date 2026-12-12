import { describe, expect, it } from "vitest";
import { LAZY_INPUTS, entryChunks, matchingInputs, sizeTable, type SizeMetafile } from "../../bench/entry-size-gate.ts";

const LAG = "node_modules/.pnpm/@mark1russell7+lag@0.5.4/node_modules/@mark1russell7/lag/dist/index.js";

/** A metafile of one entry: two start chunks, one lazy chunk with the monitors of lag, and an external import */
function metafile(lagAtStart: boolean): SizeMetafile {
  return {
    outputs: {
      "out/index.js": {
        entryPoint: "src/index.ts",
        inputs: { "src/index.ts": {}, "src/init.ts": {} },
        imports: [
          { path: "out/chunk-a.js", kind: "import-statement" },
          { path: "out/chunk-lag.js", kind: "dynamic-import" },
          { path: "zone.js", kind: "import-statement", external: true },
        ],
      },
      "out/chunk-a.js": {
        inputs: { "node_modules/@opentelemetry/api/build/index.js": {}, ...(lagAtStart ? { [LAG]: {} } : {}) },
        imports: [{ path: "out/chunk-b.js", kind: "import-statement" }],
      },
      "out/chunk-b.js": { inputs: { "src/semconv.ts": {} }, imports: [] },
      "out/chunk-lag.js": {
        inputs: { "src/page-lag.ts": {}, [LAG]: {} },
        imports: [{ path: "out/chunk-b.js", kind: "import-statement" }],
      },
      "out/chunk-lag.js.map": { inputs: {}, imports: [] },
    },
  };
}

describe("entryChunks", () => {
  it("gives the start chunks through static imports, and each other chunk as lazy", () => {
    expect(entryChunks(metafile(false), "src/index.ts")).toEqual({
      start: ["out/index.js", "out/chunk-a.js", "out/chunk-b.js"],
      lazy: ["out/chunk-lag.js"],
    });
  });

  it("throws for an entry that the metafile does not have", () => {
    expect(() => entryChunks(metafile(false), "src/zone.ts")).toThrow("src/zone.ts");
  });
});

describe("matchingInputs", () => {
  it("finds no code of lag in the start chunks when import() loads it", () => {
    const file = metafile(false);
    const { start, lazy } = entryChunks(file, "src/index.ts");
    expect(matchingInputs(file, start, LAZY_INPUTS)).toEqual([]);
    expect(matchingInputs(file, lazy, LAZY_INPUTS)).toEqual([LAG, "src/page-lag.ts"]);
  });

  it("finds the code of lag in a start chunk that has it", () => {
    const file = metafile(true);
    expect(matchingInputs(file, entryChunks(file, "src/index.ts").start, LAZY_INPUTS)).toEqual([LAG]);
  });

  it("reads the paths of Windows", () => {
    const file: SizeMetafile = { outputs: { "out/index.js": { entryPoint: "src\\index.ts", inputs: { "src\\page-lag.ts": {} }, imports: [] } } };
    expect(matchingInputs(file, ["out/index.js"], LAZY_INPUTS)).toEqual(["src\\page-lag.ts"]);
  });
});

describe("sizeTable", () => {
  it("gives the change from the first tree for each entry", () => {
    const lines = sizeTable([
      { entry: ".", tree: "base", startBytes: 10_240, startGzip: 4_096, lazyBytes: 0, lazyGzip: 0 },
      { entry: ".", tree: "head", startBytes: 10_752, startGzip: 4_096, lazyBytes: 20_480, lazyGzip: 7_168 },
    ]);
    expect(lines.slice(2)).toEqual([
      "| `.` | base | 10.0 | 4.0 | 0.0 | 0.0 |",
      "| `.` | head | 10.5 (+0.5) | 4.0 (+0.0) | 20.0 (+20.0) | 7.0 (+7.0) |",
    ]);
  });
});
