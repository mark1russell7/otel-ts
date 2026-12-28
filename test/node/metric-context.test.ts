/**
 * The gate of the attributes of a metric point (docs/CONTEXT-DESIGN.md, section 4): each start of otel-ts gives a point
 * the `service.version` of its resource and the context keys of low cardinality, and no key of high cardinality.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { context, metrics, ROOT_CONTEXT, type Attributes } from "@opentelemetry/api";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { AggregationTemporality, InMemoryMetricExporter, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { COMMON_CONTEXT_KEY_SPECS, contextWith, defineContextKeys, withContext } from "../../src/context.js";
import { HIGH_CARDINALITY_ATTRIBUTES, highCardinalityKeysOf, isHighCardinalityKey } from "../../src/metric-keys.js";
import { createContextAttributesProcessor, serviceVersionOf } from "../../src/context-processors.js";
import { startNodeContext } from "../../src/node-context.js";
import { exportMeterProvider } from "../../src/node-export.js";
import { nodeServiceVersion } from "../../src/node-service-version.js";
import { startNodeTelemetry } from "../../src/node.js";

defineContextKeys({
  "m.tenant": { cardinality: "low", propagate: "internal" },
  "m.flag": { cardinality: "low", propagate: "none" },
  "m.user": { cardinality: "high", propagate: "internal" },
});

const IDS = { "enduser.id": "u-1", "session.id": "s-1", "request.id": "r-1", "record.id": "n-1", "m.user": "u-1" } as const;
const LOW = { "m.tenant": "acme", "m.flag": "on" } as const;
const VERSION = { "service.version": "1.2.3" } as const;

/** The exporter keeps its points at the stop */
class KeptMetricExporter extends InMemoryMetricExporter {
  constructor() {
    super(AggregationTemporality.CUMULATIVE);
  }
  override shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
});

/** A start of otel-ts that exports its points to `exporter` */
type Start = (exporter: KeptMetricExporter, contextAttributes?: boolean) => { shutdown(): Promise<void> };
const STARTS: ReadonlyArray<readonly [string, Start]> = [
  [
    "startNodeContext with exportMeterProvider",
    (exporter, contextAttributes = true) => {
      const meterProvider = exportMeterProvider({ env: {}, exporter, contextAttributes });
      return startNodeContext({ env: {}, resourceAttributes: VERSION, contextAttributes, ...(meterProvider ? { meterProvider } : {}) });
    },
  ],
  [
    "startNodeTelemetry with export on",
    (exporter, contextAttributes = true) =>
      startNodeTelemetry({
        enabled: true,
        env: { OTEL_TRACES_EXPORTER: "none", OTEL_LOGS_EXPORTER: "none" },
        stopOnSignals: false,
        resourceAttributes: VERSION,
        contextAttributes,
        metricReaders: [new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000 })],
      }),
  ],
];

/** The attributes of each point of the metric `name` in the last export */
const pointsOf = (exporter: InMemoryMetricExporter, name: string): Attributes[] =>
  exporter
    .getMetrics()
    .slice(-1)
    .flatMap((exported) => exported.scopeMetrics.flatMap((scope) => scope.metrics))
    .filter((metric) => metric.descriptor.name === name)
    .flatMap((metric) => metric.dataPoints.map((point) => point.attributes));

describe.each(STARTS)("the metric points of %s", (_name, start) => {
  it("carry service.version and the low context keys, after an await, and no high key", async () => {
    const exporter = new KeptMetricExporter();
    const started = start(exporter);
    stop = () => started.shutdown();
    const counter = metrics.getMeter("metric-context").createCounter("metric.work");

    await withContext({ ...IDS, ...LOW }, async () => {
      await null;
      // The code gives the ids too: the view removes them
      counter.add(1, { ...IDS, "client.address": "192.0.2.7", route: "/a" });
    });
    // Another person, the same series
    await withContext({ ...IDS, "enduser.id": "u-2", ...LOW }, async () => counter.add(1, { route: "/a" }));
    await started.shutdown();

    expect(pointsOf(exporter, "metric.work")).toEqual([{ route: "/a", ...LOW, ...VERSION }]);
  });

  it("carry no attribute of a client, a request or a person, also when the caller sets it", async () => {
    const exporter = new KeptMetricExporter();
    const started = start(exporter);
    stop = () => started.shutdown();
    const own = Object.fromEntries(HIGH_CARDINALITY_ATTRIBUTES.map((key, index) => [key, `v-${index}`]));
    const counter = metrics.getMeter("metric-context").createCounter("metric.request");
    counter.add(1, { ...own, "http.request.method": "GET", "http.route": "/a/:id", "url.path": "/a" });
    counter.add(1, { ...own, "client.address": "192.0.2.8", "url.full": "https://example.com/a?id=2", "http.request.method": "GET", "http.route": "/a/:id", "url.path": "/a" });
    await started.shutdown();
    expect(pointsOf(exporter, "metric.request")).toEqual([{ "http.request.method": "GET", "http.route": "/a/:id", "url.path": "/a", ...VERSION }]);
  });

  it("keep an attribute that the caller set", async () => {
    const exporter = new KeptMetricExporter();
    const started = start(exporter);
    stop = () => started.shutdown();
    withContext(LOW, () => metrics.getMeter("metric-context").createCounter("metric.own").add(1, { "m.tenant": "own", "service.version": "own" }));
    await started.shutdown();
    expect(pointsOf(exporter, "metric.own")).toEqual([{ "m.tenant": "own", "m.flag": "on", "service.version": "own" }]);
  });

  it("carry service.version, and no context key, for an instrument that a collection observes", async () => {
    const exporter = new KeptMetricExporter();
    const started = start(exporter);
    stop = () => started.shutdown();
    metrics
      .getMeter("metric-context")
      .createObservableGauge("metric.observed")
      .addCallback((result) => result.observe(1, { "request.id": "r-1" }));
    await started.shutdown();
    expect(pointsOf(exporter, "metric.observed")).toEqual([VERSION]);
  });

  it("carry no context key with contextAttributes false, and still no high key", async () => {
    const exporter = new KeptMetricExporter();
    const started = start(exporter, false);
    stop = () => started.shutdown();
    withContext({ ...IDS, ...LOW }, () => metrics.getMeter("metric-context").createCounter("metric.off").add(1, { ...IDS }));
    await started.shutdown();
    expect(pointsOf(exporter, "metric.off")).toEqual([VERSION]);
  });
});

describe("createContextAttributesProcessor", () => {
  it("removes each common key of high cardinality, from the measurement and from its context", () => {
    const processor = createContextAttributesProcessor();
    for (const [key, spec] of Object.entries(COMMON_CONTEXT_KEY_SPECS)) {
      expect(spec.cardinality, key).toBe("high");
      expect(processor.process({ [key]: "x" }, contextWith({ [key]: "x" }, ROOT_CONTEXT)), key).toEqual({});
    }
  });

  it("reads the context of the measurement, not the active context", () => {
    const processor = createContextAttributesProcessor();
    expect(processor.process({}, contextWith(LOW, ROOT_CONTEXT))).toEqual(LOW);
    expect(processor.process({}, context.active())).toEqual({});
    expect(processor.process({})).toEqual({});
  });
});

describe("nodeServiceVersion", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("gives the version of the options, else of OTEL_RESOURCE_ATTRIBUTES when the detector env is on", () => {
    vi.stubEnv("OTEL_RESOURCE_ATTRIBUTES", "service.version=4.0.0");
    expect(nodeServiceVersion({}, VERSION)).toBe("1.2.3");
    expect(nodeServiceVersion({}, {})).toBe("4.0.0");
    expect(nodeServiceVersion({ OTEL_NODE_RESOURCE_DETECTORS: "host" }, {})).toBeUndefined();
  });
});

describe("serviceVersionOf", () => {
  it("gives the version that wins in a merged resource, or undefined", () => {
    const first = resourceFromAttributes({ "service.version": "1.0.0" });
    expect(serviceVersionOf(first.merge(resourceFromAttributes({ "service.version": "2.0.0" })))).toBe("2.0.0");
    expect(serviceVersionOf(resourceFromAttributes({ "service.name": "a" }))).toBeUndefined();
    expect(serviceVersionOf(resourceFromAttributes({ "service.version": "" }))).toBeUndefined();
  });

  it("does not read a version that is still pending", () => {
    expect(serviceVersionOf(resourceFromAttributes({ "service.version": Promise.resolve("3.0.0") }))).toBeUndefined();
  });
});

describe("isHighCardinalityKey and highCardinalityKeysOf", () => {
  it("name each common key, each defined high key and each listed attribute, and no other key", () => {
    for (const key of [...Object.keys(COMMON_CONTEXT_KEY_SPECS), "m.user", ...HIGH_CARDINALITY_ATTRIBUTES]) expect(isHighCardinalityKey(key), key).toBe(true);
    for (const key of ["m.tenant", "m.flag", "service.version", "rpc.method", "rpc.status_code", "error.type", "url.path", "http.route", "not.defined"]) expect(isHighCardinalityKey(key), key).toBe(false);
  });

  it("name the later names of the common keys, so a point of a later version has no id too", () => {
    expect(highCardinalityKeysOf({ "otel_ts.request.id": "r-1", "otel_ts.record.id": "n-1", "otel_ts.error.record.id": "e-1", "http.route": "/a" })).toEqual([
      "otel_ts.request.id",
      "otel_ts.record.id",
      "otel_ts.error.record.id",
    ]);
  });

  it("give the keys that no point can have, in the order of the attributes", () => {
    expect(highCardinalityKeysOf({ "rpc.method": "a.b", "url.full": "https://example.com/", "m.tenant": "acme", "enduser.id": "u-1" })).toEqual(["url.full", "enduser.id"]);
    expect(highCardinalityKeysOf({ "rpc.method": "a.b", "service.version": "1.2.3" })).toEqual([]);
  });

  it("is the rule of the views: a point keeps no key that the gate names", () => {
    const processor = createContextAttributesProcessor();
    const all = Object.fromEntries([...HIGH_CARDINALITY_ATTRIBUTES, ...Object.keys(COMMON_CONTEXT_KEY_SPECS), "m.user", "m.tenant"].map((key) => [key, "x"]));
    expect(highCardinalityKeysOf(processor.process(all, ROOT_CONTEXT))).toEqual([]);
    expect(processor.process(all, ROOT_CONTEXT)).toEqual({ "m.tenant": "x" });
  });
});
