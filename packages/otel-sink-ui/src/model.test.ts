import { describe, expect, it } from "vitest";
import { levelOf, logParams, logVolume, problemOf, rangeOf, readLogs, readServices, severityName, SEVERITY_LEVELS } from "./model.ts";
import { sampleLogs, sampleQuery } from "./sample.ts";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);

describe("severity levels", () => {
  it("gives each number from 1 to 24 the level of its group of four", () => {
    for (let n = 1; n <= 24; n += 1) expect(levelOf(n)).toBe(SEVERITY_LEVELS[Math.floor((n - 1) / 4)]);
    expect(severityName(9)).toBe("INFO");
    expect(severityName(16)).toBe("WARN");
    expect(severityName(24)).toBe("FATAL");
  });

  it("gives UNSET for no number and for a number outside 1 to 24", () => {
    for (const n of [null, 0, 25, -3, 2.5]) expect(severityName(n)).toBe("UNSET");
  });
});

describe("query parameters", () => {
  it("gives the window of a preset and leaves out the empty filters", () => {
    const range = rangeOf("15m", NOW);
    expect(range).toEqual({ fromMs: NOW - 900_000, toMs: NOW });
    expect(logParams({ range, service: "" })).toEqual({ since: NOW - 900_000, until: NOW, limit: 500 });
    expect(logParams({ range, service: "gateway", severity: 13, limit: 20 })).toEqual({ since: NOW - 900_000, until: NOW, limit: 20, service: "gateway", severity: 13 });
  });

  it("gives the last hour for an unknown preset", () => {
    expect(rangeOf("nope", NOW)).toEqual({ fromMs: NOW - 3_600_000, toMs: NOW });
  });
});

describe("decoders", () => {
  it("reads the rows of the logs route of the sink, and skips a row that is not a log record", () => {
    // A row as the logs route of the sink answers it (LogView of @mark1russell7/otel-sink)
    const view = { timeMs: NOW, service: "api", severity: 17, body: "boom", traceId: "a".repeat(32), spanId: "b".repeat(16), attributes: { k: 1 }, eventName: null };
    const rows = readLogs([view, { body: "no time" }, 7, { timeMs: NOW, service: "api", severity: null, body: { code: 3 }, traceId: null, spanId: null, attributes: {} }]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ severity: 17, body: "boom", traceId: "a".repeat(32) });
    expect(rows[1]).toMatchObject({ severity: null, body: '{"code":3}', traceId: null });
  });

  it("reads rows from a field rows, and gives no rows for an answer of another shape", () => {
    // A row as the services route of the sink answers it (ServiceView of @mark1russell7/otel-sink)
    const view = { service: "api", spans: 4, failed: 1, errorRate: 0.25, slowestMs: 9 };
    expect(readServices({ rows: [view] })).toEqual([{ service: "api", spans: 4, failed: 1 }]);
    expect(readServices("nope")).toEqual([]);
    expect(readLogs({ problems: ["bad"] })).toEqual([]);
  });

  it("gives the problems of a 400 answer as the problem text", () => {
    expect(problemOf({ problems: ["since must be a number", "limit too big"] })).toBe("since must be a number; limit too big");
    expect(problemOf(new Error("offline"))).toBe("offline");
  });
});

describe("log volume", () => {
  it("counts each record of the range once, in its bucket and level", () => {
    const range = rangeOf("1h", NOW);
    const rows = sampleLogs(NOW);
    const volume = logVolume(rows, range, 12);
    expect(volume).toHaveLength(12);
    const total = volume.reduce((sum, b) => sum + Object.values(b.counts).reduce((a, c) => a + c, 0), 0);
    expect(total).toBe(rows.filter((r) => r.timeMs >= range.fromMs && r.timeMs <= range.toMs).length);
    expect(volume.at(-1)?.counts.INFO).toBeGreaterThan(0);
  });
});

describe("sample query", () => {
  it("filters as the sink does: service, least severity, newest first and the limit", async () => {
    const query = sampleQuery(NOW);
    const rows = readLogs(await query("logs", logParams({ range: rangeOf("1h", NOW), service: "gateway", severity: 13, limit: 10 })));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThanOrEqual(10);
    expect(rows.every((r) => r.service === "gateway" && (r.severity ?? 0) >= 13)).toBe(true);
    expect(rows.map((r) => r.timeMs)).toEqual([...rows.map((r) => r.timeMs)].sort((a, b) => b - a));
  });
});
