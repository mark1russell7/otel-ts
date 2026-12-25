/**
 * The flip tests of the CPU gate and the memory gate. The tests of `cpuRead()` and `memoryRead()` do not start the command, so
 * they do not show its exit code. Each test here starts the command `verdict` that the workflow starts, on records that
 * the test makes (`packages/otel-sink/bench/gate-flip.ts`). The limits are the limits of the test, not of the workflows.
 * So a new limit in a workflow does not change these tests.
 */
import { firstArm } from "@mark1russell7/rigor-bench";
import { describe, it } from "vitest";
import { CPU_ARMS } from "../../bench/cpu-gate.ts";
import { expectFlip, JOBS, noiseOf, verdict, type Line, type Started } from "../../packages/otel-sink/bench/gate-flip.ts";

const MIB = 1024 * 1024;
const CPU = new URL("../../bench/cpu.ts", import.meta.url);
const MEMORY = new URL("../../bench/memory.ts", import.meta.url);

describe("the flip tests of the measure gates", { timeout: 120_000 }, () => {
  it("the CPU gate: a capture of each arm that is 1.2 times slower, a run with no heap arm, and a run with no job", () => {
    const records = (factors: Readonly<Record<string, number>>): Line[] =>
      CPU_ARMS.flatMap((arm) => {
        const factor = factors[arm.id];
        if (factor === undefined) return [];
        return JOBS.flatMap((job, jobIndex) =>
          arm.cases.flatMap((name, caseIndex) =>
            Array.from({ length: 48 }, (_, round) => {
              const a = 1000 * noiseOf(round, jobIndex * 3 + caseIndex);
              const line = { record: "pair", job, arm: arm.id, case: name, round, first: firstArm(round, caseIndex), a };
              return [
                { ...line, pair: arm.id, b: a * factor * noiseOf(round, 1) },
                { ...line, pair: "plain~aa", b: a * noiseOf(round, 2) },
              ];
            }).flat(),
          ),
        );
      });
    const gate = (lines: readonly Line[]): Started => verdict(CPU, lines, { CPU_MARGIN: "1.05", SPANS_MARGIN: "1.18", CPU_ENGINES_STAMP: "a test" });
    expectFlip(
      ["node-profile-cpu", "node-profile-cpu-heap", "node-profile-cpu-spans"],
      gate(records({ profile: 1.02, heap: 1.02, spans: 1.14 })),
      {
        profile: [gate(records({ profile: 1.2, heap: 1.02, spans: 1.14 })), /^gate profile: block\./m],
        heap: [gate(records({ profile: 1.02, heap: 1.2, spans: 1.14 })), /^gate heap: block\./m],
        spans: [gate(records({ profile: 1.02, heap: 1.02, spans: 1.3 })), /^gate spans: block\./m],
        noHeap: [gate(records({ profile: 1.02, spans: 1.14 })), /^gate heap: no read\./m],
        lost: [gate([]), /^gate profile: no read\./m],
      },
      [/^gate profile: pass\./m, /^gate heap: pass\./m, /^gate spans: pass\./m],
    );
  });

  it("the memory gate: 4 MiB more resident memory, 1 MiB more heap, and two versions of Node.js", () => {
    const records = (rss: number, heap: number, node = "26.13.1"): Line[] =>
      JOBS.flatMap((job, jobIndex) => [
        { record: "env", job, env: { node: job === "1" ? node : "26.13.1" } },
        ...Array.from({ length: 10 }, (_, round) => {
          const noise = ((round * 7 + jobIndex) % 5) * 20_000;
          const base = { rss: 60 * MIB + noise, heap: 4 * MIB + noise / 10 };
          const arms: Readonly<Record<string, typeof base>> = {
            "api-a": base,
            "api-b": { rss: base.rss + 10_000, heap: base.heap + 1_000 },
            "context-a": { rss: base.rss + rss, heap: base.heap + heap },
            "context-b": { rss: base.rss + rss, heap: base.heap + heap },
            node: { rss: base.rss + 32 * MIB, heap: base.heap + 8 * MIB },
          };
          return Object.entries(arms).map(([arm, bytes]) => ({ record: "child", job, arm, round, ...bytes }));
        }).flat(),
      ]);
    const env = { MEMORY_RSS_LIMIT: String(8 * MIB), MEMORY_RSS_AA: String(MIB), MEMORY_HEAP_LIMIT: String(2 * MIB), MEMORY_HEAP_AA: String(MIB), MEMORY_ENGINES: "a test" };
    const gate = (lines: readonly Line[]): Started => verdict(MEMORY, lines, env);
    expectFlip(["node-context-memory"], gate(records(6 * MIB, 1.5 * MIB)), {
      rss: [gate(records(10 * MIB, 1.5 * MIB)), /^gate: block\. .*context rss/m],
      heap: [gate(records(6 * MIB, 2.5 * MIB)), /^gate: block\. .*context heap/m],
      node: [gate(records(6 * MIB, 1.5 * MIB, "26.15.0")), /^gate: no read\. .*more than one version of Node\.js/m],
      lost: [gate([]), /^gate: no read\./m],
    });
  });
});
