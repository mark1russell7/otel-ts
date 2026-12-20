import { afterEach, describe, expect, it } from "vitest";
import { context, propagation, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { AggregationTemporality, InMemoryMetricExporter, MeterProvider, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { contextOwner, OTHER_SDK } from "../../src/context.js";
import { contextRegistrationOwner } from "../../src/context-propagator.js";
import { startNodeContext } from "../../src/node-context.js";
import { startNodeTelemetry } from "../../src/node.js";

/** A start that did not throw, so the next test begins with no registration of otel-ts */
let started: { shutdown(): Promise<void> } | undefined;

afterEach(async () => {
  await started?.shutdown();
  started = undefined;
  trace.disable();
  context.disable();
  propagation.disable();
});

const STARTS = {
  "startNodeContext()": () => startNodeContext({ env: {} }),
  "startNodeTelemetry() with export off": () => startNodeTelemetry({ enabled: false, env: {}, stopOnSignals: false }),
  "startNodeTelemetry() with export on": () =>
    startNodeTelemetry({ enabled: true, env: {}, traceExporter: new InMemorySpanExporter(), stopOnSignals: false }),
};

describe.each(Object.entries(STARTS))("%s over an SDK outside otel-ts", (_name, start) => {
  it("throws, and the tracer provider of that SDK stays", () => {
    const spans = new InMemorySpanExporter();
    trace.setGlobalTracerProvider(new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter: spans })] }));

    expect(() => {
      started = start();
    }).toThrow(/registered already by another SDK/);

    trace.getTracer("t").startSpan("after the refused start").end();
    expect(spans.getFinishedSpans().map((span) => span.name)).toEqual(["after the refused start"]);
    // The refused start holds nothing
    expect(contextRegistrationOwner()).toBeUndefined();
    expect(contextOwner()).toBe(OTHER_SDK);
  });

  it("throws when that SDK registered only a context manager or only a propagator", () => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    expect(() => {
      started = start();
    }).toThrow(/registered already by another SDK/);
    context.disable();

    propagation.setGlobalPropagator(new W3CTraceContextPropagator());
    expect(() => {
      started = start();
    }).toThrow(/registered already by another SDK/);
    expect(propagation.fields()).toEqual(["traceparent", "tracestate"]);
  });

  it("starts after that SDK removed its globals", () => {
    trace.setGlobalTracerProvider(new TracerProvider());
    trace.disable();

    started = start();

    expect(contextRegistrationOwner()).toBeDefined();
  });
});

describe("a start of startNodeTelemetry() that fails in the SDK", () => {
  it("leaves no global of the context, so a next start does not read it as another SDK", async () => {
    // A reader binds to one meter provider only. The SDK throws after it registered the context manager.
    const reader = new PeriodicExportingMetricReader({ exporter: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE) });
    const owner = new MeterProvider({ readers: [reader] });
    const options = { enabled: true, env: {}, traceExporter: new InMemorySpanExporter(), stopOnSignals: false };

    expect(() => {
      started = startNodeTelemetry({ ...options, metricReaders: [reader] });
    }).toThrow(/can not be bound/);
    await owner.shutdown();

    expect(contextOwner()).toBeUndefined();
    started = startNodeTelemetry(options);
    expect(contextRegistrationOwner()).toBe("startNodeTelemetry()");
  });
});
