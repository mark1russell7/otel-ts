import { afterEach, describe, expect, it } from "vitest";
import { context, propagation, trace } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import type { OtelTsConfig, OtelTsInstance } from "../src/index.js";
import { init } from "../src/index.js";
import { contextRegistrationOwner } from "../src/context-propagator.js";

// No export, no auto-instrumentation and no Faro
const QUIET: OtelTsConfig = {
  faro: false,
  lagMonitors: false,
  metrics: false,
  logs: false,
  instrumentDocumentLoad: false,
  instrumentFetch: false,
  instrumentXhr: false,
  instrumentUserInteraction: false,
  instrumentLongTask: false,
};

let otel: OtelTsInstance | undefined;

afterEach(async () => {
  await otel?.shutdown();
  otel = undefined;
  trace.disable();
  context.disable();
  propagation.disable();
});

/** A tracer provider of an SDK outside otel-ts, and the spans that it got */
function registerForeignProvider(): InMemorySpanExporter {
  const spans = new InMemorySpanExporter();
  trace.setGlobalTracerProvider(new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter: spans })] }));
  return spans;
}

function namesAfterOneSpan(spans: InMemorySpanExporter): string[] {
  trace.getTracer("t").startSpan("s").end();
  return spans.getFinishedSpans().map((span) => span.name);
}

describe("init() over an SDK outside otel-ts", () => {
  it("throws, and the tracer provider of that SDK stays", () => {
    const spans = registerForeignProvider();

    expect(() => {
      otel = init(QUIET);
    }).toThrow(/registered already by another SDK/);

    expect(namesAfterOneSpan(spans)).toEqual(["s"]);
    expect(contextRegistrationOwner()).toBeUndefined();
  });

  it("starts with tracing off, and its shutdown() leaves the tracer provider of that SDK", async () => {
    const spans = registerForeignProvider();

    otel = init({ ...QUIET, tracing: false });
    await otel.shutdown();

    expect(namesAfterOneSpan(spans)).toEqual(["s"]);
  });
});
