// The gates of the router stub (scripts/shims/router-compat), and the stub itself. The stub keeps react-router 6
// (GHSA-x8j4-g9rr-8j87) out of the install and the bundle, because @grafana/ui 13.3.2 takes only `Link` from
// react-router-dom-v5-compat. Each gate reads its input as a stream.
import { spawnSync } from "node:child_process";
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { COMPAT, dependentsOf, importedNames, packageImports, vulnerableLines } from "./router.ts";
import * as stub from "./shims/router-compat/index.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const workspace = join(root, "..", "..");
const store = join(workspace, "node_modules", ".pnpm");
const stubSource = join(root, "scripts", "shims", "router-compat", "index.ts");

/** This function gives a text as chunks of the given size, so that a line goes across chunks. */
async function* chunks(text: string, size: number): AsyncGenerator<string> {
  for (let i = 0; i < text.length; i += size) yield text.slice(i, i + size);
}

/** The names that the stub exports: values and types. */
const stubNames = (): Set<string> =>
  new Set([...readFileSync(stubSource, "utf8").matchAll(/^export (?:interface|type|const|function|class) (\w+)/gm)].map((m) => m[1] as string));

describe("the stub of react-router-dom-v5-compat", () => {
  it("renders Link as an anchor, with a text target as its href", () => {
    const html = renderToStaticMarkup(createElement(stub.Link, { to: "/explore?left=1", className: "x" }, "Explore"));
    expect(html).toBe('<a class="x" href="/explore?left=1">Explore</a>');
  });

  it("gives an object target as the text of its path", () => {
    const html = renderToStaticMarkup(createElement(stub.Link, { to: { pathname: "/d/abc", search: "orgId=1", hash: "panel-2" } }, "Board"));
    expect(html).toBe('<a href="/d/abc?orgId=1#panel-2">Board</a>');
  });

  it("does not give the props of a router to the anchor", () => {
    const html = renderToStaticMarkup(createElement(stub.Link, { to: "/a", replace: true, state: { x: 1 }, reloadDocument: true, relative: "path" }, "A"));
    expect(html).toBe('<a href="/a">A</a>');
  });

  it("writes a path as createPath of react-router does", () => {
    expect(stub.createPath({})).toBe("/");
    expect(stub.createPath({ pathname: "/a", search: "?", hash: "#" })).toBe("/a");
    expect(stub.createPath({ pathname: "/a", search: "?b=1", hash: "#c" })).toBe("/a?b=1#c");
  });
});

describe("importedNames", () => {
  const code = [
    "import { jsx } from 'react/jsx-runtime';",
    "import { Link as Link$1, NavLink } from 'react-router-dom-v5-compat';",
    "export {",
    "  useNavigate,",
    "  type Location as Where",
    "} from \"react-router-dom-v5-compat\";",
    "var compat = require('react-router-dom-v5-compat');",
    "const a = compat.useLocation(); const b = notcompat.Other;",
    "const c = require('react-router-dom-v5-compat').Routes;",
    "import * as all from 'react-router-dom-v5-compat'; all.Outlet;",
    "import Router, { Route } from 'react-router-dom-v5-compat';",
    "import { Other } from 'react-router-dom';",
  ].join("\n");

  it.each([1, 3, 7, 64, 10_000])("finds each name when the chunks have %i characters", async (size) => {
    const names = await importedNames(chunks(code, size), COMPAT);
    expect([...names].sort()).toEqual(["Link", "NavLink", "Outlet", "Route", "Routes", "default", "Location", "useLocation", "useNavigate"].sort());
  });

  it("reads a module name and a variable name with special characters as literal text", async () => {
    const odd = "we\\ird$.(mod)";
    const text = [
      `var $c = require('${odd}'); $c.Link; x$c.NotThis; $cc.NotThat;`,
      "import { Wrong } from 'weXird$Z(mod)';",
      "import { Also } from 'we\\\\ird$.(mod)x';",
    ].join("\n");
    expect([...(await importedNames(chunks(text, 4), odd))]).toEqual(["Link"]);
  });

  it("reads bytes, with a character of two bytes across two chunks", async () => {
    const bytes = new TextEncoder().encode("// é\nimport { Link } from 'react-router-dom-v5-compat';\n");
    async function* split(): AsyncGenerator<Uint8Array> {
      yield bytes.slice(0, 4);
      yield bytes.slice(4);
    }
    expect([...(await importedNames(split(), COMPAT))]).toEqual(["Link"]);
  });
});

describe("vulnerableLines", () => {
  it("finds react-router 6 and @remix-run/router across chunks, and not react-router 5", async () => {
    const lock = "  react-router@5.3.4:\n  react-router@6.30.6(react@19.3.1):\n  '@remix-run/router@1.23.4':\n  react-router-dom@5.3.4:\n";
    expect(await vulnerableLines(chunks(lock, 5))).toEqual(["react-router@6.30.6(react@19.3.1):", "'@remix-run/router@1.23.4':"]);
  });
});

describe("the gates of the stub", () => {
  it("each name that a package takes from react-router-dom-v5-compat is a name of the stub", async () => {
    const dependents = await dependentsOf(store, COMPAT);
    // @grafana/ui depends on the package. A store with no dependent is a broken read, not a pass.
    expect(dependents.some((dir) => dir.replace(/\\/g, "/").endsWith("@grafana/ui"))).toBe(true);
    const exported = stubNames();
    const missing: string[] = [];
    for (const dir of dependents) {
      for (const [name, file] of await packageImports(dir, COMPAT)) if (!exported.has(name)) missing.push(`${name} (${file})`);
    }
    expect(missing, "a dependent takes a name that the stub does not have: add it to the stub, with a test").toEqual([]);
  }, 60_000);

  it("the lockfile has no react-router 6 and no @remix-run/router", async () => {
    expect(await vulnerableLines(createReadStream(join(workspace, "pnpm-lock.yaml")))).toEqual([]);
  });

  it("ends when @grafana/ui does not depend on react-router-dom-v5-compat: then remove the stub and its override", async () => {
    const ui = (await dependentsOf(store, COMPAT)).find((dir) => dir.replace(/\\/g, "/").endsWith("@grafana/ui"));
    const manifest = JSON.parse(readFileSync(join(ui ?? "", "package.json"), "utf8")) as { version: string; dependencies?: Record<string, string> };
    expect(manifest.dependencies?.[COMPAT], `@grafana/ui ${manifest.version} does not depend on ${COMPAT}: remove the stub`).toBeDefined();
  });

  it("the packed package gives a consumer no path to react-router 6", () => {
    const out = mkdtempSync(join(tmpdir(), "otel-sink-ui-pack-"));
    try {
      const pack = spawnSync("pnpm", ["pack", "--pack-destination", out], { cwd: root, encoding: "utf8", shell: process.platform === "win32" });
      expect(pack.status, pack.stderr).toBe(0);
      const tarball = pack.stdout.trim().split(/\r?\n/).at(-1) ?? "";
      const name = tarball.slice(Math.max(tarball.lastIndexOf("/"), tarball.lastIndexOf("\\")) + 1);
      const list = spawnSync("tar", ["-tzf", name], { cwd: out, encoding: "utf8" });
      expect(list.status, list.stderr).toBe(0);
      const files = list.stdout.split(/\r?\n/);
      const bundle = ["package/dist/bundle/otel-sink-ui.js", "package/dist/bundle/otel-sink-ui.js.LEGAL.txt"].filter((f) => files.includes(f));
      // CI builds before the tests, so its package has the bundle.
      if (process.env["CI"]) expect(bundle.length, "the package has no bundle: build it first").toBe(2);
      expect(spawnSync("tar", ["-xzf", name, "package/package.json", ...bundle], { cwd: out }).status).toBe(0);
      const manifest = JSON.parse(readFileSync(join(out, "package", "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
      const runtime = ["dependencies", "peerDependencies", "optionalDependencies"].flatMap((field) => Object.keys(manifest[field] ?? {}));
      expect(runtime.filter((dep) => /^(?:@grafana\/|react-router|@remix-run\/|i18next)/.test(dep))).toEqual([]);
      for (const file of bundle) expect(readFileSync(join(out, file), "utf8"), file).not.toMatch(/@remix-run\/router|react-router@?6|react-router-dom-v5-compat/);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 120_000);
});

describe("the stub has the names of its gates", () => {
  it("exports Link and createPath as values", () => {
    expect(Object.keys(stub).sort()).toEqual(["Link", "createPath"]);
    expect(existsSync(stubSource)).toBe(true);
  });
});
