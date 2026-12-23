/**
 * The parts of a flip test of a measure gate. A gate that has not gone red on a known fault is not known to work.
 * The clean copy must give the exit code 0. Each fault must give the exit code 1 with the line of its own reason, so a
 * crash does not pass as a red gate.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";

/** One line of a file `records.jsonl` */
export type Line = Readonly<Record<string, unknown>>;

/** The end of a command: its exit code and its text */
export interface Started {
  readonly code: number | null;
  readonly text: string;
}

/** The names of the jobs of a run */
export const JOBS: readonly string[] = ["1", "2", "3", "4", "5"];

/** This function gives a small factor for a round, so that no two times are the same. */
export const noiseOf = (round: number, shift: number): number => 1 + (((round * 7 + shift) % 5) - 2) * 0.002;

/** This function starts the command `verdict` of a gate on a folder with one file `records.jsonl`. */
export function verdict(script: URL, lines: readonly Line[], env: Readonly<Record<string, string>> = {}): Started {
  const folder = mkdtempSync(join(tmpdir(), "gate-flip-"));
  try {
    writeFileSync(join(folder, "records.jsonl"), lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
    // The gate must not write into the files of the CI step that runs the test.
    const { GITHUB_OUTPUT: _output, GITHUB_STEP_SUMMARY: _summary, GITHUB_ENV: _env, ...own } = process.env;
    const run = spawnSync(process.execPath, [fileURLToPath(script), "verdict", folder], { encoding: "utf8", env: { ...own, ...env } });
    return { code: run.status, text: `${run.stdout}${run.stderr}` };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * This function checks a flip: the clean copy is green, and each fault is red with its own reason. `passes` has the line of
 * each gate that the clean copy must pass.
 */
export function expectFlip(clean: Started, faults: Readonly<Record<string, readonly [Started, RegExp]>>, passes: readonly RegExp[] = [/^gate: pass\./m]): void {
  for (const pass of passes) expect(clean.text).toMatch(pass);
  expect(clean.code).toBe(0);
  for (const [name, [read, reason]] of Object.entries(faults)) {
    expect(read.text, name).toMatch(reason);
    expect(read.code, name).toBe(1);
  }
}
