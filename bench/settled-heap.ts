/**
 * The settled heap of a child of the memory gate: the value after a garbage collection that frees nothing.
 *
 * One collection is not sufficient. With rigor-bench 0.3.38, it leaves approximately 1.3 KB of garbage in some of the
 * children that load only `@opentelemetry/api`. Then two equal arms differ by more than the A/A limit.
 */

/** The largest number of reads of one value. A heap that does not settle gives its last read. */
export const MAX_READS = 10;

/**
 * This function calls `read` until a call gives no smaller value, and it gives the smallest value. Each call of `read`
 * starts one full garbage collection and gives the used heap after it, in bytes.
 *
 * `heapAfterGc()` of rigor-bench is such a call. From version 0.4.1, `heapAfterGc()` does this loop itself. Then the
 * child does not need this function.
 */
export function settledHeap(read: () => number): number {
  let heap = read();
  for (let reads = 1; reads < MAX_READS; reads++) {
    const next = read();
    if (next >= heap) break;
    heap = next;
  }
  return heap;
}
