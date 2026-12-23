/**
 * The gate on the ports of the tests. A test that takes a free port, closes it and gives it to a server has a race:
 * another process can take the port before the server listens. The server then does not start, and the test fails with
 * ECONNREFUSED. A server of a test listens on the port 0, and the test reads the port that the server got:
 *
 * - A sink in the process of the test: `startSink` of `packages/otel-sink/test/sink.test-util.ts`.
 * - A server in a child process: `startChildServer` of `@mark1russell7/rigor-testkit/child`.
 * - Another server: `server.listen(0)`, then `server.address()` while the server listens.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The forms of a pick of a port that nothing holds */
const PICKS: Readonly<Record<string, RegExp>> = {
  "the callback of a close gives a port": /\.close\(\s*(?:async\s*)?\([^)]*\)\s*=>[^;]*?\b\w*port\b/gi,
  "a port goes out after the close of its server": /\.address\(\)(?:(?!\.listen\()[^]){0,300}?\.close\((?:(?!\.listen\()[^]){0,120}?(?:\breturn\s+|\bresolve\(\s*)\w*port\b/gi,
  "a function of a free port": /\b\w*(?:free|unused|available)_?Ports?\b/gi,
  "a package that picks a free port": /["'](?:get-port|portfinder|detect-port|find-free-port)["'/]/g,
};

/** This function gives each pick of a free port in a text, as `<line>: <form>`. */
const picksOf = (text: string): string[] =>
  Object.entries(PICKS).flatMap(([form, pattern]) => [...text.matchAll(pattern)].map((match) => `${String(text.slice(0, match.index).split("\n").length)}: ${form}`));

/** The code files of the repository, without this file: it has samples of each form */
const codeFiles = (): string[] =>
  execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "--", "*.ts", "*.tsx", "*.mts", "*.js", "*.mjs", "*.cjs"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter((path) => path !== "" && basename(path) !== basename(fileURLToPath(import.meta.url)));

describe("the ports of the tests", () => {
  it.each([
    ["a close that resolves the port", "probe.listen(0, () => {\n  const { port } = probe.address();\n  probe.close(() => resolve(port));\n});", "3: the callback of a close gives a port"],
    ["a close with a block", "server.close((error) => {\n  resolve(apiPort);\n});", "1: the callback of a close gives a port"],
    ["a close that the function awaits", "const { port } = probe.address();\nawait new Promise((done) => probe.close(done));\nreturn port;", "1: a port goes out after the close of its server"],
    ["a helper", "const port = await getFreePort();", "1: a function of a free port"],
    ["a package", 'import getPort from "get-port";', "1: a package that picks a free port"],
  ])("finds %s", (_, text, pick) => {
    expect(picksOf(text)).toContain(pick);
  });

  it.each([
    ["a server that listens on the port 0", "await new Promise((done) => server.listen(0, done));\nconst { port } = server.address();\nconst url = `http://127.0.0.1:${port}`;\nserver.close();"],
    ["a port that its holder keeps", "undo.push(() => new Promise((done) => holder.close(done)));\nreturn holder.address().port;"],
  ])("takes %s", (_, text) => {
    expect(picksOf(text)).toEqual([]);
  });

  it("come from the server that listens: no file picks a free port and closes it", () => {
    const files = codeFiles();
    expect(files).toContain("packages/otel-sink/test/sink.test-util.ts");
    const found = files.flatMap((path) => picksOf(readFileSync(join(ROOT, path), "utf8")).map((pick) => `${path}:${pick}`));
    expect(found, "listen on the port 0 and read the port of the server: see the start of this file").toEqual([]);
  });
});
