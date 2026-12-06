// The gates of the override "i18next-pseudo>i18next" in pnpm-workspace.yaml. i18next-pseudo 2.2.1 comes with
// @grafana/i18n and asks for i18next ^19.1.0, which has the advisory GHSA-6jcc-5g8w-32mx (fixed in 26.3.4). The
// override gives it the 26 line. Each gate reads its input as a stream.
import { createReadStream, realpathSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { importedNames, lockedVersions } from "./router.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const lockfile = join(root, "..", "..", "pnpm-lock.yaml");

/** The first version with the fix of GHSA-6jcc-5g8w-32mx. */
const FIXED = [26, 3, 4];

/** In the store of pnpm, the dependencies of a package are links next to its folder. */
const besideOf = (dir: string, name: string): string => {
  let modules = dirname(dir);
  while (basename(modules) !== "node_modules") modules = dirname(modules);
  return realpathSync(join(modules, name));
};
const ui = realpathSync(join(root, "node_modules", "@grafana", "ui"));
const i18n = besideOf(ui, "@grafana/i18n");
const pseudo = besideOf(i18n, "i18next-pseudo");
const fromPseudo = createRequire(join(pseudo, "package.json"));

const manifest = async (dir: string): Promise<{ version: string; dependencies?: Record<string, string> }> =>
  JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as { version: string; dependencies?: Record<string, string> };

/** True when a version is at or past FIXED. */
const fixed = (version: string): boolean => {
  const parts = version.split(/[.-]/).slice(0, 3).map(Number);
  const at = FIXED.findIndex((floor, i) => (parts[i] ?? 0) !== floor);
  return at === -1 || (parts[at] ?? 0) > (FIXED[at] ?? 0);
};

async function* chunks(text: string, size: number): AsyncGenerator<string> {
  for (let i = 0; i < text.length; i += size) yield text.slice(i, i + size);
}

describe("lockedVersions", () => {
  it("reads the keys of the section packages only, across chunks", async () => {
    const lock = [
      "importers:",
      "  i18next@1.0.0:",
      "packages:",
      "  i18next@19.9.2:",
      "  i18next@26.7.2(typescript@7.0.2):",
      "  i18next-pseudo@2.2.1:",
      "  '@scope/i18next@3.0.0':",
      "snapshots:",
      "  i18next@19.9.2:",
    ].join("\n");
    for (const size of [1, 6, 1000]) expect([...(await lockedVersions(chunks(lock, size), "i18next"))]).toEqual(["19.9.2", "26.7.2"]);
  });

  it("compares a version with the fix", () => {
    expect(["26.3.4", "26.3.10", "26.4.0", "27.0.0"].every(fixed)).toBe(true);
    expect(["19.9.2", "26.3.3", "26.2.9", "25.9.9"].some(fixed)).toBe(false);
  });
});

describe("the override of i18next under i18next-pseudo", () => {
  it("the lockfile has no i18next before 26.3.4", async () => {
    const versions = await lockedVersions(createReadStream(lockfile), "i18next");
    expect(versions.size).toBeGreaterThan(0);
    expect([...versions].filter((version) => !fixed(version))).toEqual([]);
  });

  it("i18next-pseudo gets an i18next with the fix", async () => {
    const version = (await manifest(dirname(fromPseudo.resolve("i18next/package.json")))).version;
    expect(fixed(version), `i18next ${version} under i18next-pseudo`).toBe(true);
  });

  it("the code of i18next-pseudo takes nothing from i18next at run time", async () => {
    const files = (await readdir(pseudo, { recursive: true })).filter((file) => /\.[cm]?js$/.test(file) && !file.includes("node_modules"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) expect([...(await importedNames(createReadStream(join(pseudo, file)), "i18next"))], file).toEqual([]);
  });

  it("makes a pseudo locale with the i18next of the override, as @grafana/i18n does", async () => {
    interface Instance {
      use(module: object): Instance;
      init(options: object): Promise<unknown>;
      t(key: string): string;
    }
    const { default: i18next } = (await import(pathToFileURL(fromPseudo.resolve("i18next")).href)) as { default: { createInstance(): Instance } };
    const loaded = fromPseudo("i18next-pseudo") as { default?: new (options: object) => object } & (new (options: object) => object);
    const Pseudo = loaded.default ?? loaded;
    const instance = i18next.createInstance();
    instance.use(new Pseudo({ languageToPseudo: "pseudo", enabled: true, wrapped: true }));
    await instance.init({ lng: "pseudo", resources: { pseudo: { translation: { hello: "Hello" } } }, postProcess: ["pseudo"] });
    const text = instance.t("hello");
    // Each letter has a mark, each vowel is two, and the brackets show the bounds of the text.
    expect(text).toBe("[Ḥḛḛḽḽṓṓ]");
  });

  it("ends when i18next-pseudo asks for a fixed i18next, or @grafana/i18n drops it: then remove the override", async () => {
    expect((await manifest(i18n)).dependencies?.["i18next-pseudo"], "@grafana/i18n does not depend on i18next-pseudo: remove the override").toBeDefined();
    const range = (await manifest(pseudo)).dependencies?.["i18next"] ?? "";
    expect(fixed(range.replace(/^[^\d]*/, "")), `i18next-pseudo asks for i18next ${range}, a fixed line: remove the override`).toBe(false);
  });
});
