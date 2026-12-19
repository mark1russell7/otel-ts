/**
 * The spans of the statements of the store. A query gets a CLIENT span for each statement, under the span of its
 * request. The writes of an export get no span. Else a sink that sends its own spans to a second sink, which sends its
 * spans back, then makes a new export for each export.
 */
import { startNodeContext } from "@mark1russell7/otel-ts/node/context";
import { captureTelemetry, type TelemetryCapture } from "@mark1russell7/rigor-testkit/otel";
import { SpanKind, trace } from "@opentelemetry/api";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { afterEach, describe, expect, it } from "vitest";
import { traces } from "./fixtures.test-util.ts";
import { spanRows } from "./otlp.ts";
import { services, type ServiceView } from "./query.ts";
import { openStore, type Store } from "./store.ts";

const T0 = Date.UTC(2026, 10, 26, 12);

const stops: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

/** This function starts the context of a Node service with the exporter of a capture, and stops it after the test. */
function capturedContext(): TelemetryCapture {
  const capture = captureTelemetry({ sdk: "external" });
  const context = startNodeContext({ serviceName: "otel-sink", spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })], env: {} });
  stops.push(() => context.shutdown());
  return capture;
}

/** This function opens a store in memory, and closes it after the test. */
function memoryStore(): Store {
  const store = openStore(":memory:");
  stops.push(() => store.close());
  return store;
}

/** A span of a capture. */
type CapturedSpan = Awaited<ReturnType<TelemetryCapture["spans"]>>[number];

/** This function gives the names of the parent of `span`, of the parent of that parent, and so on to the root. */
function ancestors(span: CapturedSpan, all: readonly CapturedSpan[]): string[] {
  const names: string[] = [];
  let parentId = span.parentSpanContext?.spanId;
  while (parentId !== undefined) {
    const parent = all.find((candidate) => candidate.spanContext().spanId === parentId);
    if (parent === undefined) break;
    names.push(parent.name);
    parentId = parent.parentSpanContext?.spanId;
  }
  return names;
}

/** This function starts `work` in an active span with the name `request`, as the server does for each request. */
function inRequest<T>(work: () => T): T {
  return trace.getTracer("test").startActiveSpan("request", (span) => {
    try {
      return work();
    } finally {
      span.end();
    }
  });
}

/** This function writes one span into the store, as the receiver does for an export. */
function writeExport(store: Store): void {
  store.insert({ spans: spanRows(traces([{ trace: 1, span: 1, startMs: T0, durationMs: 5 }])) });
}

/** This function reads the services of the store, a query that prepares its statement at each call. */
function readServices(store: Store): ServiceView[] {
  return services(store.db, { sinceMs: 0, limit: 10 });
}

/** This function checks the one span of the query of the services: a CLIENT span of SQLite under the request. */
function expectQuerySpan(spans: readonly CapturedSpan[]): void {
  const selects = spans.filter((span) => span.name === "SELECT spans");
  expect(selects).toHaveLength(1);
  const [select] = selects;
  if (select === undefined) return;
  expect(select.kind).toBe(SpanKind.CLIENT);
  expect(select.attributes).toMatchObject({
    "db.system.name": "sqlite",
    "db.namespace": "otel-sink",
    "db.operation.name": "SELECT",
    "db.collection.name": "spans",
  });
  expect(ancestors(select, spans)).toEqual(["request"]);
}

describe("the spans of the statements of the store", () => {
  it("gives a CLIENT span to the statement of a query, under the span of the request", async () => {
    const capture = capturedContext();
    const store = memoryStore();
    writeExport(store);

    const found = inRequest(() => readServices(store));

    // The row gives the end of the newest span of the service, and the query still has its one span.
    expect(found.map((row) => [row.service, row.lastMs])).toEqual([["api", T0 + 5]]);
    expectQuerySpan(await capture.spans());
  });

  it("gives a span to a query of a store that opened before the SDK", async () => {
    expect(trace.getTracer("test").startSpan("no SDK").isRecording()).toBe(false);
    const store = memoryStore();
    writeExport(store);
    const capture = capturedContext();

    inRequest(() => readServices(store));

    expectQuerySpan(await capture.spans());
  });

  it("makes no span for the writes of an export, and the next query in the request gets its span", async () => {
    const capture = capturedContext();
    const store = memoryStore();

    inRequest(() => {
      writeExport(store);
      return readServices(store);
    });

    const spans = await capture.spans();
    const sqlite = spans.filter((span) => span.attributes["db.system.name"] === "sqlite").map((span) => span.name);
    expect(sqlite).toEqual(["SELECT spans"]);
    expectQuerySpan(spans);
  });
});
