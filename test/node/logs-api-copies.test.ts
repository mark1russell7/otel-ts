/**
 * The two logs APIs of OpenTelemetry JS (docs/CONTEXT-DESIGN.md, section 4): the logs API of `@opentelemetry/api` and
 * the package `@opentelemetry/api-logs`. Each start of a host gives its logger provider to the two. Thus a log record
 * of each API has the trace id and the span id of the active span, and the context keys of `withContext`.
 *
 * A program can have more than one copy of `@opentelemetry/api-logs`: each dependency can install its own. Each copy
 * reads the same global, so the tests make a second copy and write through it.
 */
import { createRequire } from "node:module";
import { dirname, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { logs, trace, type SpanContext } from "@opentelemetry/api";
import type { LoggerProvider as ApiLogsLoggerProvider } from "@opentelemetry/api-logs";
import type { ReadableLogRecord } from "@opentelemetry/sdk-logs";
import { captureTelemetry, type TelemetryCapture } from "@mark1russell7/rigor-testkit/otel";
import { withContext } from "../../src/context.js";
import { diagnostics } from "../../src/log.js";
import { startNodeContext } from "../../src/node-context.js";
import { exportLoggerProvider, exportSpanProcessors } from "../../src/node-export.js";
import { startNodeTelemetry } from "../../src/node.js";

/** The module of `@opentelemetry/api-logs` */
type ApiLogs = typeof import("@opentelemetry/api-logs");

const API_LOGS = "@opentelemetry/api-logs";

/** The key of the global logger provider of `@opentelemetry/api-logs` */
const API_LOGS_GLOBAL = Symbol.for("io.opentelemetry.js.api.logs");

const load = createRequire(import.meta.url);

/** The folder of the package. Each file of a copy is in it. */
const API_LOGS_FOLDER = dirname(load.resolve(`${API_LOGS}/package.json`)) + sep;

/** The copy that the program loads first, before each start. The capture of the testkit reads the same copy. */
const firstCopy = load(API_LOGS) as ApiLogs;

/**
 * A new copy of `@opentelemetry/api-logs`, as in a program where two dependencies install the package. The copy has
 * its own API object and its own proxy provider.
 */
function newCopy(): ApiLogs {
  for (const file of Object.keys(load.cache)) {
    if (file.startsWith(API_LOGS_FOLDER)) delete load.cache[file];
  }
  return load(API_LOGS) as ApiLogs;
}

/** A start of a host. It sends its spans and its log records to the capture, and it gives its stop. */
type Start = (capture: TelemetryCapture) => () => Promise<void>;

/**
 * The variables of each start: no resource detector. The detector of the host runs a command for the id of the
 * host, and each flush waits for that id. With no detector, a start runs no command and a flush does not wait.
 */
const ENV = { OTEL_NODE_RESOURCE_DETECTORS: "none" };

/** The starts of the hosts: the entry `/node/context` with the providers of `/node/export`, and the SDK of `/node` */
const STARTS: Array<[string, Start]> = [
  [
    "startNodeContext() and the providers of /node/export",
    (capture) => {
      const loggerProvider = exportLoggerProvider({ env: ENV, exporter: capture.logExporter });
      const started = startNodeContext({
        serviceName: "logs-api-test",
        env: ENV,
        spanProcessors: exportSpanProcessors({ env: ENV, exporter: capture.spanExporter }),
        ...(loggerProvider ? { loggerProvider } : {}),
      });
      return () => started.shutdown();
    },
  ],
  [
    "startNodeTelemetry() with export on",
    (capture) => {
      // With no metric reader, the SDK makes an OTLP metric exporter from the variables of the process.
      // The reader of the capture keeps each signal of the test in the process.
      // With resource attributes, the SDK gets the detectors of `ENV`, and not the detectors of the process.
      const telemetry = startNodeTelemetry({
        serviceName: "logs-api-test",
        enabled: true,
        env: ENV,
        resourceAttributes: { "service.namespace": "logs-api-test" },
        traceExporter: capture.spanExporter,
        logExporter: capture.logExporter,
        metricReaders: [capture.metricReader],
        stopOnSignals: false,
      });
      return () => telemetry.shutdown();
    },
  ],
];

let stop: (() => Promise<void>) | undefined;

afterEach(async () => {
  await stop?.();
  stop = undefined;
  // A test that fails leaves no provider for the next test
  firstCopy.logs.disable();
});

/** The context keys of the request of each test */
const KEYS = { "request.id": "r-1", "session.id": "s-1" } as const;

/** Run `emit` in an active span, with the context keys of a request. It gives the ids of the span. */
function inRequest(emit: () => void): SpanContext {
  return withContext(KEYS, () =>
    trace.getTracer("logs-api-test").startActiveSpan("request", (span) => {
      emit();
      span.end();
      return span.spanContext();
    }),
  );
}

/** The facts of a log record that a test compares: its body, its trace context and its context keys */
const facts = (record: ReadableLogRecord): Record<string, unknown> => ({
  body: record.body,
  traceId: record.spanContext?.traceId,
  spanId: record.spanContext?.spanId,
  "request.id": record.attributes["request.id"],
  "session.id": record.attributes["session.id"],
});

describe.each(STARTS)("the log records of a host that starts with %s", (_name, start) => {
  it("have the trace id, the span id and the context keys of the call, through each logs API", async () => {
    const capture = captureTelemetry({ sdk: "external" });
    // A library makes its loggers when its module loads, before the start of the host
    const early = diagnostics("early-library");
    const earlyLogger = logs.getLogger("early-logger");
    stop = start(capture);
    const secondCopy = newCopy();
    expect(secondCopy.logs).not.toBe(firstCopy.logs);

    const ids = inRequest(() => {
      early.info("diagnostics() of /log");
      earlyLogger.emit({ body: "@opentelemetry/api, a logger from before the start" });
      logs.getLogger("host").emit({ body: "@opentelemetry/api" });
      firstCopy.logs.getLogger("library").emit({ body: "@opentelemetry/api-logs" });
      secondCopy.logs.getLogger("library").emit({ body: "@opentelemetry/api-logs, a second copy" });
    });

    const call = { traceId: ids.traceId, spanId: ids.spanId, ...KEYS };
    // Each record is there one time: the two APIs have one provider, not two
    expect((await capture.logRecords()).map(facts)).toEqual([
      { body: "diagnostics() of /log", ...call },
      { body: "@opentelemetry/api, a logger from before the start", ...call },
      { body: "@opentelemetry/api", ...call },
      { body: "@opentelemetry/api-logs", ...call },
      { body: "@opentelemetry/api-logs, a second copy", ...call },
    ]);
    // The span of the call has the same keys, so a query joins each record to its span
    const span = (await capture.spans()).find((candidate) => candidate.name === "request");
    expect(span?.spanContext().spanId).toBe(ids.spanId);
    expect(span?.attributes).toMatchObject(KEYS);
  });

  it("gives one provider object to the two logs APIs, and the stop removes it", async () => {
    stop = start(captureTelemetry({ sdk: "external" }));
    const provider = logs.getLoggerProvider();
    expect(firstCopy.logs.getLoggerProvider()).toBe(provider);
    expect(newCopy().logs.getLoggerProvider()).toBe(provider);

    await stop();
    stop = undefined;
    expect(firstCopy.logs.getLoggerProvider()).not.toBe(provider);
    expect(API_LOGS_GLOBAL in globalThis).toBe(false);
  });

  it("keeps a provider that the program set first in @opentelemetry/api-logs", async () => {
    const own: ApiLogsLoggerProvider = { getLogger: () => firstCopy.createNoopLogger() };
    firstCopy.logs.setGlobalLoggerProvider(own);
    stop = start(captureTelemetry({ sdk: "external" }));
    expect(firstCopy.logs.getLoggerProvider()).toBe(own);
    // The logs API of @opentelemetry/api has the provider of the start
    expect(logs.getLoggerProvider()).not.toBe(own);

    await stop();
    stop = undefined;
    // The stop removes only a provider of the start
    expect(firstCopy.logs.getLoggerProvider()).toBe(own);
  });

  it("writes nothing for a logger that a module took from a copy before the start", async () => {
    const capture = captureTelemetry({ sdk: "external" });
    const copy = newCopy();
    const early = copy.logs.getLogger("early-library");
    stop = start(capture);

    inRequest(() => {
      // The limit of the bridge: the proxy of a copy gets its provider only from a call of that copy
      early.emit({ body: "a logger from before the start" });
      copy.logs.getLogger("early-library").emit({ body: "a logger from after the start" });
    });

    expect((await capture.logRecords()).map((record) => record.body)).toEqual(["a logger from after the start"]);
  });
});

describe("a start with no logger provider", () => {
  it("gives nothing to @opentelemetry/api-logs", async () => {
    const started = startNodeContext({ env: ENV });
    stop = () => started.shutdown();
    expect(API_LOGS_GLOBAL in globalThis).toBe(false);
    // A library of the program can then set its own provider there
    const own: ApiLogsLoggerProvider = { getLogger: () => firstCopy.createNoopLogger() };
    expect(firstCopy.logs.setGlobalLoggerProvider(own)).toBe(own);
  });
});
