/** The tests of the id of a log record: a stable text that a link holds, equal for the same content. */
import { describe, expect, it } from "vitest";
import { findLogRecord, logIdTime, logRecordId } from "./log-id.ts";

const RECORD = { timeMs: 1_700_000_000_123, service: "checkout", severity: 17, body: "payment refused", traceId: "0af7651916cd43dd8448eb211c80319c", spanId: "b7ad6b7169203331", attributes: { "order.id": 7, a: "x" } };

describe("the id of a log record", () => {
  it("is the time and the start of a hash, and stays the same in each release", () => {
    // Saved links hold these ids. A change of this text breaks them.
    expect(logRecordId(RECORD)).toBe("1700000000123-ad16ffe3327454e7");
  });

  it("does not read the order of the attributes, and not the fields that a sink can leave out", () => {
    expect(logRecordId({ ...RECORD, attributes: { a: "x", "order.id": 7 }, resource: { "host.name": "h" }, scope: "s" })).toBe(logRecordId(RECORD));
    expect(logRecordId({ timeMs: 1, service: "a" })).toBe(logRecordId({ timeMs: 1, service: "a", body: null, traceId: undefined, spanId: null }));
  });

  it("changes with each field of the content", () => {
    const changes = [{ timeMs: 1 }, { service: "cart" }, { severity: 9 }, { body: "ok" }, { traceId: null }, { spanId: null }, { attributes: {} }];
    const ids = changes.map((change) => logRecordId({ ...RECORD, ...change }));
    expect(new Set([logRecordId(RECORD), ...ids]).size).toBe(changes.length + 1);
  });

  it("gives no id to a value that is not a log record", () => {
    for (const value of [null, "x", [], {}, { timeMs: 1 }, { service: "a" }, { timeMs: -1, service: "a" }, { timeMs: Number.NaN, service: "a" }, { timeMs: "1", service: "a" }]) expect(logRecordId(value)).toBeUndefined();
  });

  it("gives its time and its record back", () => {
    const other = { ...RECORD, body: "ok" };
    const id = logRecordId(other) ?? "";
    expect(logIdTime(id)).toBe(RECORD.timeMs);
    expect(findLogRecord([RECORD, other], id)).toBe(other);
    expect(findLogRecord([RECORD], id)).toBeUndefined();
    for (const text of ["", "x", "12", "12-xyz", "-1-0123456789abcdef", "12-0123456789abcdef0"]) expect(logIdTime(text), text).toBeUndefined();
  });
});
