import { describe, expect, it } from "vitest";
import { MAX_READS, settledHeap } from "../../bench/settled-heap.ts";

/** A made-up heap: each read collects one time, and gives the next value of the list. The last value repeats. */
function heapOf(values: readonly number[]): { read: () => number; count: () => number } {
  let reads = 0;
  return { read: () => values[Math.min(reads++, values.length - 1)]!, count: () => reads };
}

describe("the settled heap of a child of the memory gate", () => {
  it("gives two equal children one value, also when one collection leaves garbage in one of them", () => {
    // The two modes of the baseline in CI: 11541088 bytes, and 1320 bytes more.
    const low = heapOf([11_541_088, 11_534_000]);
    const high = heapOf([11_542_408, 11_534_000]);
    expect(settledHeap(low.read)).toBe(settledHeap(high.read));
  });

  it("reads until a collection frees nothing, and gives the smallest value", () => {
    const heap = heapOf([900, 700, 650, 650]);
    expect(settledHeap(heap.read)).toBe(650);
    expect(heap.count()).toBe(4);
  });

  it("does not take a value that rises after a collection", () => {
    expect(settledHeap(heapOf([700, 710]).read)).toBe(700);
  });

  it("stops at the largest number of reads when the heap falls each time", () => {
    let value = 1_000;
    let reads = 0;
    const heap = settledHeap(() => {
      reads++;
      return value--;
    });
    expect(reads).toBe(MAX_READS);
    expect(heap).toBe(1_000 - MAX_READS + 1);
  });
});
