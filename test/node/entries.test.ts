import { readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { init, parse } from "es-module-lexer";
import { describe, expect, it } from "vitest";
import { CPU_ENGINES } from "../../bench/cpu-gate.ts";
import { ENGINES } from "../../bench/memory-gate.ts";
import { RUNTIME_METRICS_PACKAGE } from "../../src/node-env.js";
import { OTLP_EXPORTER_PACKAGES, type OtlpSignal } from "../../src/node-exporters.js";

const root = resolve(import.meta.dirname, "..", "..");

// The lexer reads the type-only imports and exports of TypeScript. The compiler API of the package typescript is
// not in TypeScript 7, so the test does not use it.
await init();

/**
 * The specifiers of the static imports and re-exports of the source file `file`. A dynamic import loads later, so it
 * is not in the list. With `withTypes` false, the list leaves out `import type` and `export type`: the compiler
 * removes them.
 */
function staticImports(file: string, withTypes: boolean): string[] {
  const [imports] = parse(readFileSync(file, "utf8"), file);
  return imports.flatMap((record) =>
    (record.type === "static" || record.type === "reexport-star") && (withTypes || !record.typeOnly) ? [record.specifier] : [],
  );
}

/**
 * The packages that the module graph of the source file `entry` imports at run
 * time. It follows the relative imports, and it leaves out `import type` and
 * `export type`, which the compiler removes.
 */
function runtimePackages(entry: string): string[] {
  return runtimeGraph(entry).packages;
}

/** The names of the source files that the module graph of the source file `entry` loads at run time, with `entry`. */
function runtimeFiles(entry: string): string[] {
  return runtimeGraph(entry).files;
}

/** The packages and the source files of the module graph of the source file `entry` at run time. */
function runtimeGraph(entry: string): { packages: string[]; files: string[] } {
  const packages = new Set<string>();
  const seen = new Set<string>();
  const files = [resolve(root, entry)];
  for (let file = files.pop(); file !== undefined; file = files.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    for (const specifier of staticImports(file, false)) {
      if (specifier.startsWith(".")) {
        files.push(resolve(dirname(file), specifier.replace(/\.js$/, ".ts")));
      } else {
        packages.add(specifier);
      }
    }
  }
  return { packages: [...packages].sort(), files: [...seen].map((file) => basename(file)).sort() };
}

const isAsyncBrowserContext = (name: string): boolean =>
  name === "async-browser-context" || name.startsWith("async-browser-context/");
const isZone = (name: string): boolean =>
  name === "zone.js" || name.startsWith("zone.js/") || name === "@opentelemetry/context-zone";

/** The package.json of otel-ts */
const manifest = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as {
  exports: Record<string, { types: string; import: string; default: string }>;
};

describe("the module graph of each entry", () => {
  it("@mark1russell7/otel-ts imports async-browser-context and not zone.js", () => {
    const packages = runtimePackages("src/index.ts");

    expect(packages).toContain("async-browser-context/opentelemetry");
    expect(packages.filter(isZone)).toEqual([]);
  });

  it("@mark1russell7/otel-ts/zone imports zone.js and not async-browser-context", () => {
    const packages = runtimePackages("src/zone.ts");

    expect(packages).toContain("@opentelemetry/context-zone");
    expect(packages.filter(isAsyncBrowserContext)).toEqual([]);
  });

  it("@mark1russell7/otel-ts/core imports no context library", () => {
    const packages = runtimePackages("src/core.ts");

    expect(packages.filter(isAsyncBrowserContext)).toEqual([]);
    expect(packages.filter(isZone)).toEqual([]);
  });

  it("the Node entries import no browser library", () => {
    for (const entry of ["src/node.ts", "src/node-context.ts", "src/node-env.ts", "src/node-export.ts", "src/node-testing.ts"]) {
      const packages = runtimePackages(entry);
      const browser = packages.filter(
        (name) => isAsyncBrowserContext(name) || isZone(name) || name.startsWith("@grafana/") || name.endsWith("-web"),
      );
      expect(browser, entry).toEqual([]);
    }
  });

  it("@mark1russell7/otel-ts/node/context imports no SDK of sdk-node, no exporter and no instrumentation", () => {
    // A small service imports this entry for the context only, so it must not load the SDK and the exporters
    expect(runtimePackages("src/node-context.ts")).toEqual([
      "@opentelemetry/api",
      "@opentelemetry/context-async-hooks",
      "@opentelemetry/core",
      "@opentelemetry/resources",
      "@opentelemetry/sdk-trace",
      "@opentelemetry/semantic-conventions",
    ]);
  });

  it("@mark1russell7/otel-ts/node/env imports node:fs and node:util only, and loads /node/export only with import()", () => {
    // A service reads its settings file with this entry before it starts /node/context. The exporters load later, and only
    // with an endpoint, so the entry must not import /node/export statically.
    expect(runtimePackages("src/node-env.ts")).toEqual(["node:fs", "node:util"]);
    expect(runtimeFiles("src/node-env.ts")).not.toContain("node-export.ts");
  });

  it("@mark1russell7/otel-ts/node/export loads the exporters on demand, and imports no SDK of sdk-node and no instrumentation", () => {
    // A program that starts /node/context exports with this entry, so it must not bring the SDK that /node/context leaves out.
    // Each OTLP exporter loads only when the variables name it, so a program installs only the exporters that it uses.
    const packages = runtimePackages("src/node-export.ts");
    const isExporter = (name: string): boolean => name.startsWith("@opentelemetry/exporter-");
    expect(packages.filter(isExporter)).toEqual([]);
    expect(runtimePackages("src/node.ts").filter(isExporter)).toEqual([]);
    expect(onDemandPackages("src/node-export.ts")).toHaveLength(6);
    expect(packages).toContain("@opentelemetry/sdk-logs");
    expect(packages.filter((name) => name === "@opentelemetry/sdk-node" || name.startsWith("@opentelemetry/instrumentation"))).toEqual([]);
    // /node/context does not load the exporters
    expect(runtimeFiles("src/node-context.ts")).not.toContain("node-exporters.ts");
    // /node/context and /node do not load the metric exporters: the NodeSDK of /node takes the readers of the program
    expect(runtimeFiles("src/node-context.ts")).not.toContain("node-metric-exporters.ts");
    expect(runtimeFiles("src/node.ts")).not.toContain("node-metric-exporters.ts");
  });

  it("@mark1russell7/otel-ts/context imports @opentelemetry/api only", () => {
    // The libraries and the browser bundles of apps import this entry, so it must stay light (CONTEXT-DESIGN.md, D2)
    expect(runtimePackages("src/context.ts")).toEqual(["@opentelemetry/api"]);
  });

  it("@mark1russell7/otel-ts/metric-keys imports @opentelemetry/api only", () => {
    // A gate of a program reads the rule of the metric attributes with this entry, so it must not bring an SDK
    expect(runtimePackages("src/metric-keys.ts")).toEqual(["@opentelemetry/api"]);
  });

  it("/node/context loads only the modules that its start uses", () => {
    // Each module adds its source and its code to the heap of each small service (the memory gate). A new module here
    // needs a reason: a rule that only the metric views or the handler of a call reads stays out.
    expect(runtimeFiles("src/node-context.ts")).toEqual([
      "context-attributes.ts",
      "context-keys.ts",
      "context-propagator.ts",
      "logs-api.ts",
      "node-context.ts",
      "node-registration.ts",
    ]);
  });

  it("@mark1russell7/otel-ts/incoming-span imports @opentelemetry/api only, and /node/context does not load it", () => {
    expect(runtimePackages("src/incoming-span.ts")).toEqual(["@opentelemetry/api"]);
    // Each service loads /node/context, so the span of the server stays out of it and out of /context.
    expect(runtimeFiles("src/node-context.ts")).not.toContain("incoming-span.ts");
    expect(runtimeFiles("src/node-context.ts")).not.toContain("span-run.ts");
  });

  it("@mark1russell7/otel-ts/semconv imports nothing, and /spans imports @opentelemetry/api only", () => {
    // Each library takes the names and the helpers, so they must cost no package. /node/context loads neither.
    expect(runtimePackages("src/semconv.ts")).toEqual([]);
    expect(runtimePackages("src/spans.ts")).toEqual(["@opentelemetry/api"]);
    expect(runtimeFiles("src/node-context.ts")).not.toContain("spans.ts");
    expect(runtimeFiles("src/context.ts")).not.toContain("semconv.ts");
  });

  it("@mark1russell7/otel-ts/node/profile imports the inspector and the async hooks of Node and the API only, and no other entry loads it", () => {
    // The collector of CPU and heap profiles needs no SDK and no native package. A service that does not profile pays nothing for it.
    expect(runtimePackages("src/node-profile.ts")).toEqual(["@opentelemetry/api", "node:async_hooks", "node:inspector/promises"]);
    expect(runtimePackages("src/cpu-profile.ts")).toEqual([]);
    expect(runtimePackages("src/heap-profile.ts")).toEqual([]);
    expect(runtimePackages("src/profile-dictionary.ts")).toEqual([]);
    for (const entry of ["src/node.ts", "src/node-context.ts", "src/node-export.ts", "src/index.ts"]) {
      expect(runtimeFiles(entry)).not.toContain("node-profile.ts");
    }
  });

  it("@mark1russell7/otel-ts/lag imports lag and the API only, and no other entry imports lag statically", () => {
    // lag is an optional peer (decision D7). The entry /node/env loads the entry /node of lag only on demand, and only
    // when lag is installed. init() of the main entries loads the monitors of lag (page-lag.ts) only on demand, in a page.
    expect(runtimePackages("src/lag.ts")).toEqual(["@mark1russell7/lag", "@opentelemetry/api"]);
    expect(runtimePackages("src/page-lag.ts")).toEqual(["@mark1russell7/lag", "@opentelemetry/api"]);
    for (const entry of ["src/index.ts", "src/zone.ts", "src/core.ts", "src/context.ts", "src/node.ts", "src/node-context.ts", "src/node-env.ts", "src/node-export.ts", "src/node-testing.ts"]) {
      expect(runtimePackages(entry), entry).not.toContain("@mark1russell7/lag");
      expect(runtimeFiles(entry), entry).not.toContain("page-lag.ts");
    }
    for (const entry of ["src/index.ts", "src/zone.ts", "src/core.ts"]) {
      expect(runtimeFiles(entry), entry).toContain("init.ts");
    }
  });

  it("@mark1russell7/otel-ts/pull imports the metrics SDK only", () => {
    // A lab run reads its metrics with this entry, so it must not start an SDK or load an exporter
    expect(runtimePackages("src/pull.ts")).toEqual(["@opentelemetry/sdk-metrics"]);
  });

  it("@mark1russell7/otel-ts/error imports the API and the plain-text helpers only", () => {
    // A page, a library and a service make an error record with no SDK, so it must stay light
    expect(runtimePackages("src/error-record.ts")).toEqual(["@mark1russell7/text", "@mark1russell7/text/redact", "@opentelemetry/api"]);
  });

  it("@mark1russell7/otel-ts/error-kind imports the API only, and /node/context does not load it", () => {
    // Each shared library puts a kind on its errors with this entry, so it must cost no package
    expect(runtimePackages("src/error-kind.ts")).toEqual(["@opentelemetry/api"]);
    expect(runtimeFiles("src/node-context.ts")).not.toContain("error-kind.ts");
  });

  it("@mark1russell7/otel-ts/error-view imports the same packages as /error, and no framework", () => {
    // Each front end uses the view, so it must not bring a framework or an SDK
    expect(runtimePackages("src/error-view.ts")).toEqual(["@mark1russell7/text", "@mark1russell7/text/redact", "@opentelemetry/api"]);
  });

  it("@mark1russell7/otel-ts/log imports the same packages as /error, and no SDK", () => {
    // Each library logs its diagnostics with this entry, so a library must not pay for an SDK
    expect(runtimePackages("src/log.ts")).toEqual(["@mark1russell7/text", "@mark1russell7/text/redact", "@opentelemetry/api"]);
  });

  it("@mark1russell7/otel-ts/trace-words imports the API only, and /node/context does not load it", () => {
    expect(runtimePackages("src/trace-words.ts")).toEqual(["@opentelemetry/api"]);
    expect(runtimeFiles("src/node-context.ts")).not.toContain("trace-words.ts");
  });

  it("@mark1russell7/otel-ts/call-trace imports the API only", () => {
    // A page with no SDK gives each call a trace context with it, so it must not bring an SDK
    expect(runtimePackages("src/call-trace.ts")).toEqual(["@opentelemetry/api"]);
  });

  it("@mark1russell7/otel-ts/page imports no package", () => {
    // A server makes the scripts of a page with it, and a page uses it before its import map
    expect(runtimePackages("src/page.ts")).toEqual([]);
    expect(runtimeFiles("src/page.ts")).toEqual(["constants.ts", "page.ts"]);
  });

  it("@mark1russell7/otel-ts/lag-profile imports no package", () => {
    // A page that starts its monitors itself loads only the choice of the profile, with no API and no bridge
    expect(runtimePackages("src/lag-profile.ts")).toEqual([]);
    expect(runtimeFiles("src/lag-profile.ts")).toEqual(["lag-profile.ts"]);
  });

  it("@mark1russell7/otel-ts/otlp has types only", () => {
    // A page and the sink share the types of the OTLP JSON body, so the entry must load no code
    expect(runtimePackages("src/otlp-json.ts")).toEqual([]);
  });

  it("@mark1russell7/otel-ts/weaver imports no package", () => {
    // A test of a page makes the samples of Weaver with no SDK
    expect(runtimePackages("src/weaver.ts")).toEqual([]);
  });

  it("@mark1russell7/otel-ts/page-health imports the live mark, the API and the plain-text helpers only", () => {
    // A page reports its errors and crashes with no SDK, so it must not bring an SDK or Faro
    expect(runtimePackages("src/page-health.ts")).toEqual([
      "@mark1russell7/text",
      "@mark1russell7/text/redact",
      "@opentelemetry/api",
      "page-lifecycle-tracker/live-mark",
    ]);
  });

  it("@mark1russell7/otel-ts/page-usage imports the API only", () => {
    // A site records its usage with no SDK and with no live mark, so it must cost no package
    expect(runtimePackages("src/page-usage.ts")).toEqual(["@opentelemetry/api"]);
  });

  it("@mark1russell7/otel-ts/inspector and /inspector-view import the API only, and no framework", () => {
    // Each page mounts the inspector, also a page with no SDK, so it must not bring an SDK or a framework
    expect(runtimePackages("src/inspector.ts")).toEqual(["@opentelemetry/api"]);
    expect(runtimePackages("src/inspector-view.ts")).toEqual(["@opentelemetry/api"]);
  });

  it("the engines of the memory gate are the packages that its children load", () => {
    // The child loads the API with import(), and the two entries from dist with import(): their source graphs count.
    const child = staticImports(resolve(root, "bench/memory-child.ts"), false).filter((specifier) => !specifier.startsWith("."));
    const loaded = new Set([...child, "@opentelemetry/api", ...runtimePackages("src/node-context.ts"), ...runtimePackages("src/node.ts")].filter((specifier) => !specifier.startsWith("node:")).map(packageOf));
    expect([...ENGINES]).toEqual([...loaded].sort());
  });

  it("the engines of the CPU gate are the packages that its child loads", () => {
    // The child loads the entry /node/profile from dist with import(): its source graph counts.
    const child = staticImports(resolve(root, "bench/cpu-child.ts"), false).filter((specifier) => !specifier.startsWith("."));
    const loaded = new Set([...child, ...runtimePackages("src/node-profile.ts")].filter((specifier) => !specifier.startsWith("node:")).map(packageOf));
    expect([...CPU_ENGINES]).toEqual([...loaded].sort());
  });

  it("package.json exports each entry from its build output", () => {
    expect(manifest.exports).toEqual({
      ".": { types: "./dist/index.d.ts", import: "./dist/index.js", default: "./dist/index.js" },
      "./zone": { types: "./dist/zone.d.ts", import: "./dist/zone.js", default: "./dist/zone.js" },
      "./core": { types: "./dist/core.d.ts", import: "./dist/core.js", default: "./dist/core.js" },
      "./context": { types: "./dist/context.d.ts", import: "./dist/context.js", default: "./dist/context.js" },
      "./metric-keys": { types: "./dist/metric-keys.d.ts", import: "./dist/metric-keys.js", default: "./dist/metric-keys.js" },
      "./incoming-span": { types: "./dist/incoming-span.d.ts", import: "./dist/incoming-span.js", default: "./dist/incoming-span.js" },
      "./node": { types: "./dist/node.d.ts", import: "./dist/node.js", default: "./dist/node.js" },
      "./node/context": { types: "./dist/node-context.d.ts", import: "./dist/node-context.js", default: "./dist/node-context.js" },
      "./node/env": { types: "./dist/node-env.d.ts", import: "./dist/node-env.js", default: "./dist/node-env.js" },
      "./node/export": { types: "./dist/node-export.d.ts", import: "./dist/node-export.js", default: "./dist/node-export.js" },
      "./node/testing": { types: "./dist/node-testing.d.ts", import: "./dist/node-testing.js", default: "./dist/node-testing.js" },
      "./lag": { types: "./dist/lag.d.ts", import: "./dist/lag.js", default: "./dist/lag.js" },
      "./lag-profile": { types: "./dist/lag-profile.d.ts", import: "./dist/lag-profile.js", default: "./dist/lag-profile.js" },
      "./pull": { types: "./dist/pull.d.ts", import: "./dist/pull.js", default: "./dist/pull.js" },
      "./error": { types: "./dist/error-record.d.ts", import: "./dist/error-record.js", default: "./dist/error-record.js" },
      "./error-kind": { types: "./dist/error-kind.d.ts", import: "./dist/error-kind.js", default: "./dist/error-kind.js" },
      "./error-view": { types: "./dist/error-view.d.ts", import: "./dist/error-view.js", default: "./dist/error-view.js" },
      "./trace-words": { types: "./dist/trace-words.d.ts", import: "./dist/trace-words.js", default: "./dist/trace-words.js" },
      "./call-trace": { types: "./dist/call-trace.d.ts", import: "./dist/call-trace.js", default: "./dist/call-trace.js" },
      "./otlp": { types: "./dist/otlp-json.d.ts", import: "./dist/otlp-json.js", default: "./dist/otlp-json.js" },
      "./page-health": { types: "./dist/page-health.d.ts", import: "./dist/page-health.js", default: "./dist/page-health.js" },
      "./page-usage": { types: "./dist/page-usage.d.ts", import: "./dist/page-usage.js", default: "./dist/page-usage.js" },
      "./page": { types: "./dist/page.d.ts", import: "./dist/page.js", default: "./dist/page.js" },
      "./log": { types: "./dist/log.d.ts", import: "./dist/log.js", default: "./dist/log.js" },
      "./weaver": { types: "./dist/weaver.d.ts", import: "./dist/weaver.js", default: "./dist/weaver.js" },
      "./semconv": { types: "./dist/semconv.d.ts", import: "./dist/semconv.js", default: "./dist/semconv.js" },
      "./spans": { types: "./dist/spans.d.ts", import: "./dist/spans.js", default: "./dist/spans.js" },
      "./node/profile": { types: "./dist/node-profile.d.ts", import: "./dist/node-profile.js", default: "./dist/node-profile.js" },
      "./inspector": { types: "./dist/inspector.d.ts", import: "./dist/inspector.js", default: "./dist/inspector.js" },
      "./inspector-view": { types: "./dist/inspector-view.d.ts", import: "./dist/inspector-view.js", default: "./dist/inspector-view.js" },
    });
  });
});

/** The package name of an import specifier, for example `@opentelemetry/api` for `@opentelemetry/api/x`. */
const packageOf = (specifier: string): string => specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");

/** The packages that the module graph of the source file `entry` imports, with `import type`: a program needs each one to type-check. */
function allPackages(entry: string): string[] {
  const packages = new Set<string>();
  const seen = new Set<string>();
  const files = [resolve(root, entry)];
  for (let file = files.pop(); file !== undefined; file = files.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    for (const specifier of staticImports(file, true)) {
      if (specifier.startsWith("node:")) continue;
      if (specifier.startsWith(".")) files.push(resolve(dirname(file), specifier.replace(/\.js$/, ".ts")));
      else packages.add(packageOf(specifier));
    }
  }
  return [...packages].sort();
}

/**
 * The packages that the module graph of the source file `entry` loads on demand. `node-exporters.ts` loads the OTLP
 * exporters of the traces and the logs, and `node-metric-exporters.ts` loads those of the metrics. `node-env.ts` loads
 * the instrumentation of the runtime metrics and the blocks of the event loop of lag. `init.ts` loads the module graph
 * of `page-lag.ts`: the monitors of lag in a page.
 */
function onDemandPackages(entry: string): string[] {
  const files = runtimeFiles(entry);
  const signals: OtlpSignal[] = [];
  if (files.includes("node-exporters.ts")) signals.push("traces", "logs");
  if (files.includes("node-metric-exporters.ts")) signals.push("metrics");
  const instrumentations = files.includes("node-env.ts") ? [RUNTIME_METRICS_PACKAGE, "@mark1russell7/lag"] : [];
  const pageMonitors = files.includes("init.ts") ? runtimePackages("src/page-lag.ts") : [];
  const packages = [...signals.flatMap((signal) => Object.values(OTLP_EXPORTER_PACKAGES[signal])), ...instrumentations, ...pageMonitors];
  return [...new Set(packages)].sort();
}

/** The table of the README between the marks `entry-peers`: the packages that a program installs with each entry. */
function readmeTable(): Map<string, string[]> {
  return new Map([...readmeCells()].map(([entry, cell]) => [entry, cell === "none" ? [] : [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1]!)]));
}

/** The text of the second cell of each row of the table of the README, by entry. */
function readmeCells(): Map<string, string> {
  const readme = readFileSync(resolve(root, "README.md"), "utf8").replace(/\r\n/g, "\n");
  const block = /<!-- entry-peers:start -->\n([\s\S]*?)<!-- entry-peers:end -->/.exec(readme)?.[1];
  if (block === undefined) throw new Error("README.md has no table between the marks entry-peers");
  const table = new Map<string, string>();
  for (const line of block.split("\n").slice(2)) {
    const cells = /^\| `([^`]+)` \| (.*) \|$/.exec(line);
    if (cells === null) continue;
    table.set(cells[1]!, cells[2]!);
  }
  return table;
}

describe("the packages of each entry", () => {
  const packageJson = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as {
    exports: Record<string, { import: string }>;
    dependencies: Record<string, string>;
    peerDependencies: Record<string, string>;
    peerDependenciesMeta: Record<string, { optional?: boolean }>;
  };
  const sourceOf = (entry: string): string => packageJson.exports[entry]!.import.replace("./dist/", "src/").replace(/\.js$/, ".ts");

  it("depends only on the API and the plain-text helpers, so a library that imports /context installs no SDK", () => {
    expect(Object.keys(packageJson.dependencies).sort()).toEqual(["@mark1russell7/text", "@opentelemetry/api"]);
  });

  it("makes each other package an optional peer dependency", () => {
    for (const name of Object.keys(packageJson.peerDependencies)) expect(packageJson.peerDependenciesMeta[name]?.optional, name).toBe(true);
  });

  it("lists in the README, for each entry, the packages that its imports need beyond the dependencies", () => {
    const table = readmeTable();
    const dependencies = new Set(Object.keys(packageJson.dependencies));
    expect([...table.keys()]).toEqual(Object.keys(packageJson.exports).filter((entry) => entry !== "./package.json"));
    for (const entry of table.keys()) {
      const needed = new Set([...allPackages(sourceOf(entry)), ...onDemandPackages(sourceOf(entry))]);
      expect(table.get(entry), entry).toEqual([...needed].filter((name) => !dependencies.has(name)).sort());
    }
  });

  it("marks in the README each package that an entry loads only on demand", () => {
    for (const [entry, cell] of readmeCells()) {
      const loaded = new Set(allPackages(sourceOf(entry)));
      const marked = [...cell.matchAll(/`([^`]+)` \(on demand\)/g)].map((match) => match[1]!);
      expect(marked, entry).toEqual(onDemandPackages(sourceOf(entry)).filter((name) => !loaded.has(name)));
    }
  });

  it("has each package of the table as a peer dependency, and no other peer", () => {
    const peers = new Set([...readmeTable().values()].flat());
    expect(Object.keys(packageJson.peerDependencies).sort()).toEqual([...peers].sort());
  });
});
