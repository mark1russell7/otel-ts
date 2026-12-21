import { describe, expect, it } from "vitest";
import { sampleQuery, sampleShapeRecord } from "./sample.ts";
import { readShapeRecord, SHAPE_STALE_MS, shapeAge, shapeLosses, shapeServices, shapeValueText } from "./shape.ts";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const HOUR = 60 * 60 * 1000;

const verdict = (service: string, measure: string, state: string, value: number, unit = "1") => ({
  service,
  measure,
  unit,
  better: "higher",
  at: new Date(NOW - HOUR).toISOString(),
  ratchet: { n: 8, state, value, level: 0.9, noise: 0, band: 0, limit: 0.88, steps: [] },
});

describe("the record of the shape checks", () => {
  it("reads the verdicts and skips a verdict with no reading or an unknown state", () => {
    const record = readShapeRecord({
      runs: 8,
      lastMs: NOW - HOUR,
      verdicts: [verdict("api", "deep.share", "hold", 0.9), verdict("api", "x", "lost", 0.1), { service: "api", measure: "y", ratchet: { state: "hold" } }],
    });
    expect(record).toEqual({
      runs: 8,
      lastMs: NOW - HOUR,
      verdicts: [
        {
          service: "api",
          measure: "deep.share",
          unit: "1",
          better: "higher",
          atMs: NOW - HOUR,
          state: "hold",
          n: 8,
          value: 0.9,
          level: 0.9,
          limit: 0.88,
          silentRuns: 0,
          quiet: false,
        },
      ],
      retired: [],
    });
    expect(readShapeRecord("not a record")).toEqual({ runs: 0, lastMs: null, verdicts: [], retired: [] });
  });

  it("gives the losses, and the services with a loss first", () => {
    const record = readShapeRecord({
      runs: 8,
      lastMs: NOW - HOUR,
      verdicts: [verdict("api", "deep.share", "gain", 0.95), verdict("web", "spans_per_trace.p50", "hold", 4, "{span}"), verdict("web", "deep.share", "loss", 0.4)],
    });
    expect(shapeLosses(record).map((v) => [v.service, v.measure])).toEqual([["web", "deep.share"]]);
    const services = shapeServices(record.verdicts);
    expect(services.map((s) => [s.service, s.losses, s.verdicts.map((v) => v.measure)])).toEqual([
      ["web", 1, ["deep.share", "spans_per_trace.p50"]],
      ["api", 0, ["deep.share"]],
    ]);
    // the other side: a record with no loss
    expect(shapeLosses({ ...record, verdicts: record.verdicts.filter((v) => v.state !== "loss") })).toEqual([]);
  });

  it("gives a quiet measure as a loss: the service stopped its traces", () => {
    const quiet = { ...verdict("api", "deep.share", "hold", 0.9), silentRuns: 3, longestGap: 0, quiet: true };
    const record = readShapeRecord({ runs: 8, lastMs: NOW - HOUR, verdicts: [verdict("web", "deep.share", "hold", 0.9), quiet] });
    expect(record.verdicts.map((v) => [v.service, v.state, v.silentRuns, v.quiet])).toEqual([
      ["web", "hold", 0, false],
      ["api", "hold", 3, true],
    ]);
    expect(shapeLosses(record).map((v) => [v.service, v.measure])).toEqual([["api", "deep.share"]]);
    expect(shapeServices(record.verdicts).map((s) => [s.service, s.losses])).toEqual([
      ["api", 1],
      ["web", 0],
    ]);
  });

  it("gives the age of the record, and stale from one day, the lag and one sleep of the worker", () => {
    const record = { runs: 1, lastMs: NOW - 3 * HOUR, verdicts: [], retired: [] };
    expect(shapeAge(record, NOW)).toEqual({ ms: 3 * HOUR, text: "3 h ago", stale: false });
    expect(shapeAge(record, NOW - 3 * HOUR + 5 * 60_000).text).toBe("5 min ago");
    expect(shapeAge(record, NOW - 3 * HOUR + SHAPE_STALE_MS - 1).stale).toBe(false);
    expect(shapeAge(record, NOW - 3 * HOUR + SHAPE_STALE_MS).stale).toBe(true);
    expect(shapeAge(record, NOW + 72 * HOUR).text).toBe("3 d ago");
    expect(shapeAge({ ...record, lastMs: null }, NOW)).toEqual({ ms: null, text: "no check yet", stale: true });
  });

  it("gives a share as a percent and a count as a number", () => {
    expect([shapeValueText(0.875, "1"), shapeValueText(6, "{span}"), shapeValueText(2.5, "{span}"), shapeValueText(null, "1")]).toEqual(["87.5%", "6", "2.50", "–"]);
  });

  it("reads the retired services, and skips a record with no service or no time", () => {
    const one = { service: "mailer", atMs: NOW - HOUR, reason: "replaced" };
    expect(readShapeRecord({ retired: [one, { service: "x" }, { atMs: 1 }] }).retired).toEqual([one]);
  });

  it("has a sample record with one loss and one quiet measure, three hours old", async () => {
    const record = readShapeRecord(await sampleQuery(NOW)("trace-shape/ratchet", {}));
    expect(record).toEqual(readShapeRecord(sampleShapeRecord(NOW)));
    expect(shapeLosses(record).map((v) => [v.service, v.measure, v.quiet])).toEqual([
      ["gateway", "deep.share", true],
      ["inventory", "deep.share", false],
    ]);
    expect(shapeAge(record, NOW).stale).toBe(false);
  });
});
