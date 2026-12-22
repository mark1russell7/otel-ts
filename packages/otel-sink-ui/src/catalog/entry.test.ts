import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));

/** The bare package names that a file and its relative imports load, from the root file down. */
const packagesOf = (file: string, seen: Set<string> = new Set()): Set<string> => {
  const found = new Set<string>();
  if (seen.has(file)) return found;
  seen.add(file);
  const text = readFileSync(file, "utf8");
  for (const match of text.matchAll(/(?:^|\n)\s*(?:import|export)\s[^;]*?from\s+"([^"]+)"|(?:^|\n)\s*import\s+"([^"]+)"/g)) {
    const target = match[1] ?? match[2] ?? "";
    if (target.startsWith(".")) for (const name of packagesOf(resolve(dirname(file), target), seen)) found.add(name);
    else if (!target.startsWith("node:")) found.add(target.startsWith("@") ? target.split("/").slice(0, 2).join("/") : (target.split("/")[0] ?? target));
  }
  return found;
};

describe("the entry ./catalog", () => {
  it("loads neither React nor a Grafana package, from the entry down", () => {
    const loaded = [...packagesOf(join(here, "index.ts"))].sort();
    expect(loaded.filter((name) => name.startsWith("@grafana/") || name === "react" || name === "react-dom")).toStrictEqual([]);
    expect(loaded).toStrictEqual(["@mark1russell7/algebra", "@mark1russell7/optional", "@mark1russell7/quantity"]);
  });

  it("has the module mount.tsx as the one that loads them", () => {
    const loaded = packagesOf(join(here, "mount.tsx"));
    expect(loaded.has("react")).toBe(true);
    expect(loaded.has("@grafana/ui")).toBe(true);
  });
});
