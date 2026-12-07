/**
 * The metrics of the sink: the rows and the bytes of each signal, the size of the file, and the deleted rows.
 * A pull reader of otel-ts (`/pull`) reads them when a caller asks, for example through
 * `GET /api/metrics`. The reader has no timer and no export. Thus the sink does not send telemetry to itself.
 */
import { collectReadings, PullMetricReader, type ReadingsCollection } from "@mark1russell7/otel-ts/pull";
import type { Attributes } from "@opentelemetry/api";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { SIGNALS, type Signal } from "./retention.ts";
import type { SignalPrune, SignalSize, Store } from "./store.ts";

/** The names of the metrics of the sink */
export const SINK_METRICS = {
  /** The rows of each signal and of the events of each rule, at the time of the reading */
  rows: "otel_sink.store.rows",
  /** The bytes that the store counts for the rows of each signal and of the events of each rule */
  bytes: "otel_sink.store.bytes",
  /** The size of the file in bytes, without its write-ahead log */
  fileSize: "otel_sink.store.file.size",
  /** The rows that the store deleted after it opened, by signal and by the reason: `age` or `size` */
  deleted: "otel_sink.store.deleted",
} as const;

/** The metrics of a sink, read on demand */
export interface SinkMetrics {
  /** The reader. Each collection reads the store at that time. */
  readonly reader: PullMetricReader;
  /** This method gives the readings at the time `at`, in ms from the epoch. A failed read of the store adds 1 to `errors`. */
  readings(at: number): Promise<ReadingsCollection>;
}

/** The attributes of a part of the store: a signal, the profiles, or the events of one rule */
const partsOf = <T>(all: { readonly [signal in Signal]: T } & { readonly profiles: T; readonly events: { readonly [pattern: string]: T } }): [Attributes, T][] => [
  ...SIGNALS.map((signal): [Attributes, T] => [{ signal }, all[signal]]),
  [{ signal: "profiles" }, all.profiles],
  ...Object.entries(all.events).map(([rule, value]): [Attributes, T] => [{ signal: "events", rule }, value]),
];

/**
 * This function gives the metrics of the store that `store` gives. It makes a meter provider of its own with one pull
 * reader. Thus the metrics of the sink do not mix with the metrics of the process. The function `store` can throw
 * before the store opens. The reading then has no values of the store and one error.
 */
export function sinkMetrics(store: () => Store): SinkMetrics {
  const reader = new PullMetricReader();
  const meter = new MeterProvider({ readers: [reader] }).getMeter("@mark1russell7/otel-sink");
  const rows = meter.createObservableGauge(SINK_METRICS.rows, { description: "The rows of each signal", unit: "{row}" });
  const bytes = meter.createObservableGauge(SINK_METRICS.bytes, { description: "The bytes of the rows of each signal", unit: "By" });
  const fileSize = meter.createObservableGauge(SINK_METRICS.fileSize, { description: "The size of the SQLite file", unit: "By" });
  const deleted = meter.createObservableCounter(SINK_METRICS.deleted, { description: "The rows that the store deleted after it opened", unit: "{row}" });
  meter.addBatchObservableCallback(
    (result) => {
      const opened = store();
      for (const [attributes, size] of partsOf<SignalSize>(opened.sizes())) {
        result.observe(rows, size.rows, attributes);
        result.observe(bytes, size.bytes, attributes);
      }
      result.observe(fileSize, opened.fileBytes());
      for (const [attributes, prune] of partsOf<SignalPrune>(opened.deleted())) {
        result.observe(deleted, prune.aged, { ...attributes, reason: "age" });
        result.observe(deleted, prune.capped, { ...attributes, reason: "size" });
      }
    },
    [rows, bytes, fileSize, deleted],
  );
  return { reader, readings: (at) => collectReadings(reader, at) };
}
