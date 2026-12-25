/**
 * The heap read of a child of the memory gate. The harness collects until a collection frees nothing. An older harness
 * collected one time, and it left garbage in some of the children. Then two equal arms had different heaps.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { heapAfterGc } from "@mark1russell7/rigor-bench/fresh";
import { describe, expect, it } from "vitest";

/** This function reads a made-up heap: each collection gives the next value of the list. The last value repeats. */
function readOf(values: readonly number[]): { heap: number; gcs: number } {
  let gcs = 0;
  const heap = heapAfterGc({ gc: () => void gcs++, heapUsed: () => values[Math.min(gcs, values.length) - 1]! });
  return { heap, gcs };
}

describe("the heap read of a child of the memory gate", () => {
  it("gives two equal children one value, also when one collection leaves garbage in one of them", () => {
    // The two modes of the baseline in CI: 11541088 bytes, and 1320 bytes more.
    expect(readOf([11_541_088, 11_534_000]).heap).toBe(readOf([11_542_408, 11_534_000]).heap);
  });

  it("collects until a collection frees nothing, and gives the smallest value", () => {
    expect(readOf([900, 700, 650, 650])).toEqual({ heap: 650, gcs: 4 });
  });

  it("is the read of the harness, with no loop of this repository", () => {
    const child = readFileSync(join(import.meta.dirname, "..", "..", "bench", "memory-child.ts"), "utf8");
    expect(child).toContain("const heap = heapAfterGc();");
  });
});
