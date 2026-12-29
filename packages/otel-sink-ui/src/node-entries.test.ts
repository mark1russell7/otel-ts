import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

/**
 * A server imports the root entry and the entry `./catalog` in Node.js, with only the dependencies of the manifest.
 * Version 0.1.13 did not load there: `exemplars.ts` imported `units.ts`, and `units.ts` imports `@grafana/data`, which
 * is a development dependency. The tests of this repository did not see it, because the workspace has the package.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  readonly dependencies: Readonly<Record<string, string>>;
  readonly publishConfig: { readonly exports: Readonly<Record<string, string | { readonly default: string }>> };
};

/** This function gives the packages that an entry imports in its modules, with no type imports. */
async function packagesOf(entry: string): Promise<string[]> {
  const { metafile } = await build({ entryPoints: [join(root, entry)], absWorkingDir: root, bundle: true, write: false, metafile: true, packages: "external", format: "esm", platform: "node", logLevel: "silent" });
  const paths = Object.values(metafile.inputs).flatMap((input) => input.imports.filter((each) => each.external === true).map((each) => each.path));
  return [...new Set(paths.map((path) => path.split("/").slice(0, path.startsWith("@") ? 2 : 1).join("/")))].sort();
}

/** The entries that the build does not bundle: Node.js resolves their imports from the dependencies. */
const entries = Object.entries(manifest.publishConfig.exports).flatMap(([name, target]) => {
  const file = typeof target === "string" ? target : target.default;
  return file.endsWith(".js") && !file.startsWith("./dist/bundle/") ? [{ name, source: file.replace("./dist/", "src/").replace(/\.js$/, ".ts") }] : [];
});

describe("the entries with no bundle", () => {
  it("are the root, the checks of a query, the query over procedures, the id of a log record, the alert records, the transformations and the catalog", () => {
    expect(entries.map((each) => each.name)).toEqual([".", "./query-check", "./procedure-query", "./log-id", "./alert-records", "./transformations", "./catalog"]);
  });

  it.each(entries)("$name imports only the dependencies of the manifest", async ({ source }) => {
    const imported = await packagesOf(source);
    // The checks of a query have no import. Each other entry has some, so an empty list there is an error of this test.
    expect(imported.length > 0).toBe(source !== "src/query-check.ts");
    expect(imported.filter((name) => !(name in manifest.dependencies))).toEqual([]);
  });

  it("the query over procedures, the id of a log record, the alert records and the transformations stay light", async () => {
    // A page loads these entries before the bundle, so a new import here needs a reason.
    expect(await packagesOf("src/procedure-query.ts")).toEqual(["@mark1russell7/optional", "@mark1russell7/otel-ts", "@opentelemetry/api"]);
    expect(await packagesOf("src/log-id.ts")).toEqual(["@mark1russell7/optional", "@mark1russell7/rigor-generators"]);
    expect(await packagesOf("src/alert-records.ts")).toEqual(["@mark1russell7/optional", "@mark1russell7/quantity"]);
    expect(await packagesOf("src/frames.ts")).toEqual(["@mark1russell7/optional", "@mark1russell7/rigor-statistics"]);
  });
});
