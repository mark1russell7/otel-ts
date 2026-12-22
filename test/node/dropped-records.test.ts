/**
 * The records that a batch processor of the Node entries drops or fails to export: each one counts in the metrics of
 * the SDK about itself, on the meter provider of the program. The program makes the processors before its meter provider.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { logs, metrics, trace } from "@opentelemetry/api";
import { ExportResultCode, type ExportResult } from "@opentelemetry/core";
import { InMemoryLogRecordExporter } from "@opentelemetry/sdk-logs";
import { AggregationTemporality, InMemoryMetricExporter } from "@opentelemetry/sdk-metrics";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { startNodeContext, type NodeContext } from "../../src/node-context.js";
import { exportLoggerProvider, exportMeterProvider, exportSpanProcessors } from "../../src/node-export.js";

const SPANS = "otel.sdk.processor.span.processed";
const LOGS = "otel.sdk.processor.log.processed";
/** The records that a batch processor of the SDK holds: its queue of 2048 records, and the batch of 512 records of the export that runs */
const HELD = 2048 + 512;

let started: NodeContext | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await started?.shutdown();
  started = undefined;
});

const exporterThatFails = <T extends { export(records: never, done: (result: ExportResult) => void): void }>(exporter: T): T => {
  exporter.export = (_records, done) => done({ code: ExportResultCode.FAILED, error: new RangeError("refused") });
  return exporter;
};

/** This function starts the context with the two exporters, in the order of a program: the processors come before the meter provider. */
const start = (spans: InMemorySpanExporter, records: InMemoryLogRecordExporter): (() => Promise<Record<string, number>>) => {
  const kept = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const spanProcessors = exportSpanProcessors({ env: {}, exporter: spans });
  const loggerProvider = exportLoggerProvider({ env: {}, exporter: records });
  const meterProvider = exportMeterProvider({ env: {}, exporter: kept });
  if (loggerProvider === undefined || meterProvider === undefined) throw new Error("no provider");
  started = startNodeContext({ serviceName: "drops", env: {}, spanProcessors, loggerProvider, meterProvider });
  return async () => {
    await (metrics.getMeterProvider() as unknown as { forceFlush(): Promise<void> }).forceFlush();
    const last = kept.getMetrics().at(-1);
    const points = (last?.scopeMetrics ?? []).flatMap((scope) => scope.metrics).flatMap((metric) => metric.dataPoints.map((point) => ({ name: metric.descriptor.name, point })));
    return Object.fromEntries(
      points.filter(({ name }) => name === SPANS || name === LOGS).map(({ name, point }) => [`${name} ${String(point.attributes["error.type"] ?? "ok")}`, point.value as number]),
    );
  };
};

describe("the metrics of the batch processors", () => {
  it("count each span and each log record that a full queue drops", async () => {
    const counts = start(new InMemorySpanExporter(), new InMemoryLogRecordExporter());
    // The loop is synchronous, so the first export does not end before it: the queue fills, and the last 10 records do not fit.
    const tracer = trace.getTracer("drops");
    const logger = logs.getLogger("drops");
    for (let i = 0; i < HELD + 10; i++) {
      tracer.startSpan("work").end();
      logger.emit({ body: "work" });
    }
    expect(await counts()).toEqual({ [`${SPANS} queue_full`]: 10, [`${LOGS} queue_full`]: 10 });
  });

  it("count each record of a failed export with the name of its error, and give nothing for a good export", async () => {
    const counts = start(exporterThatFails(new InMemorySpanExporter()), new InMemoryLogRecordExporter());
    for (let i = 0; i < 3; i++) trace.getTracer("drops").startSpan("work").end();
    logs.getLogger("drops").emit({ body: "work" });
    await (trace.getTracerProvider() as unknown as { getDelegate(): { forceFlush(): Promise<void> } }).getDelegate().forceFlush().catch(() => undefined);
    await (logs.getLoggerProvider() as unknown as { forceFlush(): Promise<void> }).forceFlush();
    expect(await counts()).toEqual({ [`${SPANS} RangeError`]: 3 });
  });
});
