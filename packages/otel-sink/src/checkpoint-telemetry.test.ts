/**
 * The telemetry of the requests of the store to its worker of checkpoints. Each round and each pause gives a span in the
 * span of the caller, a point of the duration and a log record. A round that fails has the kind of its fault. The signals
 * go to the global providers, as in the program of the sink.
 */
import { closeSync, mkdtempSync, openSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@mark1russell7/sqlite";
import { CHECKPOINT_REQUEST_DURATION } from "@mark1russell7/sqlite/otel";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { context, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { afterEach, describe, expect, it } from "vitest";
import { traces } from "./fixtures.test-util.ts";
import { spanRows } from "./otlp.ts";
import { openStore, type Store } from "./store.ts";

/** The name of the file of the store. No signal has it. */
const FILE = "secret-name.db";
const T0 = Date.UTC(2026, 10, 26, 12);
/** A time past the age of each span of a test */
const LATE = T0 + 30 * 24 * 60 * 60_000;

const undo: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  for (const each of undo.splice(0).reverse()) await each();
});

/** This function registers the providers of a capture as the global providers, until the end of the test. */
function globalCapture(): ReturnType<typeof captureTelemetry> {
  const manager = new AsyncLocalStorageContextManager().enable();
  context.setGlobalContextManager(manager);
  const capture = captureTelemetry();
  const unregister = capture.register();
  undo.push(async () => {
    unregister();
    await capture.shutdown();
    context.disable();
    manager.disable();
  });
  return capture;
}

/** This function opens a store with a worker of checkpoints and one span. The timer of the worker does no round in a test. */
async function workerStore(): Promise<{ store: Store; path: string }> {
  const folder = mkdtempSync(join(tmpdir(), "otel-sink-checkpoint-"));
  undo.push(() => {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const path = join(folder, FILE);
  const store = openStore(path, { checkpoints: "worker", checkpointEveryMs: 1_000_000 });
  undo.push(async () => {
    store.close();
    await store.closed;
  });
  await store.checkpointsReady;
  expect(store.checkpointStats().place).toBe("worker");
  store.insert({ spans: spanRows(traces([{ trace: 1, span: 1, startMs: T0, durationMs: 1 }])) });
  return { store, path };
}

/** This function does `work` in an active span with the name `caller`, and gives the id of the span. */
const inCaller = (work: () => Promise<unknown>): Promise<string> =>
  trace.getTracer("test").startActiveSpan("caller", async (span) => {
    try {
      await work();
      return span.spanContext().spanId;
    } finally {
      span.end();
    }
  });

/** This function gives the count of the points of the duration for each set of attributes. */
async function durations(capture: ReturnType<typeof captureTelemetry>): Promise<{ attributes: object; count: number }[]> {
  const { resourceMetrics } = await capture.metricReader.collect();
  return resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === CHECKPOINT_REQUEST_DURATION)
    .flatMap((metric) => metric.dataPoints.map((point) => ({ attributes: { ...point.attributes }, count: (point.value as { count: number }).count })));
}

describe("the telemetry of the worker of checkpoints", () => {
  it("gives the round of a hold a span in the span of the caller, a duration and a log record", async () => {
    const capture = globalCapture();
    const { store } = await workerStore();

    const caller = await inCaller(async () => expect((await store.holdForCheckpoints({ maxMs: 10_000 })).end).toBe("caught-up"));

    const spans = await capture.spans();
    const rounds = spans.filter((span) => span.name === "checkpoint round");
    expect(rounds).toHaveLength(1);
    const [round] = rounds;
    expect(round?.kind).toBe(SpanKind.INTERNAL);
    expect(round?.parentSpanContext?.spanId).toBe(caller);
    expect(round?.status.code).toBe(SpanStatusCode.UNSET);
    expect(round?.attributes).toMatchObject({ "db.system.name": "sqlite", "db.operation.name": "round", "sqlite.checkpoint.files": 1, "sqlite.checkpoint.copied": 1 });
    // The copy of the file is the work of the thread, so a slow copy shows in the trace.
    const files = spans.filter((span) => span.name === "checkpoint round file");
    expect(files.map((span) => span.parentSpanContext?.spanId)).toEqual([round?.spanContext().spanId]);

    expect(await durations(capture)).toEqual([{ attributes: { "db.system.name": "sqlite", "db.operation.name": "round" }, count: 1 }]);
    const records = (await capture.logRecords()).filter((record) => record.body === "checkpoint round");
    expect(records.map((record) => [record.severityText, record.spanContext?.spanId])).toEqual([["INFO", round?.spanContext().spanId]]);
    expect(JSON.stringify([spans.map((span) => [span.name, span.attributes]), records.map((record) => record.attributes)])).not.toContain(FILE);
  });

  it("gives a hold that a reader stops a small count of rounds, not one for each 5 ms", async () => {
    const capture = globalCapture();
    const { store, path } = await workerStore();
    // The reader has a snapshot from before the rows, so no round can copy past it.
    const reader = openDatabase(path, { busyTimeoutMs: 5000 });
    undo.push(() => {
      reader.close();
    });
    reader.exec("BEGIN");
    reader.prepare("SELECT count(*) FROM spans").get();
    store.insert({ spans: spanRows(traces(Array.from({ length: 4000 }, (_, index) => ({ trace: index + 2, span: 1, startMs: T0, durationMs: 1 })))) });

    expect((await store.holdForCheckpoints({ maxMs: 1000 })).end).toBe("limit");

    const rounds = (await capture.spans()).filter((span) => span.name === "checkpoint round");
    // The waits are 5, 10, 20, 40 and 80 ms, then 100 ms each: 15 rounds in 1 second, or fewer on a slow computer.
    expect(rounds.length).toBeGreaterThan(1);
    expect(rounds.length).toBeLessThanOrEqual(15);
  });

  it("gives the pause of a prune step a span in the span of the caller", async () => {
    const capture = globalCapture();
    const { store } = await workerStore();

    const caller = await inCaller(async () => expect((await store.pruneStep(LATE)).pruned.spans.aged).toBe(1));

    const pauses = (await capture.spans()).filter((span) => span.name === "checkpoint pause");
    expect(pauses.map((span) => span.parentSpanContext?.spanId)).toEqual([caller]);
    expect(await durations(capture)).toContainEqual({ attributes: { "db.system.name": "sqlite", "db.operation.name": "pause" }, count: 1 });
  });

  it("gives a round that fails the status ERROR and the kind of its fault on each signal", async () => {
    const capture = globalCapture();
    const { store, path } = await workerStore();
    // After a full copy, the thread reads the first page from the file. A page with no header of SQLite is then a fault.
    expect((await store.holdForCheckpoints({ maxMs: 10_000 })).end).toBe("caught-up");
    await capture.reset();
    const file = openSync(path, "r+");
    try {
      writeSync(file, "this text is not a database file", 0);
    } finally {
      closeSync(file);
    }

    expect((await store.holdForCheckpoints({ maxMs: 10_000 })).end).toBe("fault");

    const [round] = (await capture.spans()).filter((span) => span.name === "checkpoint round");
    expect(round?.status.code).toBe(SpanStatusCode.ERROR);
    expect(round?.attributes).toMatchObject({ "error.type": "not-a-database", "sqlite.checkpoint.fault": 1 });
    expect(await durations(capture)).toContainEqual({ attributes: { "db.system.name": "sqlite", "db.operation.name": "round", "error.type": "not-a-database" }, count: 1 });
    const errors = (await capture.logRecords()).filter((record) => record.severityText === "ERROR");
    expect(errors.map((record) => record.spanContext?.spanId)).toEqual([round?.spanContext().spanId]);
  });
});
