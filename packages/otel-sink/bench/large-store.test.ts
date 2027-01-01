import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HARD_LIMIT_BYTES } from "../src/retention.ts";

interface Query {
  readonly query: string;
  readonly window: string;
  readonly firstMs: number;
  readonly medianMs: number;
}
interface LargeStoreRecord {
  readonly bytes: number;
  readonly fileBytes: number;
  readonly startRssBytes: number;
  readonly peakRssBytes: number;
  readonly slowest: Query;
  readonly queries: readonly Query[];
}

/** This function checks the shape of a record: the bytes of its store, the memory, and the slowest query of its queries. */
const expectRecord = (record: LargeStoreRecord, bytes: number): void => {
  expect(record.bytes).toBeGreaterThanOrEqual(bytes);
  expect(record.fileBytes).toBeGreaterThan(record.bytes);
  expect(record.peakRssBytes).toBeGreaterThanOrEqual(record.startRssBytes);
  expect(record.startRssBytes).toBeGreaterThan(0);
  expect(record.queries.length).toBeGreaterThan(40);
  expect(record.slowest.medianMs).toBe(Math.max(...record.queries.map(({ medianMs }) => medianMs)));
};

describe("the measure of a large store", () => {
  it("has a record of a store of 4 GiB, which is above the default limit", () => {
    const record = JSON.parse(readFileSync(new URL("./large-store-run.json", import.meta.url), "utf8")) as LargeStoreRecord;
    expect(4 * 2 ** 30).toBeGreaterThan(HARD_LIMIT_BYTES);
    expectRecord(record, 4 * 2 ** 30);
  });

  it.skipIf(process.platform !== "linux")("gives the memory of the sink and the slowest query for a small store (the memory comes from /proc of Linux)", () => {
    const bytes = 2_000_000;
    const output = execFileSync(process.execPath, [fileURLToPath(new URL("./large-store.ts", import.meta.url)), String(bytes)], { encoding: "utf8" });
    const record = JSON.parse(output.trimEnd().split("\n").at(-1)!) as LargeStoreRecord;
    expectRecord(record, bytes);
    // Ten inserts or fewer stay above the target
    expect(record.bytes).toBeLessThan(bytes * 2);
  }, 60_000);
});
