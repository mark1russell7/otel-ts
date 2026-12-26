import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TABLE } from "../../bench/gate-plan.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const IDS = TABLE.gates.map(({ id }) => id);

const text = (name: string): string => readFileSync(`${ROOT}.github/workflows/${name}.yml`, "utf8").replaceAll("\r\n", "\n");

/** This function gives the text of one job of `gates.yml`. */
function job(id: string): string {
  return new RegExp(`^  ${id}:\\n(?:(?: {3}.*)?\\n)*`, "m").exec(text("gates"))?.[0] ?? "";
}

describe("gates.yml", () => {
  it("calls each gate of the plan, and no other", () => {
    const called = [...text("gates").matchAll(/uses: \.\/(\.github\/workflows\/[\w-]+\.yml)/g)].map((match) => match[1]);
    expect(called.sort()).toEqual(TABLE.gates.map(({ workflow }) => workflow).sort());
    for (const { id, workflow } of TABLE.gates) {
      expect(job(id)).toContain(`    needs: changes\n    if: contains(needs.changes.outputs.gates, '${id}')\n`);
      expect(job(id)).toContain(`uses: ./${workflow}`);
    }
  });

  it("finds an id in the output only for its own gate, because no id is a part of another id", () => {
    for (const id of IDS) expect(IDS.filter((other) => other.includes(id))).toEqual([id]);
  });

  it("starts nothing on a draft, and a draft has no check with the required name", () => {
    expect(text("gates")).toContain("types: [opened, synchronize, reopened, ready_for_review]");
    expect(job("changes")).toContain("if: ${{ !github.event.pull_request.draft }}");
    expect(job("memory-ok")).toContain("if: ${{ !cancelled() && !github.event.pull_request.draft }}");
    expect(job("memory-ok")).toContain("name: ${{ github.event.pull_request.draft && 'The gates wait for ready' || 'Measure memory OK' }}");
  });

  it("holds the required check until each gate ends", () => {
    const needs = /needs: \[(.*)\]/.exec(job("memory-ok"))?.[1]?.split(", ") ?? [];
    expect(needs.map((id) => id.replace(/-ok$/, "")).sort()).toEqual(["changes", ...IDS].sort());
  });

  it("is the only workflow that starts these gates on a pull request, and each gate has its own concurrency group", () => {
    for (const { id } of TABLE.gates) {
      expect(text(`measure-${id}`)).toMatch(/^ {2}workflow_call:/m);
      expect(text(`measure-${id}`)).not.toMatch(/^ {2}pull_request:/m);
      // In a called workflow, github.workflow is the name of the caller, thus two gates with it cancel each other.
      expect(text(`measure-${id}`)).toContain(`\n  group: measure-${id}-\${{ `);
    }
  });

  it("keeps the gate record of each read with a verdict, also of a red read and of main", () => {
    const action = "uses: mark1russell7/template/.github/actions/gate-record@";
    const read = IDS.filter((id) => /^ {2}verdict:/m.test(text(`measure-${id}`)));
    expect(read.sort()).toEqual(["cpu", "memory", "prune", "queries"]);
    const crons = read.map((id) => {
      const [head = "", ...steps] = (/^ {2}verdict:\n(?:(?: {3}.*)?\n)*/m.exec(text(`measure-${id}`))?.[0] ?? "").split(/^ {6}- /m);
      // A measure job that fails gives the record "no read". GitHub skips a job with no condition after such a failure.
      expect(head, id).toMatch(/^ {4}if: \$\{\{ !cancelled\(\) \}\}$/m);
      expect(steps.findIndex((step) => step.startsWith(`run: mkdir -p ${id}\n`)), id).toBeGreaterThanOrEqual(0);
      const start = steps.findIndex((step) => step.startsWith(action) && step.includes("mode: start"));
      const verdict = steps.findIndex((step) => /run: node bench\/[\w-]+\.ts verdict /.test(step));
      const upload = steps.findIndex((step) => step.startsWith(action) && step.includes("mode: upload"));
      expect(start, id).toBeGreaterThanOrEqual(0);
      expect(verdict, id).toBeGreaterThan(start);
      expect(upload, id).toBeGreaterThan(verdict);
      expect(steps[upload], id).toContain("if: always()");
      // The names of two gates in one run of gates.yml must differ, or the later upload replaces the earlier one.
      expect(steps[upload], id).toMatch(new RegExp(`^ {10}name: ${id}$`, "m"));
      return /^ {2}schedule:\n {4}- cron: "(.*)"$/m.exec(text(`measure-${id}`))?.[1];
    });
    // One day has one gate: the last field of a cron is the day of the week.
    const days = crons.map((cron) => /^\d+ \d+ \* \* ([0-6])$/.exec(cron ?? "")?.[1]);
    expect(days).not.toContain(undefined);
    expect(new Set(days).size).toBe(read.length);
  });
});
