/**
 * The model test of the order and the dedup of the logs view: random records against a simple model of each option.
 */
import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DEFAULT_LOG_OPTIONS, logEntries, type LogOrder } from "./log-options.ts";
import type { LogRow } from "./model.ts";

const row = (timeMs: number, body: string, service = "api"): LogRow => ({
  timeMs,
  service,
  severity: 9,
  body,
  traceId: null,
  spanId: null,
  attributes: {},
  resource: null,
  scope: null,
});

/** Records with few times and few bodies, so equal times and equal bodies are frequent */
const anyRows: fc.Arbitrary<LogRow[]> = fc.array(
  fc.tuple(fc.integer({ min: 0, max: 8 }), fc.constantFrom("", "a", "A", "a ", "b", "__proto__"), fc.constantFrom("api", "web")).map(([timeMs, body, service]) => row(timeMs, body, service)),
  { maxLength: 30 },
);

const anyOrder: fc.Arbitrary<LogOrder> = fc.constantFrom("newest", "oldest");

/** The model of the order: sorted by time, and records of one time keep the order of the sink (reversed for oldest first) */
const ordered = (rows: readonly LogRow[], order: LogOrder): LogRow[] => {
  const newest = rows.map((r, i) => [r, i] as const).sort(([a, i], [b, j]) => b.timeMs - a.timeMs || i - j);
  return (order === "newest" ? newest : newest.reverse()).map(([r]) => r);
};

const seed = (name: string): { readonly seed: number; readonly numRuns: number } => ({ seed: seedOf(`otel-sink-ui: ${name}`), numRuns: 500 });

describe("the order and the dedup of the log records", () => {
  it("shows each record one time in the order of the option, with no dedup", () => {
    fc.assert(
      fc.property(anyRows, anyOrder, (rows, order) => {
        const before = [...rows];
        const entries = logEntries(rows, { order, dedup: false });
        expect(entries.map((e) => e.row)).toEqual(ordered(rows, order));
        expect(entries.every((e) => e.count === 1)).toBe(true);
        expect(rows).toEqual(before);
      }),
      seed("the order of the log records"),
    );
  });

  it("shows one line for each body: the first record of the body in the order, with the count of its records", () => {
    fc.assert(
      fc.property(anyRows, anyOrder, (rows, order) => {
        const all = ordered(rows, order);
        const model = all
          .filter((r, i) => all.findIndex((other) => other.body === r.body) === i)
          .map((r) => ({ row: r, count: all.filter((other) => other.body === r.body).length }));
        const entries = logEntries(rows, { order, dedup: true });
        expect(entries).toEqual(model);
        entries.forEach((e, i) => expect(e.row).toBe(model[i]?.row));
      }),
      seed("the dedup of the log records"),
    );
  });

  it("starts with the view as before: wrapped lines, the time, the newest first and no dedup", () => {
    expect(DEFAULT_LOG_OPTIONS).toEqual({ wrap: true, time: true, order: "newest", dedup: false });
    expect(logEntries([row(1, "x"), row(3, "x"), row(2, "y")], DEFAULT_LOG_OPTIONS).map((e) => [e.row.timeMs, e.count])).toEqual([
      [3, 1],
      [2, 1],
      [1, 1],
    ]);
  });
});
