import { afterEach, describe, expect, it } from "vitest";
import { traces, type SpanSpec } from "./fixtures.test-util.ts";
import { SINK_METRICS, sinkMetrics } from "./metrics.ts";
import { spanRows } from "./otlp.ts";
import {
  lastShapeRun,
  SHAPE_CHECK_EVERY_MS,
  SHAPE_CHECK_LAG_MS,
  SHAPE_CHECK_WINDOW_MS,
  SHAPE_RECORD_KEEP,
  shapeCheck,
  shapeRecord,
  shapeRuns,
} from "./shape-check.ts";
import { TRACE_SHAPE_MEASURES } from "./shape.ts";
import { openStore, type Store } from "./store.ts";

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 1);
/** The time of the check of day `d`: the window of the check is day `d` */
const checkAt = (d: number): number => T0 + (d + 1) * DAY + SHAPE_CHECK_LAG_MS;

let open: Store[] = [];
const store = (): Store => {
  const opened = openStore(":memory:");
  open.push(opened);
  return opened;
};
afterEach(() => {
  for (const opened of open) opened.close();
  open = [];
});

let nextTrace = 1;
/** Four traces of a service on day `d`: with two spans each when `deep`, else with one span each. The default service is api. */
const day = (d: number, deep: boolean, service = "api"): SpanSpec[] =>
  [0, 1, 2, 3].flatMap((i) => {
    const trace = nextTrace++;
    const startMs = T0 + d * DAY + i * 60_000;
    const root: SpanSpec = { trace, span: trace * 10, startMs, durationMs: 50, service };
    return deep ? [root, { trace, span: trace * 10 + 1, parent: trace * 10, startMs: startMs + 1, durationMs: 10, service }] : [root];
  });

const add = (opened: Store, spans: readonly SpanSpec[]): void => {
  opened.insert({ spans: spanRows(traces(spans)) });
};

/** The value of each series of the metrics of the sink at the time `at` */
const valuesOf = async (metrics: ReturnType<typeof sinkMetrics>, at: number): Promise<Map<string, number>> =>
  new Map((await metrics.readings(at)).readings.map((reading) => [reading.series, reading.value]));

describe("shapeCheck", () => {
  it("keeps one run for each window of a day, and no run before its time", () => {
    const opened = store();
    add(opened, day(0, true));
    const first = shapeCheck(opened.db, checkAt(0));
    expect(first.run?.at).toBe(new Date(T0 + DAY).toISOString());
    expect(first.run?.readings.find((reading) => reading.measure === "deep.share")).toEqual({ service: "api", measure: "deep.share", value: 1 });
    expect(lastShapeRun(opened.db)).toBe(T0 + DAY);
    // One hour later, and after a restart of the sink: the newest run is too recent
    expect(shapeCheck(opened.db, checkAt(0) + 60 * 60 * 1000).run).toBeNull();
    expect(shapeCheck(opened.db, checkAt(0)).run).toBeNull();
    // The next day: a new run, whose window starts at the end of the window of the first run
    add(opened, day(1, true));
    const second = shapeCheck(opened.db, checkAt(1));
    expect(second.run?.at).toBe(new Date(T0 + 2 * DAY).toISOString());
    expect(shapeRuns(opened.db).map((run) => run.at)).toEqual([first.run?.at, second.run?.at]);
    expect(SHAPE_CHECK_WINDOW_MS).toBe(SHAPE_CHECK_EVERY_MS);
  });

  it("keeps no row for a window with no spans", () => {
    const opened = store();
    const check = shapeCheck(opened.db, checkAt(0));
    expect(check.run).toEqual({ at: new Date(T0 + DAY).toISOString(), readings: [] });
    expect(check).toMatchObject({ runs: 0, lastMs: null, verdicts: [], losses: [] });
  });

  it("holds the share of deep traces for a week, then fails its drop", () => {
    const opened = store();
    for (let d = 0; d < 7; d++) {
      add(opened, day(d, true));
      const check = shapeCheck(opened.db, checkAt(d));
      expect(check.losses).toEqual([]);
    }
    add(opened, day(7, false));
    const check = shapeCheck(opened.db, checkAt(7));
    expect(check.runs).toBe(8);
    const lost = check.losses.map((verdict) => [verdict.service, verdict.measure, verdict.ratchet.value]);
    expect(lost).toContainEqual(["api", "deep.share", 0]);
    expect(lost).toContainEqual(["api", "spans_per_trace.p50", 1]);
    // The record gives the same state, and writes nothing
    expect(shapeRecord(opened.db).losses).toEqual(check.losses);
    expect(shapeRuns(opened.db)).toHaveLength(8);
  });

  it("gives the losses and the age of the record as metrics", async () => {
    const opened = store();
    let clock = checkAt(0);
    const metrics = sinkMetrics(() => opened, () => clock);
    const empty = await valuesOf(metrics, clock);
    expect(empty.get(SINK_METRICS.shapeLosses)).toBe(0);
    expect(empty.has(SINK_METRICS.shapeAge)).toBe(false);
    for (let d = 0; d < 5; d++) add(opened, day(d, true));
    for (let d = 0; d < 5; d++) shapeCheck(opened.db, checkAt(d));
    add(opened, day(5, false));
    shapeCheck(opened.db, checkAt(5));
    clock = checkAt(5) + 1000;
    const reading = await valuesOf(metrics, clock);
    expect(reading.get(SINK_METRICS.shapeLosses)).toBeGreaterThanOrEqual(1);
    // The window of the newest run ended at the start of day 6: the age is the lag of the check and 1 s
    expect(reading.get(SINK_METRICS.shapeAge)).toBe((SHAPE_CHECK_LAG_MS + 1000) / 1000);
  });

  it("fails each measure of a service that stops its traces after a week, and counts them in the metric", async () => {
    const opened = store();
    let clock = checkAt(0);
    const metrics = sinkMetrics(() => opened, () => clock);
    for (let d = 0; d < 7; d++) {
      add(opened, [...day(d, true), ...day(d, true, "web")]);
      expect(shapeCheck(opened.db, checkAt(d)).losses).toEqual([]);
    }
    // The exporter of api breaks on day 7. The run of day 7 has the readings of web only.
    add(opened, day(7, true, "web"));
    const check = shapeCheck(opened.db, checkAt(7));
    expect(check.run?.readings.map((reading) => reading.service)).not.toContain("api");
    expect(check.losses.map((verdict) => [verdict.service, verdict.measure])).toEqual(TRACE_SHAPE_MEASURES.map((measure) => ["api", measure.id]));
    expect(check.losses.map((verdict) => [verdict.quiet, verdict.silentRuns, verdict.ratchet.state])).toEqual(TRACE_SHAPE_MEASURES.map(() => [true, 1, "hold"]));
    clock = checkAt(7) + 1000;
    expect((await valuesOf(metrics, clock)).get(SINK_METRICS.shapeLosses)).toBe(TRACE_SHAPE_MEASURES.length);
    // The other side: api sends traces again on day 8, and the record has no loss
    add(opened, [...day(8, true), ...day(8, true, "web")]);
    expect(shapeCheck(opened.db, checkAt(8)).losses).toEqual([]);
  });

  it("keeps the newest runs only", () => {
    const opened = store();
    const insert = opened.db.prepare("INSERT INTO shape_runs (at_ms, service, measure, value) VALUES (?, 'api', 'deep.share', 1)");
    for (let i = 0; i < SHAPE_RECORD_KEEP + 5; i++) insert.run(T0 - (SHAPE_RECORD_KEEP + 5 - i) * DAY);
    add(opened, day(0, true));
    expect(shapeCheck(opened.db, checkAt(0)).run).not.toBeNull();
    const count = opened.db.prepare("SELECT COUNT(DISTINCT at_ms) AS n FROM shape_runs").get();
    expect(Number(count?.["n"])).toBe(SHAPE_RECORD_KEEP);
    expect(shapeRuns(opened.db, 3).map((run) => Date.parse(run.at))).toEqual([T0 - 2 * DAY, T0 - DAY, T0 + DAY]);
  });

  it("refuses an option that is not a positive number, and a bad limit of the runs", () => {
    const opened = store();
    expect(() => shapeCheck(opened.db, checkAt(0), { everyMs: 0 })).toThrow(/everyMs is 0/);
    expect(() => shapeCheck(opened.db, checkAt(0), { lagMs: Number.NaN })).toThrow(/lagMs is NaN/);
    expect(() => shapeRuns(opened.db, 0)).toThrow(/the limit of the runs is 0/);
  });
});
