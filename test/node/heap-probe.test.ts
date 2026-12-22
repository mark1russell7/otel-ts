import { describe, expect, it } from "vitest";
import { heapRows, PROBE_ARMS, type HeapChild } from "../../bench/heap-probe-read.ts";

const KIB = 1024;

/**
 * Made-up children of one harness. Each `context` arm adds `added` bytes over the `api` arm. `extra` gives the bytes
 * that one arm adds to one read, so a fixture can put noise or a second mode in one read only.
 */
function children(harness: string, added: number, extra: (arm: string, read: number, job: number) => number = () => 0, jobs = 5): HeapChild[] {
  const out: HeapChild[] = [];
  for (let job = 1; job <= jobs; job++) {
    for (let round = 0; round < 4; round++) {
      for (const arm of PROBE_ARMS) {
        const base = 4000 * KIB + (arm.startsWith("context") ? added : 0);
        out.push({ job: String(job), round, harness, arm, heaps: [0, 1, 2].map((read) => base + extra(arm, read, job)) });
      }
    }
  }
  return out;
}

describe("the read of the heap probe", () => {
  it("shows the A/A difference of one GC that a second GC removes", () => {
    // The second A/A arm keeps 480 bytes more until the second GC.
    const rows = heapRows(children("now", 1900 * KIB, (arm, read) => (arm === "context-b" && read === 0 ? 480 : 0)));
    // runLimit() rounds a limit of 0 to -0, so the + 0 gives 0.
    expect(rows.map((row) => [row.gcs, row.difference, (row.maxDifference ?? Number.NaN) + 0, row.moved])).toEqual([
      [1, 480, 480, 0],
      [2, 0, 0, 480],
      [3, 0, 0, 0],
    ]);
    expect(rows.map((row) => row.limit)).toEqual([1900 * KIB, 1900 * KIB, 1900 * KIB]);
  });

  it("keeps the rows of two harnesses apart, with the bytes of each one", () => {
    const rows = heapRows([...children("old", 1904 * KIB), ...children("new", 1900 * KIB)]);
    expect(rows.filter((row) => row.gcs === 1).map((row) => [row.harness, row.low, row.high])).toEqual([
      ["old", 1904 * KIB, 1904 * KIB],
      ["new", 1900 * KIB, 1900 * KIB],
    ]);
  });

  it("gives the range of the jobs, and no limit from fewer than 5 jobs", () => {
    const [row] = heapRows(children("now", 1000, (arm, _read, job) => (arm.startsWith("context") ? job * 10 : 0), 4));
    expect(row).toEqual({ harness: "now", gcs: 1, jobs: 4, low: 1010, high: 1040, difference: 0, moved: 0 });
  });

  it("refuses a round with no child of an arm, a child that comes twice, and a child with two reads", () => {
    const some = children("now", 1000, () => 0, 1);
    expect(() => heapRows(some.filter((child) => !(child.arm === "context-b" && child.round === 1)))).toThrow(/round 1 of the harness "now" has no child of the arm "context-b"/);
    expect(() => heapRows([...some, some[0]!])).toThrow(/comes twice in round 0/);
    expect(() => heapRows([{ ...some[0]!, heaps: [1, 2] }])).toThrow(/needs 3 finite reads/);
  });
});
