/**
 * The metrics of the sink: the rows and the bytes of each signal, the size of the file and the deleted rows. They also
 * give the times of the prunes and their holds, the cost of the delete of a row and the state of the checkpoints. They
 * also give the losses, the age and the retired services of the record of the checks of the shape, and the lag of the exports.
 * They also give the exports of the receiver by outcome, and the bytes of the stored exports.
 * A pull reader of otel-ts (`/pull`) reads them when a caller asks, for example through
 * `GET /api/metrics`. The reader has no timer and no export. Thus the sink does not send telemetry to itself.
 */
import { collectReadings, PullMetricReader, type ReadingsCollection } from "@mark1russell7/otel-ts/pull";
import type { Attributes } from "@opentelemetry/api";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { SIGNALS, type Signal } from "./retention.ts";
import { INTAKE_OUTCOMES, INTAKE_SIGNALS, type IntakeCounts } from "./intake.ts";
import { shapeRecord } from "./shape-check.ts";
import { ALERT_STATES, type AlertCounts } from "./alerting.ts";
import { COVERAGE_CHECK_ATTRIBUTES, type CoverageCheck } from "./coverage-check.ts";
import type { ExportLagReading } from "./export-lag.ts";
import { CHECKPOINT_NOTE_KINDS, HOLD_ENDS, type SignalPrune, type SignalSize, type Store } from "./store.ts";

/** The names of the metrics of the sink */
export const SINK_METRICS = {
  /** The rows of each signal and of the events of each rule, at the time of the reading */
  rows: "otel_sink.store.rows",
  /** The exports of the receiver after the start, by signal and by outcome: `stored`, `refused` or `failed` */
  intakeExports: "otel_sink.intake.exports",
  /** The bytes of the bodies of the stored exports after the start, by signal, as the sink received them */
  intakeBodySize: "otel_sink.intake.body.size",
  /** The bytes that the store counts for the rows of each signal and of the events of each rule */
  bytes: "otel_sink.store.bytes",
  /** The size of the file in bytes, without its write-ahead log */
  fileSize: "otel_sink.store.file.size",
  /** The rows that the store deleted after it opened, by signal and by the reason: `age` or `size` */
  deleted: "otel_sink.store.deleted",
  /** The count of the prunes after the store opened */
  prunes: "otel_sink.prune.count",
  /** The sum of the times of the prunes after the store opened, in seconds */
  pruneTime: "otel_sink.prune.time",
  /** The longest prune after the store opened, in seconds: the longest stop of the intake by a prune */
  pruneLongest: "otel_sink.prune.longest",
  /** The longest write that started the write-ahead log before a prune, in seconds. A thread of its own does it, so the intake goes on. */
  pruneLogStartLongest: "otel_sink.prune.log_start.longest",
  /** 1 when the last prune stopped at a limit with work left, else 0 */
  pruneBehind: "otel_sink.prune.behind",
  /** The measured time of the delete of one row, in seconds, by signal: the work of the triggers and the indexes of the row */
  rowCost: "otel_sink.prune.row.cost",
  /** 1 when only a worker thread does the checkpoints of the write-ahead log, else 0: then a commit of the store does them */
  checkpointWorker: "otel_sink.checkpoint.worker",
  /** The notes of the worker of checkpoints after the store opened, by kind: `behind`, `caught-up`, `slow` or `fault` */
  checkpointNotes: "otel_sink.checkpoint.notes",
  /** The pages of the write-ahead log that wait for a copy into the file. No value on a SQLite with no checkpoint mode `NOOP`. */
  checkpointBehind: "otel_sink.checkpoint.behind",
  /** The holds of the prunes for the worker of checkpoints after the store opened, by their end */
  pruneHolds: "otel_sink.prune.holds",
  /** The sum of the times of the holds of the prunes for the worker of checkpoints, in seconds */
  pruneHoldTime: "otel_sink.prune.hold.time",
  /** The measures of the shape of the traces that fail the gate in the record of the checks: the state `loss`, and each quiet measure */
  shapeLosses: "otel_sink.shape.losses",
  /** The time from the end of the window of the newest check of the shape, in seconds. No value when the record has no run. */
  shapeAge: "otel_sink.shape.age",
  /** The instances of the alert rules in each state, at the time of the reading */
  alertInstances: "otel_sink.alert.instances",
  /** The evaluations of the alert rules after the start, by outcome: `ok` or `error` */
  alertEvaluations: "otel_sink.alert.evaluations",
  /** The notices of the alert rules after the start, by operation: `alert`, `update`, `cancel`, `silenced` or `failed` */
  alertNotifications: "otel_sink.alert.notifications",
  /** The services of the record of the checks that are retired now, so the gate skips them */
  shapeRetired: "otel_sink.shape.retired",
  /** The floors of the coverage that do not hold in the newest check. No value before the first check. */
  coverageBreaks: "otel_sink.coverage.breaks",
  /** The share of each floor of the coverage in the newest check, by service, signal and key. A silent service has no value. */
  coverageShare: "otel_sink.coverage.share",
  /** The time from the newest check of the coverage, in seconds. No value before the first check. */
  coverageAge: "otel_sink.coverage.age",
  /** The metrics with more series than their budget in the newest check of the coverage. No value before the first check. */
  cardinalityOverruns: "otel_sink.cardinality.overruns",
  /** The limits of the telemetry that do not hold in the newest check of the coverage. No value before the first check. */
  limitBreaks: "otel_sink.limit.breaks",
  /** The time from the end of the newest record of the newest export to its arrival, in seconds, by service and signal. It is negative for a sender with its clock ahead. */
  receiveLag: "otel_sink.receive.lag",
  /** The longest lag of an export after the start, in seconds, by service and signal */
  receiveLagLongest: "otel_sink.receive.longest",
} as const;

// The attributes of the metrics of the store
const SIGNAL = "otel_sink.signal";
const RETENTION_RULE = "otel_sink.retention.rule";
const PRUNE_REASON = "otel_sink.prune.reason";
const INTAKE_OUTCOME = "otel_sink.intake.outcome";

/** The metrics of a sink, read on demand */
export interface SinkMetrics {
  /** The reader. Each collection reads the store at that time. */
  readonly reader: PullMetricReader;
  /** This method gives the readings at the time `at`, in ms from the epoch. A failed read of the store adds 1 to `errors`. */
  readings(at: number): Promise<ReadingsCollection>;
}

/** The attributes of a part of the store: a signal, the profiles, the events of one rule, or the metrics of one rule */
const partsOf = <T>(all: { readonly [signal in Signal]: T } & { readonly profiles: T; readonly events: { readonly [pattern: string]: T }; readonly metrics: { readonly [pattern: string]: T } }): [Attributes, T][] => [
  ...SIGNALS.map((signal): [Attributes, T] => [{ [SIGNAL]: signal }, all[signal]]),
  [{ [SIGNAL]: "profiles" }, all.profiles],
  ...Object.entries(all.events).map(([rule, value]): [Attributes, T] => [{ [SIGNAL]: "events", [RETENTION_RULE]: rule }, value]),
  ...Object.entries(all.metrics).map(([rule, value]): [Attributes, T] => [{ [SIGNAL]: "metrics", [RETENTION_RULE]: rule }, value]),
];

/**
 * This function gives the metrics of the store that `store` gives. It makes a meter provider of its own with one pull
 * reader. Thus the metrics of the sink do not mix with the metrics of the process. The function `store` can throw
 * before the store opens. The reading then has no values of the store and one error. The function `alerts` gives the
 * counts of the alert engine. With no function, the reading has no alert metrics. The function `coverage` gives the
 * newest check of the floors of the coverage. With no function, the reading has no coverage metrics. The function `lags`
 * gives the lag of the exports of each service. With no function, the reading has no lag. The function `intake` gives the
 * counts of the receiver. With no function, the reading has no metrics of the intake.
 */
export function sinkMetrics(store: () => Store, now: () => number = Date.now, alerts?: () => AlertCounts, coverage?: () => CoverageCheck | null, lags?: () => readonly ExportLagReading[], intake?: () => IntakeCounts): SinkMetrics {
  const reader = new PullMetricReader();
  const meter = new MeterProvider({ readers: [reader] }).getMeter("@mark1russell7/otel-sink");
  const rows = meter.createObservableGauge(SINK_METRICS.rows, { description: "The rows of each signal", unit: "{row}" });
  const bytes = meter.createObservableGauge(SINK_METRICS.bytes, { description: "The bytes of the rows of each signal", unit: "By" });
  const fileSize = meter.createObservableGauge(SINK_METRICS.fileSize, { description: "The size of the SQLite file", unit: "By" });
  const deleted = meter.createObservableCounter(SINK_METRICS.deleted, { description: "The rows that the store deleted after it opened", unit: "{row}" });
  const prunes = meter.createObservableCounter(SINK_METRICS.prunes, { description: "The prunes after the store opened", unit: "{prune}" });
  const pruneTime = meter.createObservableCounter(SINK_METRICS.pruneTime, { description: "The sum of the times of the prunes", unit: "s" });
  const pruneLongest = meter.createObservableGauge(SINK_METRICS.pruneLongest, { description: "The longest prune: the longest stop of the intake by a prune", unit: "s" });
  const pruneLogStartLongest = meter.createObservableGauge(SINK_METRICS.pruneLogStartLongest, { description: "The longest write that started the log before a prune", unit: "s" });
  const pruneBehind = meter.createObservableGauge(SINK_METRICS.pruneBehind, { description: "1 when the last prune stopped at a limit with work left", unit: "1" });
  const rowCost = meter.createObservableGauge(SINK_METRICS.rowCost, { description: "The measured time of the delete of one row", unit: "s" });
  const checkpointWorker = meter.createObservableGauge(SINK_METRICS.checkpointWorker, { description: "1 when only a worker thread does the checkpoints of the log", unit: "1" });
  const checkpointNotes = meter.createObservableCounter(SINK_METRICS.checkpointNotes, { description: "The notes of the worker of checkpoints", unit: "{note}" });
  const checkpointBehind = meter.createObservableGauge(SINK_METRICS.checkpointBehind, { description: "The pages of the log that wait for a copy into the file", unit: "{page}" });
  const pruneHolds = meter.createObservableCounter(SINK_METRICS.pruneHolds, { description: "The holds of the prunes for the worker of checkpoints", unit: "{hold}" });
  const pruneHoldTime = meter.createObservableCounter(SINK_METRICS.pruneHoldTime, { description: "The sum of the times of the holds of the prunes", unit: "s" });
  const shapeLosses = meter.createObservableGauge(SINK_METRICS.shapeLosses, { description: "The measures of the shape with a loss or with no reading in the newest runs", unit: "{measure}" });
  const shapeAge = meter.createObservableGauge(SINK_METRICS.shapeAge, { description: "The time from the end of the newest check of the shape", unit: "s" });
  const alertInstances = meter.createObservableGauge(SINK_METRICS.alertInstances, { description: "The instances of the alert rules in each state", unit: "{instance}" });
  const alertEvaluations = meter.createObservableCounter(SINK_METRICS.alertEvaluations, { description: "The evaluations of the alert rules", unit: "{evaluation}" });
  const alertNotifications = meter.createObservableCounter(SINK_METRICS.alertNotifications, { description: "The notices of the alert rules", unit: "{notification}" });
  const intakeExports = meter.createObservableCounter(SINK_METRICS.intakeExports, { description: "The exports of the receiver by outcome", unit: "{request}" });
  const intakeBodySize = meter.createObservableCounter(SINK_METRICS.intakeBodySize, { description: "The bytes of the bodies of the stored exports", unit: "By" });
  if (intake !== undefined)
    meter.addBatchObservableCallback(
      (result) => {
        const counts = intake();
        for (const signal of INTAKE_SIGNALS) {
          for (const outcome of INTAKE_OUTCOMES) result.observe(intakeExports, counts[signal][outcome], { [SIGNAL]: signal, [INTAKE_OUTCOME]: outcome });
          result.observe(intakeBodySize, counts[signal].bytes, { [SIGNAL]: signal });
        }
      },
      [intakeExports, intakeBodySize],
    );
  if (alerts !== undefined)
    meter.addBatchObservableCallback(
      (result) => {
        const counts = alerts();
        for (const state of ALERT_STATES) result.observe(alertInstances, counts.instances[state], { "otel_sink.alert.state": state });
        for (const [outcome, value] of Object.entries(counts.evaluations)) result.observe(alertEvaluations, value, { "otel_sink.alert.outcome": outcome });
        for (const [operation, value] of Object.entries(counts.notifications)) result.observe(alertNotifications, value, { "otel_sink.alert.operation": operation });
      },
      [alertInstances, alertEvaluations, alertNotifications],
    );
  if (coverage !== undefined) {
    const breaks = meter.createObservableGauge(SINK_METRICS.coverageBreaks, { description: "The floors of the coverage that do not hold in the newest check", unit: "{floor}" });
    const share = meter.createObservableGauge(SINK_METRICS.coverageShare, { description: "The share of the records that carry the key of each floor", unit: "1" });
    const age = meter.createObservableGauge(SINK_METRICS.coverageAge, { description: "The time from the newest check of the coverage", unit: "s" });
    const overruns = meter.createObservableGauge(SINK_METRICS.cardinalityOverruns, { description: "The metrics with more series than their budget in the newest check", unit: "{metric}" });
    const limitBreaks = meter.createObservableGauge(SINK_METRICS.limitBreaks, { description: "The limits of the telemetry that do not hold in the newest check", unit: "{limit}" });
    const a = COVERAGE_CHECK_ATTRIBUTES;
    meter.addBatchObservableCallback(
      (result) => {
        const check = coverage();
        if (check === null) return;
        result.observe(breaks, check.breaks.length);
        result.observe(overruns, check.overruns.length);
        result.observe(limitBreaks, check.limitBreaks.length);
        result.observe(age, Math.max(0, (now() - check.atMs) / 1000));
        for (const { floor, share: measured } of check.readings)
          if (measured !== null) result.observe(share, measured, { [a.service]: floor.service, [a.signal]: floor.signal, [a.key]: floor.key });
      },
      [breaks, share, age, overruns, limitBreaks],
    );
  }
  if (lags !== undefined) {
    const lag = meter.createObservableGauge(SINK_METRICS.receiveLag, { description: "The time from the newest record of the newest export to its arrival", unit: "s" });
    const longest = meter.createObservableGauge(SINK_METRICS.receiveLagLongest, { description: "The longest lag of an export after the start", unit: "s" });
    meter.addBatchObservableCallback(
      (result) => {
        for (const { service, signal, lastMs, longestMs } of lags()) {
          const attributes = { "otel_sink.receive.service": service, [SIGNAL]: signal };
          result.observe(lag, lastMs / 1000, attributes);
          result.observe(longest, longestMs / 1000, attributes);
        }
      },
      [lag, longest],
    );
  }
  const shapeRetired = meter.createObservableGauge(SINK_METRICS.shapeRetired, { description: "The retired services that the gate of the shape skips", unit: "{service}" });
  meter.addBatchObservableCallback(
    (result) => {
      const opened = store();
      for (const [attributes, size] of partsOf<SignalSize>(opened.sizes())) {
        result.observe(rows, size.rows, attributes);
        result.observe(bytes, size.bytes, attributes);
      }
      result.observe(fileSize, opened.fileBytes());
      for (const [attributes, prune] of partsOf<SignalPrune>(opened.deleted())) {
        result.observe(deleted, prune.aged, { ...attributes, [PRUNE_REASON]: "age" });
        result.observe(deleted, prune.capped, { ...attributes, [PRUNE_REASON]: "size" });
      }
      const stats = opened.pruneStats();
      result.observe(prunes, stats.prunes);
      result.observe(pruneTime, stats.totalMs / 1000);
      result.observe(pruneLongest, stats.longestMs / 1000);
      result.observe(pruneLogStartLongest, stats.longestLogStartMs / 1000);
      result.observe(pruneBehind, stats.behind ? 1 : 0);
      // A part with no delete of rows yet has no measure, thus no reading.
      for (const [attributes, cost] of partsOf<number | undefined>(stats.rowCostMs)) if (cost !== undefined) result.observe(rowCost, cost / 1000, attributes);
      const checkpoints = opened.checkpointStats();
      result.observe(checkpointWorker, checkpoints.place === "worker" ? 1 : 0);
      for (const kind of CHECKPOINT_NOTE_KINDS) result.observe(checkpointNotes, checkpoints.notes[kind], { "otel_sink.checkpoint.note": kind });
      const pages = opened.checkpointBehind();
      if (pages !== undefined) result.observe(checkpointBehind, pages);
      for (const end of HOLD_ENDS) result.observe(pruneHolds, checkpoints.holds[end], { "otel_sink.prune.hold.end": end });
      result.observe(pruneHoldTime, checkpoints.holdMs / 1000);
      const shape = shapeRecord(opened.db);
      result.observe(shapeLosses, shape.losses.length);
      result.observe(shapeRetired, shape.retired.length);
      if (shape.lastMs !== null) result.observe(shapeAge, Math.max(0, (now() - shape.lastMs) / 1000));
    },
    [rows, bytes, fileSize, deleted, prunes, pruneTime, pruneLongest, pruneLogStartLongest, pruneBehind, rowCost, checkpointWorker, checkpointNotes, checkpointBehind, pruneHolds, pruneHoldTime, shapeLosses, shapeAge, shapeRetired],
  );
  return { reader, readings: (at) => collectReadings(reader, at) };
}
