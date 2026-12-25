/**
 * The parts of a flip test of a measure gate. A gate that has not gone red on a known fault is not known to work.
 * The clean copy must give the exit code 0. Each fault must give the exit code 1 with the line of its own reason, so a
 * crash does not pass as a red gate.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";

/** One line of a file `records.jsonl` */
export type Line = Readonly<Record<string, unknown>>;

/** The parts of a gate record that a flip test reads */
export interface KeptRecord {
  readonly schema: string;
  readonly gate: string;
  readonly outcome: string;
}

/** The end of a command: its exit code, its text and the gate records that it wrote */
export interface Started {
  readonly code: number | null;
  readonly text: string;
  readonly records: readonly KeptRecord[];
}

/** The names of the jobs of a run */
export const JOBS: readonly string[] = ["1", "2", "3", "4", "5"];

/** This function gives a small factor for a round, so that no two times are the same. */
export const noiseOf = (round: number, shift: number): number => 1 + (((round * 7 + shift) % 5) - 2) * 0.002;

/** This function starts the command `verdict` of a gate on a folder with one file `records.jsonl`. */
export function verdict(script: URL, lines: readonly Line[], env: Readonly<Record<string, string>> = {}): Started {
  const folder = mkdtempSync(join(tmpdir(), "gate-flip-"));
  // The folder that the action gate-record gives to the step of the workflow
  const kept = join(folder, "gates");
  try {
    mkdirSync(kept);
    writeFileSync(join(folder, "records.jsonl"), lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
    // The gate must not write into the files of the CI step that runs the test.
    const { GITHUB_OUTPUT: _output, GITHUB_STEP_SUMMARY: _summary, GITHUB_ENV: _env, ...own } = process.env;
    const run = spawnSync(process.execPath, [fileURLToPath(script), "verdict", folder], { encoding: "utf8", env: { ...own, ...env, GATE_RECORD_DIR: kept } });
    const records = readdirSync(kept).map((name) => JSON.parse(readFileSync(join(kept, name), "utf8")) as KeptRecord);
    return { code: run.status, text: `${run.stdout}${run.stderr}`, records };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * This function checks a flip: the clean copy is green, and each fault is red with its own reason. `passes` has the line of
 * each gate that the clean copy must pass. Each read, also a red one, leaves one gate record for
 * each id of `gates`, and the records of a red read do not all say pass. With no record, a gate has no history.
 */
export function expectFlip(gates: readonly string[], clean: Started, faults: Readonly<Record<string, readonly [Started, RegExp]>>, passes: readonly RegExp[] = [/^gate: pass\./m]): void {
  for (const pass of passes) expect(clean.text).toMatch(pass);
  expect(clean.code).toBe(0);
  const ids = (read: Started): string[] => read.records.map((record) => record.gate).sort();
  expect(ids(clean)).toEqual([...gates].sort());
  for (const record of clean.records) expect(record).toMatchObject({ schema: "gate-run/1", outcome: "pass" });
  for (const [name, [read, reason]] of Object.entries(faults)) {
    expect(read.text, name).toMatch(reason);
    expect(read.code, name).toBe(1);
    expect(ids(read), name).toEqual([...gates].sort());
    expect(read.records.some((record) => record.outcome !== "pass"), name).toBe(true);
  }
}
