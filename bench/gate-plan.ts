/**
 * The timed gates that a pull request needs. The job `changes` of `.github/workflows/gates.yml` starts this script on the
 * merge commit. `gate-walk.ts` holds the rules.
 *
 * - `node bench/gate-plan.ts [base] [head]` compares two commits: without them, the merge commit and its first parent. It
 *   writes the output `gates` of the step, and a table with the reason of each gate.
 * - `node bench/gate-plan.ts --list` writes the inputs of each gate.
 *
 * The variable `LOCK_READER` names the file of `@mark1russell7/package-id/lockfile`.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inputsOf, planBetween, planTable, type LockReader, type Table } from "./gate-walk.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** The compiler and its settings. A gate that measures `dist` measures their output. */
const BUILD = { files: ["tsconfig.json"], tools: ["typescript"] } as const;

/** The gates of this repository. */
export const TABLE: Table = {
  gates: [
    { id: "cpu", workflow: ".github/workflows/measure-cpu.yml", ...BUILD },
    { id: "memory", workflow: ".github/workflows/measure-memory.yml", ...BUILD },
    { id: "prune", workflow: ".github/workflows/measure-prune.yml" },
    { id: "queries", workflow: ".github/workflows/measure-queries.yml" },
    // A reading has no limit, thus it starts only for a change of its own program.
    { id: "heap-probe", workflow: ".github/workflows/measure-heap-probe.yml", within: ["bench/heap-probe"], lock: false },
    { id: "profiles", workflow: ".github/workflows/measure-profiles.yml", within: ["bench/profiles-size"], lock: false },
  ],
  plan: [".github/workflows/gates.yml", "bench/gate-plan.ts", "bench/gate-walk.ts"],
  known: [
    // Text, tests, the site, the registry of names and the other workflows. No gate loads them.
    /\.md$/,
    /\.test(?:-util)?\.ts$/,
    /^(?:docs|notes|site|semconv|test|\.changeset|\.github)\//,
    // The code and the data of the packages. The walk and the names in the programs give the gates that read them.
    /^(?:src|bench)\/.*\.ts$/,
    /^packages\/[\w-]+\/(?:src|bench|scripts|test|demo)\//,
    // The settings of the tools. The lock file holds the packages.
    /^(?:packages\/[\w-]+\/)?(?:package\.json|LICENSE|tsconfig[\w.]*\.json|vitest\.config\.ts)$/,
    /^(?:pnpm-lock\.yaml|pnpm-workspace\.yaml|renovate\.json|ste\.config\.json|capacity-app\.json|\.gitignore)$/,
  ],
  // Each of these files loads a file or a package by a constant. The walk reads the strings of the constants.
  // The thread of `log-start.ts` is a text in the file, and it loads only the package of SQLite.
  opaque: {
    "bench/cpu-child.ts": 1,
    "bench/memory-child.ts": 2,
    "bench/heap-probe-child.ts": 3,
    "bench/profiles-size.ts": 2,
    "src/node-peer.ts": 2,
    "packages/otel-sink/src/log-start.ts": 3,
    // The variable `SINK_ALERT_DELIVERY` names the module that this file loads. No gate sets the variable.
    "packages/otel-sink/src/alert-delivery.ts": 1,
  },
};

/** This function starts the script. */
async function main(args: readonly string[], env: Readonly<Record<string, string | undefined>>): Promise<void> {
  if (args.includes("--list")) {
    for (const gate of TABLE.gates) {
      const { files, npm } = inputsOf(ROOT, gate, TABLE);
      const packages = [...npm].map(([folder, names]) => `  packages of ${folder}: ${names.join(" ")}`);
      process.stdout.write(`${[gate.id, ...files.map((file) => `  ${file}`), ...packages].join("\n")}\n`);
    }
    return;
  }
  const { LOCK_READER: file, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary } = env;
  const reader = file !== undefined && existsSync(file) ? ((await import(pathToFileURL(file).href)) as LockReader) : undefined;
  const git = (...call: readonly string[]): string => execFileSync("git", call, { cwd: ROOT, encoding: "utf8", maxBuffer: 2 ** 28, stdio: ["ignore", "pipe", "pipe"] });
  const plan = planBetween(git, ROOT, TABLE, args[0] ?? "HEAD^1", args[1] ?? "HEAD", reader);
  process.stdout.write(`${planTable(plan)}\n`);
  if (summary) appendFileSync(summary, `${planTable(plan)}\n`);
  if (output) appendFileSync(output, `gates=${[...plan].flatMap(([id, reason]) => (reason === undefined ? [] : [id])).join(" ")}\n`);
}

if (import.meta.main) await main(process.argv.slice(2), process.env);
