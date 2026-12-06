// The gates of the router stub (scripts/shims/router-compat). Each gate reads its input as a stream of chunks.
import { createReadStream } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { escapeRegExp } from "@mark1russell7/text";

/** The name of the package that the stub replaces. */
export const COMPAT = "react-router-dom-v5-compat";

/** This function gives the lines of a stream of chunks. A line can go across chunks. */
export async function* linesOf(chunks: AsyncIterable<string | Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let carry = "";
  for await (const chunk of chunks) {
    carry += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    const parts = carry.split("\n");
    carry = parts.pop() ?? "";
    yield* parts;
  }
  carry += decoder.decode();
  if (carry !== "") yield carry;
}

/** This function gives the regular expression of a module specifier in quotes. */
const quoted = (module: string): string => `['"]${escapeRegExp(module)}['"]`;

/**
 * This function gives the names that a file takes from a module. These are the names of `import { ... } from` and
 * of `export { ... } from`. Each property of a namespace or of a `require` of the module is also a name. A default
 * import gives the name `default`.
 */
export async function importedNames(chunks: AsyncIterable<string | Uint8Array>, module: string): Promise<Set<string>> {
  const from = quoted(module);
  const named = new RegExp(`(?:import|export)\\s*(?:type\\s*)?\\{([^}]*)\\}\\s*from\\s*${from}`, "g");
  const withDefault = new RegExp(`import\\s+([\\w$]+)\\s*(?:,\\s*\\{([^}]*)\\})?\\s*from\\s*${from}`, "g");
  const namespace = new RegExp(`import\\s*\\*\\s*as\\s+([\\w$]+)\\s*from\\s*${from}`, "g");
  const required = new RegExp(`([\\w$]+)\\s*=\\s*require\\(\\s*${from}\\s*\\)`, "g");
  const direct = new RegExp(`require\\(\\s*${from}\\s*\\)\\.([\\w$]+)`, "g");
  const names = new Set<string>();
  const objects = new Set<string>();
  const add = (list: string | undefined): void => {
    for (const part of (list ?? "").split(",")) {
      const name = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]?.trim();
      if (name) names.add(name);
    }
  };
  // A statement that starts on a line and ends on a later line waits in `open`.
  let open = "";
  for await (const line of linesOf(chunks)) {
    const text = open === "" ? line : `${open}\n${line}`;
    open = "";
    if (/(?:import|export)\s*(?:type\s*)?\{[^}]*$/.test(text) && !text.includes(module)) {
      open = text;
      continue;
    }
    for (const m of text.matchAll(named)) add(m[1]);
    for (const m of text.matchAll(withDefault)) {
      names.add("default");
      add(m[2]);
    }
    for (const m of text.matchAll(namespace)) objects.add(m[1] as string);
    for (const m of text.matchAll(required)) objects.add(m[1] as string);
    for (const m of text.matchAll(direct)) names.add(m[1] as string);
    for (const object of objects) {
      const use = new RegExp(`(?<![\\w$.])${escapeRegExp(object)}\\.([\\w$]+)`, "g");
      for (const m of text.matchAll(use)) names.add(m[1] as string);
    }
  }
  return names;
}

/** The files that can import a module: JavaScript and TypeScript sources and declarations. */
const CODE = /\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/;

/** This function gives each code file of a package folder, with no folder `node_modules`. */
async function* codeFiles(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* codeFiles(path);
    else if (entry.isFile() && CODE.test(entry.name)) yield path;
  }
}

/**
 * This function gives the folder of each package of the store of pnpm that depends on a package. In the store, the
 * folder `node_modules` of an entry has the package of the entry as a folder. Each dependency of it is a link there.
 */
export async function dependentsOf(store: string, dependency: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(store, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "node_modules") continue;
    const modules = join(store, entry.name, "node_modules");
    const link = await lstat(join(modules, dependency)).catch(() => null);
    if (link === null) continue;
    for (const top of await readdir(modules, { withFileTypes: true })) {
      const path = join(modules, top.name);
      if (top.name.startsWith("@") && top.isDirectory()) {
        for (const scoped of await readdir(path, { withFileTypes: true })) if (scoped.isDirectory()) found.push(join(path, scoped.name));
      } else if (top.isDirectory() && top.name !== dependency) found.push(path);
    }
  }
  return found;
}

/** The names that a package folder takes from a module, each with the first file that takes it. */
export async function packageImports(dir: string, module: string): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for await (const file of codeFiles(dir)) {
    for (const name of await importedNames(createReadStream(file), module)) if (!names.has(name)) names.set(name, file);
  }
  return names;
}

/**
 * This function gives each version of a package in the section `packages:` of a pnpm lockfile. A key there is
 * `name@version:`, or `'@scope/name@version':` in quotes.
 */
export async function lockedVersions(chunks: AsyncIterable<string | Uint8Array>, name: string): Promise<Set<string>> {
  const key = new RegExp(`^ {2}'?${escapeRegExp(name)}@(\\d+\\.\\d+\\.\\d+[^(':]*)`);
  const versions = new Set<string>();
  let section = "";
  for await (const line of linesOf(chunks)) {
    if (/^\S/.test(line)) section = line;
    const m = section.startsWith("packages:") ? key.exec(line) : null;
    if (m) versions.add(m[1] as string);
  }
  return versions;
}

/** The packages of the advisory GHSA-x8j4-g9rr-8j87: react-router 6 and its core. */
const VULNERABLE = /(?:^|[\s'"/])(?:react-router@6\.|@remix-run\/router@)/;

/** This function gives the lines of a lockfile that name react-router 6 or @remix-run/router. */
export async function vulnerableLines(chunks: AsyncIterable<string | Uint8Array>): Promise<string[]> {
  const lines: string[] = [];
  for await (const line of linesOf(chunks)) if (VULNERABLE.test(line)) lines.push(line.trim());
  return lines;
}
