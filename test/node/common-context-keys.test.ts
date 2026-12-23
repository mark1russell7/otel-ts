/**
 * The common context keys (docs/CONTEXT-DESIGN.md, sections 3 and 4): `enduser.id`, `session.id`, `request.id`,
 * `record.id`, `otel_ts.workspace.id` and `client.address` are always defined, and the starts of the entries `/node` and `/node/context` copy them to each span and
 * each log record. A metric gets none of them.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { context, logs, metrics, trace, type Span } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { InMemoryLogRecordExporter, LoggerProvider, SimpleLogRecordProcessor, type ReadableLogRecord } from "@opentelemetry/sdk-logs";
import { AggregationTemporality, InMemoryMetricExporter } from "@opentelemetry/sdk-metrics";
import { InMemorySpanExporter, SimpleSpanProcessor, type ReadableSpan, type SpanProcessor } from "@opentelemetry/sdk-trace";
import { ATTR_CLIENT_ADDRESS } from "@opentelemetry/semantic-conventions";
import { ATTR_ENDUSER_ID, ATTR_SESSION_ID } from "@opentelemetry/semantic-conventions/incubating";
import {
  COMMON_CONTEXT_KEY_SPECS,
  COMMON_CONTEXT_KEYS,
  contextKeyRule,
  contextValue,
  defineContextKeys,
  extendContextKeys,
  withContext,
} from "../../src/context.js";
import { createContextSpanProcessor } from "../../src/context-processors.js";
import { diagnostics } from "../../src/log.js";
import { startNodeContext } from "../../src/node-context.js";
import { exportMeterProvider } from "../../src/node-export.js";
import { startNodeTelemetry } from "../../src/node.js";

/** The value of each common key in the tests */
const IDS = { "enduser.id": "u-1", "session.id": "s-1", "request.id": "r-1", "record.id": "n-1", "otel_ts.workspace.id": "w-1", "client.address": "192.0.2.1" } as const;

/** These exporters keep their records at the stop: the in-memory exporters of the SDK clear them */
class KeptSpanExporter extends InMemorySpanExporter {
  override shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
class KeptLogRecordExporter extends InMemoryLogRecordExporter {
  override shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

let stop: (() => Promise<void>) | undefined;

afterEach(async () => {
  await stop?.();
  stop = undefined;
});

/** A context manager for the tests of a describe with no start; the starts register their own */
function withContextManager(): void {
  beforeAll(() => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  });
  afterAll(() => {
    context.disable();
  });
}

/** The common keys in the attributes of a record */
const commonKeys = (attributes: Readonly<Record<string, unknown>>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(attributes).filter(([key]) => key in COMMON_CONTEXT_KEY_SPECS));

/** A logger provider factory with an in-memory exporter, for the option `loggerProvider` */
const keptLogs = (exporter: InMemoryLogRecordExporter) => () => new LoggerProvider({ processors: [new SimpleLogRecordProcessor({ exporter })] });

/** One span and one log record in a nested async hop (await, then setTimeout) inside withContext; gives the span */
async function emitInside(): Promise<Span> {
  return COMMON_CONTEXT_KEYS.with(IDS, () =>
    trace.getTracer("common-keys").startActiveSpan("work", async (span) => {
      await null;
      await new Promise<void>((resolve) =>
        setTimeout(() => {
          logs.getLogger("common-keys").emit({ body: "inside" });
          diagnostics("common-keys-library").info("a diagnostic");
          trace.getTracer("common-keys").startSpan("child").end();
          resolve();
        }, 1),
      );
      span.end();
      return span;
    }),
  );
}

describe("COMMON_CONTEXT_KEYS", () => {
  withContextManager();

  it("names the six common keys, each of high cardinality and on internal calls only, with the names of the semantic conventions", () => {
    expect([...COMMON_CONTEXT_KEYS.rules.keys()]).toEqual(["enduser.id", "session.id", "request.id", "record.id", "otel_ts.workspace.id", "client.address"]);
    expect(COMMON_CONTEXT_KEYS.rules.has(ATTR_ENDUSER_ID)).toBe(true);
    expect(COMMON_CONTEXT_KEYS.rules.has(ATTR_SESSION_ID)).toBe(true);
    expect(COMMON_CONTEXT_KEYS.rules.has(ATTR_CLIENT_ADDRESS)).toBe(true);
    for (const rule of COMMON_CONTEXT_KEYS.rules.values()) {
      expect(rule).toEqual({ key: rule.key, cardinality: "high", propagate: "internal", maxLength: 256 });
      // always defined: no call of defineContextKeys
      expect(contextKeyRule(rule.key)).toEqual(rule);
    }
  });

  it("sets each common key with withContext, and refuses an unknown key", () => {
    const seen = withContext(IDS, () => Object.keys(IDS).map((key) => contextValue(key)));
    expect(seen).toEqual(Object.values(IDS));
    expect(COMMON_CONTEXT_KEYS.with({ "record.id": "n-2" }, () => COMMON_CONTEXT_KEYS.get("record.id"))).toBe("n-2");
    expect(() => withContext({ "enduser.idd": "u-1" }, () => undefined)).toThrow(/"enduser.idd" is not defined/);
  });

  it("refuses a common key with other rules", () => {
    expect(() => defineContextKeys({ "enduser.id": { cardinality: "low", propagate: "internal" } })).toThrow(/"enduser.id" is defined already/);
  });
});

describe("extendContextKeys", () => {
  withContextManager();

  it("adds the keys of a program part to the common keys, with typed calls", () => {
    const keys = extendContextKeys(COMMON_CONTEXT_KEYS, { "x1.tenant.id": { cardinality: "low", propagate: "internal" } });
    expect([...keys.rules.keys()]).toEqual(["enduser.id", "session.id", "request.id", "record.id", "otel_ts.workspace.id", "client.address", "x1.tenant.id"]);
    expect(keys.with({ "enduser.id": "u-3", "x1.tenant.id": "acme" }, () => [keys.get("enduser.id"), keys.get("x1.tenant.id")])).toEqual(["u-3", "acme"]);
  });

  it("refuses a key that the set has already, also with the same rules, and defines no key of the refused set", () => {
    expect(() =>
      extendContextKeys(COMMON_CONTEXT_KEYS, {
        "x2.fresh": { cardinality: "low", propagate: "internal" },
        "request.id": { cardinality: "high", propagate: "internal" },
      }),
    ).toThrow(/"request.id" is in the set already/);
    expect(contextKeyRule("x2.fresh")).toBeUndefined();
  });
});

describe("startNodeContext and the common keys", () => {
  it("copies each common key to the spans and the log records, after an await and a timer, with the trace of the active span", async () => {
    const spans = new KeptSpanExporter();
    const records = new KeptLogRecordExporter();
    const started = startNodeContext({ env: {}, spanProcessors: [new SimpleSpanProcessor({ exporter: spans })], loggerProvider: keptLogs(records) });
    stop = () => started.shutdown();

    const span = await emitInside();
    logs.getLogger("common-keys").emit({ body: "outside" });
    await started.shutdown();

    const byName = new Map(spans.getFinishedSpans().map((one: ReadableSpan) => [one.name, one]));
    expect(commonKeys(byName.get("work")!.attributes)).toEqual(IDS);
    expect(commonKeys(byName.get("child")!.attributes)).toEqual(IDS);
    const byBody = new Map(records.getFinishedLogRecords().map((one: ReadableLogRecord) => [one.body, one]));
    for (const body of ["inside", "a diagnostic"]) {
      const record = byBody.get(body)!;
      expect(commonKeys(record.attributes), body).toEqual(IDS);
      expect(record.spanContext?.traceId, body).toBe(span.spanContext().traceId);
      expect(record.spanContext?.spanId, body).toBe(span.spanContext().spanId);
    }
    expect(commonKeys(byBody.get("outside")!.attributes)).toEqual({});
  });

  it("keeps an attribute that the caller set", async () => {
    const records = new KeptLogRecordExporter();
    const started = startNodeContext({ env: {}, loggerProvider: keptLogs(records) });
    stop = () => started.shutdown();

    withContext(IDS, () => logs.getLogger("common-keys").emit({ body: "own", attributes: { "record.id": "set by the caller" } }));
    await started.shutdown();

    expect(records.getFinishedLogRecords()[0]?.attributes).toEqual({ ...IDS, "record.id": "set by the caller" });
  });

  it("gives a metric recorded inside withContext no common key", async () => {
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const meterProvider = exportMeterProvider({ env: {}, exporter });
    const started = startNodeContext({ env: {}, ...(meterProvider ? { meterProvider } : {}) });
    stop = () => started.shutdown();

    await withContext(IDS, async () => {
      await null;
      // A key of the context that the code also gives as a metric attribute: the view removes it
      metrics.getMeter("common-keys").createCounter("common.work").add(1, { ...IDS, route: "/a" });
    });
    await started.shutdown();

    const point = exporter
      .getMetrics()
      .flatMap((resource) => resource.scopeMetrics.flatMap((scope) => scope.metrics))
      .find((metric) => metric.descriptor.name === "common.work")?.dataPoints[0];
    expect(point?.attributes).toEqual({ route: "/a" });
  });

  it("installs nothing with contextAttributes false", async () => {
    const spans = new KeptSpanExporter();
    const records = new KeptLogRecordExporter();
    const started = startNodeContext({
      env: {},
      contextAttributes: false,
      spanProcessors: [new SimpleSpanProcessor({ exporter: spans })],
      loggerProvider: keptLogs(records),
    });
    stop = () => started.shutdown();

    await emitInside();
    await started.shutdown();

    expect(spans.getFinishedSpans().map((one) => commonKeys(one.attributes))).toEqual([{}, {}]);
    expect(records.getFinishedLogRecords().map((one) => commonKeys(one.attributes))).toEqual([{}, {}]);
  });

  it("installs one context processor when the processors of the program have one", async () => {
    const seen: string[] = [];
    const spans = new KeptSpanExporter();
    const own = createContextSpanProcessor();
    // The spread copies the mark of the context processor, so the start adds no processor of its own
    const counted: SpanProcessor = {
      ...own,
      onStart(span, from) {
        seen.push("own");
        own.onStart(span, from);
      },
    };
    const started = startNodeContext({ env: {}, spanProcessors: [counted, new SimpleSpanProcessor({ exporter: spans })] });
    stop = () => started.shutdown();

    withContext(IDS, () => trace.getTracer("common-keys").startSpan("one").end());
    await started.shutdown();

    expect(seen).toEqual(["own"]);
    expect(commonKeys(spans.getFinishedSpans()[0]!.attributes)).toEqual(IDS);
  });
});

describe("startNodeTelemetry and the common keys", () => {
  it("copies each common key to the spans and the log records with export on", async () => {
    const spans = new KeptSpanExporter();
    const records = new KeptLogRecordExporter();
    const telemetry = startNodeTelemetry({ enabled: true, env: {}, traceExporter: spans, logExporter: records, stopOnSignals: false });
    stop = () => telemetry.shutdown();

    const span = await emitInside();
    await telemetry.shutdown();

    expect(spans.getFinishedSpans().map((one) => commonKeys(one.attributes))).toEqual([IDS, IDS]);
    const inside = records.getFinishedLogRecords().find((one) => one.body === "inside");
    expect(commonKeys(inside!.attributes)).toEqual(IDS);
    expect(inside!.spanContext?.spanId).toBe(span.spanContext().spanId);
  });

  it("installs nothing with contextAttributes false, with export on", async () => {
    const spans = new KeptSpanExporter();
    const records = new KeptLogRecordExporter();
    const telemetry = startNodeTelemetry({ enabled: true, env: {}, traceExporter: spans, logExporter: records, stopOnSignals: false, contextAttributes: false });
    stop = () => telemetry.shutdown();

    await emitInside();
    await telemetry.shutdown();

    expect(spans.getFinishedSpans().map((one) => commonKeys(one.attributes))).toEqual([{}, {}]);
    expect(records.getFinishedLogRecords().map((one) => commonKeys(one.attributes))).toEqual([{}, {}]);
  });
});
