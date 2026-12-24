import { describe, expect, it } from "vitest";
import { logs, metrics, traces } from "./fixtures.test-util.ts";
import { SINK_METRICS, sinkMetrics } from "./metrics.ts";
import { logRows, pointRows, spanRows } from "./otlp.ts";
import { DEFAULT_RETENTION, type RetentionRules } from "./retention.ts";
import { CHECKPOINT_NOTE_KINDS, HOLD_ENDS, openStore, type Store } from "./store.ts";

const T0 = Date.UTC(2026, 11, 1, 12);
const DAY = 24 * 60 * 60 * 1000;
const RULES: RetentionRules = { ...DEFAULT_RETENTION, events: [{ pattern: "alerts.*", maxAgeMs: 30 * DAY, maxBytes: 1024 * 1024 }] };

/** This function gives the value of each series of one reading of the metrics of a store. */
const valuesOf = async (store: () => Store, at = T0): Promise<{ values: Map<string, number>; errors: number }> => {
  const { readings, errors } = await sinkMetrics(store).readings(at);
  return { values: new Map(readings.map((reading) => [reading.series, reading.value])), errors };
};

describe("the deleted rows of the store", () => {
  it("counts the rows past the age at each prune and the rows past the size at each insert, by signal, by event rule and by metric rule", () => {
    const store = openStore(":memory:", { rules: { ...RULES, spans: { maxAgeMs: DAY, maxBytes: 1 }, metrics: [{ pattern: "requests", maxAgeMs: 30 * DAY, maxBytes: 1024 * 1024 }] } });
    try {
      store.insert({ spans: spanRows(traces([{ trace: 1, span: 1, startMs: T0, durationMs: 1 }, { trace: 2, span: 2, startMs: T0, durationMs: 1 }])) });
      store.insert({
        logs: logRows(
          logs([
            { timeMs: T0 - DEFAULT_RETENTION.logs.maxAgeMs - DAY, severity: 9, body: "old" },
            { timeMs: T0 - 31 * DAY, severity: 9, body: "down", eventName: "alerts.uptime.flip" },
            { timeMs: T0, severity: 9, body: "up", eventName: "alerts.uptime.flip" },
          ]),
        ),
      });
      // two points: `requests` has a metric rule, and `duration` has none
      store.insert({ points: pointRows(metrics(T0 - 31 * DAY)) });
      store.prune(T0);
      expect(store.deleted()).toEqual({
        spans: { aged: 0, capped: 2 },
        logs: { aged: 1, capped: 0 },
        points: { aged: 1, capped: 0 },
        profiles: { aged: 0, capped: 0 },
        events: { "alerts.*": { aged: 1, capped: 0 } },
        metrics: { requests: { aged: 1, capped: 0 } },
      });
      // a second prune deletes nothing, and the totals stay
      store.prune(T0);
      expect(store.deleted().logs).toEqual({ aged: 1, capped: 0 });
    } finally {
      store.close();
    }
  });
});

describe("the metrics of the sink", () => {
  it("starts each counter at 0 for each of its attribute sets, so an increase counts the first event", async () => {
    const store = openStore(":memory:", { rules: RULES });
    try {
      const first = await valuesOf(() => store);
      const of = (name: string): [string, number][] => [...first.values].filter(([series]) => series === name || series.startsWith(`${name}{`));
      // Two reasons for each of the four parts and the event rule; one series for each kind and each end
      const counters: [string, number][] = [[SINK_METRICS.deleted, 10], [SINK_METRICS.prunes, 1], [SINK_METRICS.pruneTime, 1], [SINK_METRICS.checkpointNotes, CHECKPOINT_NOTE_KINDS.length], [SINK_METRICS.pruneHolds, HOLD_ENDS.length], [SINK_METRICS.pruneHoldTime, 1]];
      for (const [name, series] of counters) expect([name, of(name).map(([, value]) => value)]).toEqual([name, Array.from({ length: series }, () => 0)]);
    } finally {
      store.close();
    }
  });

  it("reads the rows, the bytes, the file size and the deleted rows of the store at each collection", async () => {
    const store = openStore(":memory:", { rules: RULES });
    try {
      store.insert({
        spans: spanRows(traces([{ trace: 1, span: 1, startMs: T0, durationMs: 1 }])),
        logs: logRows(logs([{ timeMs: T0, severity: 9, body: "a" }, { timeMs: T0, severity: 9, body: "up", eventName: "alerts.uptime.flip" }])),
        points: pointRows(metrics(T0)),
      });
      const first = await valuesOf(() => store);
      expect(first.errors).toBe(0);
      expect(first.values.get(`${SINK_METRICS.rows}{otel_sink.signal="spans"}`)).toBe(1);
      expect(first.values.get(`${SINK_METRICS.rows}{otel_sink.signal="logs"}`)).toBe(1);
      expect(first.values.get(`${SINK_METRICS.rows}{otel_sink.signal="points"}`)).toBe(2);
      expect(first.values.get(`${SINK_METRICS.rows}{otel_sink.retention.rule="alerts.*",otel_sink.signal="events"}`)).toBe(1);
      expect(first.values.get(`${SINK_METRICS.bytes}{otel_sink.signal="spans"}`)).toBe(store.sizes().spans.bytes);
      expect(first.values.get(SINK_METRICS.fileSize)).toBe(store.fileBytes());
      expect(store.fileBytes()).toBeGreaterThan(0);
      expect(first.values.get(`${SINK_METRICS.deleted}{otel_sink.prune.reason="age",otel_sink.signal="logs"}`)).toBe(0);
      expect(first.values.get(`${SINK_METRICS.deleted}{otel_sink.prune.reason="size",otel_sink.retention.rule="alerts.*",otel_sink.signal="events"}`)).toBe(0);

      // the next collection reads the store again: one more span, and the old log deleted by its age
      store.insert({ spans: spanRows(traces([{ trace: 2, span: 2, startMs: T0, durationMs: 1 }])) });
      store.prune(T0 + DEFAULT_RETENTION.logs.maxAgeMs + DAY);
      const next = await valuesOf(() => store, T0 + 1);
      expect(next.values.get(`${SINK_METRICS.rows}{otel_sink.signal="logs"}`)).toBe(0);
      expect(next.values.get(`${SINK_METRICS.deleted}{otel_sink.prune.reason="age",otel_sink.signal="logs"}`)).toBe(1);
    } finally {
      store.close();
    }
  });

  it("reads the count and the times of the prunes, and the measured cost of the delete of a row", async () => {
    let time = 0;
    const store = openStore(":memory:", { rules: RULES, clock: () => time });
    try {
      const before = await valuesOf(() => store);
      expect(before.values.get(SINK_METRICS.prunes)).toBe(0);
      expect(before.values.get(SINK_METRICS.pruneBehind)).toBe(0);
      // a part with no delete of rows has no measure, thus no reading
      expect([...before.values.keys()].filter((series) => series.startsWith(SINK_METRICS.rowCost))).toEqual([]);

      // each deleted span moves the test clock 2 ms forward
      store.db.function("tick", () => {
        time += 2;
        return null;
      });
      store.db.exec("CREATE TEMP TRIGGER spans_tick AFTER DELETE ON main.spans BEGIN SELECT tick(); END");
      const old = T0 - DEFAULT_RETENTION.spans.maxAgeMs - DAY;
      store.insert({ spans: spanRows(traces(Array.from({ length: 100 }, (_, i) => ({ trace: i + 1, span: 1, startMs: old + i, durationMs: 1 })))) });
      store.prune(T0, { budgetMs: 10 });
      store.prune(T0, { budgetMs: 10 });

      const after = await valuesOf(() => store);
      expect(after.errors).toBe(0);
      expect(after.values.get(SINK_METRICS.prunes)).toBe(2);
      // The first delete has no measure and deletes 64 rows (128 ms). 80% of 10 ms holds 4 rows, but the first delete of
      // a prune deletes 16 rows at least (32 ms).
      expect(after.values.get(SINK_METRICS.pruneTime)).toBeCloseTo(0.16, 9);
      expect(after.values.get(SINK_METRICS.pruneLongest)).toBeCloseTo(0.128, 9);
      expect(after.values.get(SINK_METRICS.pruneBehind)).toBe(1);
      expect(after.values.get(`${SINK_METRICS.rowCost}{otel_sink.signal="spans"}`)).toBeCloseTo(0.002, 9);
      expect(after.values.has(`${SINK_METRICS.rowCost}{otel_sink.signal="logs"}`)).toBe(false);
    } finally {
      store.close();
    }
  });

  it("reads the place of the checkpoints of the log, the notes of the worker by kind, the pages behind and the holds", async () => {
    const store = openStore(":memory:");
    try {
      const commit = await valuesOf(() => store);
      expect(commit.values.get(SINK_METRICS.checkpointWorker)).toBe(0);
      for (const kind of CHECKPOINT_NOTE_KINDS) expect(commit.values.get(`${SINK_METRICS.checkpointNotes}{otel_sink.checkpoint.note="${kind}"}`)).toBe(0);
      // A store in memory has no log, thus no count of pages behind.
      expect(commit.values.has(SINK_METRICS.checkpointBehind)).toBe(false);
      for (const end of HOLD_ENDS) expect(commit.values.get(`${SINK_METRICS.pruneHolds}{otel_sink.prune.hold.end="${end}"}`)).toBe(0);
      expect(commit.values.get(SINK_METRICS.pruneHoldTime)).toBe(0);

      const notes = { behind: 2, "caught-up": 1, slow: 0, fault: 3 };
      const holds = { none: 0, "caught-up": 7, fault: 2, limit: 1, abort: 0 };
      const worker: Store = {
        ...store,
        checkpointStats: () => ({ place: "worker", notes, lastNote: undefined, ended: undefined, holds, holdMs: 1500 }),
        checkpointBehind: () => 12,
        pruneStats: () => ({ ...store.pruneStats(), longestLogStartMs: 250 }),
      };
      const read = await valuesOf(() => worker);
      expect(read.errors).toBe(0);
      expect(read.values.get(SINK_METRICS.checkpointWorker)).toBe(1);
      for (const kind of CHECKPOINT_NOTE_KINDS) expect(read.values.get(`${SINK_METRICS.checkpointNotes}{otel_sink.checkpoint.note="${kind}"}`)).toBe(notes[kind]);
      expect(read.values.get(SINK_METRICS.checkpointBehind)).toBe(12);
      expect(read.values.get(SINK_METRICS.pruneLogStartLongest)).toBe(0.25);
      for (const end of HOLD_ENDS) expect(read.values.get(`${SINK_METRICS.pruneHolds}{otel_sink.prune.hold.end="${end}"}`)).toBe(holds[end]);
      expect(read.values.get(SINK_METRICS.pruneHoldTime)).toBe(1.5);
    } finally {
      store.close();
    }
  });

  it("gives one error and no values when the store is not open", async () => {
    const reading = await valuesOf(() => {
      throw new Error("the store is not open");
    });
    expect([reading.errors, [...reading.values.keys()]]).toEqual([1, []]);
  });
});
