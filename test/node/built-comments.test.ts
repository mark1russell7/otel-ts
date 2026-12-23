import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/*
 * V8 keeps the source text of each loaded module on the heap. Thus a doc comment in a built file costs memory in each
 * service that loads the file. The build writes the JavaScript with no comments, and the declarations keep them.
 */

const root = resolve(import.meta.dirname, "..", "..");
const tsc = join(dirname(createRequire(import.meta.url).resolve("typescript/package.json")), "bin", "tsc");

/** The built files that `/node/context` loads: the memory gate measures this entry */
const CONTEXT_FILES = ["context-attributes", "context-keys", "context-propagator", "logs-api", "node-context", "node-registration"];

/** The last compiler project of the build script: it writes the JavaScript that npm gets */
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts: { build: string } };
const project = [...manifest.scripts.build.matchAll(/\btsc (?:-b|-p (\S+))/g)].at(-1)?.[1] ?? "tsconfig.json";

let out = "";
beforeAll(() => {
  out = mkdtempSync(join(tmpdir(), "otel-ts-built-"));
  execFileSync(process.execPath, [tsc, "-p", project, "--outDir", out], { cwd: root });
}, 60_000);
afterAll(() => {
  rmSync(out, { recursive: true, force: true });
});

describe("the built JavaScript", () => {
  it.each(CONTEXT_FILES)("%s.js has no comment, and it names its source map", (name) => {
    const text = readFileSync(join(out, `${name}.js`), "utf8");
    expect(text).not.toContain("/**");
    // A line comment at the start of a line. The one that stays names the source map.
    expect(text.match(/^\s*\/\/.*$/gm)).toEqual([`//# sourceMappingURL=${name}.js.map`]);
  });
});
