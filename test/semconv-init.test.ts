/**
 * The samples of `init()` for Weaver: the real providers, processors and instrumentations of a page, with the monitors
 * of lag, and only the network layer replaced. The page does one of each action that makes telemetry.
 *
 * The test pins `semconv/samples/otel-ts-init.json` to the capture. `UPDATE_SEMCONV_SAMPLES=1` writes the file. The
 * pin holds the signals that the page makes in each run. The monitors of lag also send values that depend on time,
 * thus the gate of the names examines each captured signal, also outside the pin.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { context, logs, propagation, trace } from "@opentelemetry/api";
import type { ReadableLogRecord } from "@opentelemetry/sdk-logs";
import type { ResourceMetrics } from "@opentelemetry/sdk-metrics";
import type { ReadableSpan } from "@opentelemetry/sdk-trace";
import { withContext } from "../src/context.js";
import { reportError } from "../src/error-record.js";
import { init, type OtelTsInstance } from "../src/index.js";
import { weaverSamples, type WeaverSample } from "../src/weaver.js";
import { FakeExporter, exportedTo } from "./support/fake-exporter.js";
import { resetVisibility, setVisibility } from "./support/page.js";
import { logsBody, metricsBody, pinnedSamples, shapesOf, tracesBody, unknownNames } from "./support/semconv.js";

vi.mock("@opentelemetry/exporter-trace-otlp-http", async () => {
  const { FakeExporter } = await import("./support/fake-exporter.js");
  return { OTLPTraceExporter: FakeExporter };
});
vi.mock("@opentelemetry/exporter-metrics-otlp-http", async (importOriginal) => {
  const { FakeExporter } = await import("./support/fake-exporter.js");
  return { ...(await importOriginal<typeof import("@opentelemetry/exporter-metrics-otlp-http")>()), OTLPMetricExporter: FakeExporter };
});
vi.mock("@opentelemetry/exporter-logs-otlp-http", async () => {
  const { FakeExporter } = await import("./support/fake-exporter.js");
  return { OTLPLogExporter: FakeExporter };
});

/** A performance entry, as a `PerformanceObserver` gives it */
type Entry = { readonly entryType: string; readonly name: string; readonly startTime: number; readonly duration: number } & Record<string, unknown>;

/** A `PerformanceObserver` that gets its entries from the test */
class FakePerformanceObserver {
  static readonly supportedEntryTypes = ["long-animation-frame", "event", "first-input", "layout-shift", "paint", "largest-contentful-paint", "longtask"];
  static readonly observers = new Set<FakePerformanceObserver>();

  static deliver(entry: Entry): void {
    for (const observer of [...FakePerformanceObserver.observers]) {
      if (!observer.types.includes(entry.entryType)) continue;
      const of = (match: boolean): Entry[] => (match ? [entry] : []);
      observer.callback({ getEntries: () => [entry], getEntriesByType: (type: string) => of(type === entry.entryType), getEntriesByName: (name: string) => of(name === entry.name) }, observer);
    }
  }

  static observed(): string[] {
    return [...FakePerformanceObserver.observers].flatMap((observer) => observer.types);
  }

  types: readonly string[] = [];

  constructor(private readonly callback: (list: unknown, observer: FakePerformanceObserver) => void) {}

  observe(options: { type?: string; entryTypes?: string[] }): void {
    this.types = options.entryTypes ?? [options.type ?? ""];
    FakePerformanceObserver.observers.add(this);
  }

  disconnect(): void {
    FakePerformanceObserver.observers.delete(this);
  }

  takeRecords(): Entry[] {
    return [];
  }
}

/** The timing of the load of the page and of one script, for the instrumentation of the document load */
const NAVIGATION = {
  entryType: "navigation",
  type: "navigate",
  name: "http://localhost:3000/",
  startTime: 0,
  duration: 13,
  fetchStart: 1,
  domainLookupStart: 2,
  domainLookupEnd: 3,
  connectStart: 3,
  secureConnectionStart: 3,
  connectEnd: 4,
  requestStart: 5,
  responseStart: 6,
  responseEnd: 7,
  domInteractive: 8,
  domContentLoadedEventStart: 9,
  domContentLoadedEventEnd: 10,
  domComplete: 11,
  loadEventStart: 12,
  loadEventEnd: 13,
  encodedBodySize: 10,
  decodedBodySize: 20,
};
const RESOURCE = { ...NAVIGATION, entryType: "resource", name: "http://localhost:3000/app.js", initiatorType: "script" };

/** The log events, spans and metrics of the pin. The monitors make each other signal only in some runs. */
const PINNED_EVENTS = new Set(["", "browser.web_vital", "lag.page_view.start", "lag.long_animation_frame", "lag.lifecycle.transition"]);
const PINNED_SPANS = new Set(["documentFetch", "resourceFetch", "documentLoad", "work", "click", "longtask", "GET", "lag.long_animation_frame", "lag.page_view", "lag.page.hidden"]);
const PINNED_METRICS = [
  "lag_lifecycle_transitions",
  "lag_web_vital_inp_histogram",
  "lag_web_vital_cls_histogram",
  "lag_web_vital_lcp_histogram",
  "lag_web_vital_fcp_histogram",
  "lag_web_vital_ttfb_histogram",
  "lag_loaf_blocking_histogram",
  "lag_loaf_duration_histogram",
  "lag_event_duration_histogram",
  "lag_event_input_delay_histogram",
  "lag_event_processing_histogram",
  "lag_event_presentation_delay_histogram",
  "lag_layout_shift_histogram",
];

const pinned = (sample: WeaverSample): boolean => {
  if ("log" in sample) return PINNED_EVENTS.has(sample.log.event_name);
  if ("span" in sample) return PINNED_SPANS.has(sample.span.name);
  return "resource" in sample || PINNED_METRICS.includes(sample.metric.name);
};

let otel: OtelTsInstance | undefined;

afterEach(async () => {
  await otel?.shutdown();
  otel = undefined;
  FakeExporter.instances.length = 0;
  FakePerformanceObserver.observers.clear();
  Reflect.deleteProperty(navigator, "userAgentData");
  document.body.innerHTML = "";
  trace.disable();
  context.disable();
  propagation.disable();
  logs.disable();
  resetVisibility();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

/** This function starts `init()` in a page of Chromium, does each action, and gives the samples of the exports. */
async function capturePage(): Promise<WeaverSample[]> {
  vi.stubGlobal("PerformanceObserver", FakePerformanceObserver);
  vi.stubGlobal("fetch", () => Promise.resolve(new Response("ok")));
  // The requests of XMLHttpRequest get an answer with no network
  const happy = (window as unknown as { happyDOM: { settings: { fetch: { interceptor: unknown } } } }).happyDOM;
  happy.settings.fetch.interceptor = { beforeAsyncRequest: ({ window }: { window: { Response: typeof Response } }) => Promise.resolve(new window.Response("ok")) };
  Object.defineProperty(navigator, "userAgentData", {
    configurable: true,
    value: { brands: [{ brand: "Chromium", version: "140" }], mobile: false, platform: "Linux" },
  });
  const real = performance.getEntriesByType.bind(performance);
  vi.spyOn(performance, "getEntriesByType").mockImplementation(((type: string) =>
    type === "navigation" ? [NAVIGATION] : type === "resource" ? [RESOURCE] : real(type)) as typeof performance.getEntriesByType);

  otel = init({ serviceName: "web", serviceVersion: "1.0.0", lagMonitors: { routes: ["/"] } });
  await vi.waitFor(() => expect(FakePerformanceObserver.observed()).toContain("long-animation-frame"), { timeout: 10_000 });

  // A span, a log record and an error record of the app, with each common context key
  withContext({ "enduser.id": "u", "request.id": "r", "record.id": "n", "otel_ts.workspace.id": "w", "client.address": "192.0.2.1" }, () => {
    trace.getTracer("app").startSpan("work").end();
    otel!.getLogger("app").emit({ body: "hi" });
    reportError(Object.assign(new Error("boom", { cause: new Error("cause") }), { code: "E_BOOM" }));
  });
  await fetch("http://localhost:3000/api");
  await new Promise<void>((done) => {
    const request = new XMLHttpRequest();
    request.addEventListener("loadend", () => done());
    request.open("GET", "http://localhost:3000/xhr");
    request.send();
  });
  const button = document.createElement("button");
  button.id = "go";
  document.body.append(button);
  button.addEventListener("click", () => {});
  button.click();

  const attribution = { name: "unknown", entryType: "taskattribution", containerType: "window", containerSrc: "", containerId: "", containerName: "" };
  const script = { invoker: "BUTTON.onclick", invokerType: "event-listener", sourceURL: "http://localhost:3000/app.js", duration: 180, startTime: 60 };
  for (const entry of [
    { entryType: "longtask", name: "self", startTime: 10, duration: 90, attribution: [attribution] },
    { entryType: "long-animation-frame", name: "long-animation-frame", startTime: 50, duration: 220, blockingDuration: 170, renderStart: 0, scripts: [script] },
    { entryType: "paint", name: "first-contentful-paint", startTime: 90, duration: 0 },
    { entryType: "largest-contentful-paint", name: "", startTime: 140, duration: 0 },
    { entryType: "layout-shift", name: "", startTime: 160, duration: 0, value: 0.2, hadRecentInput: false, sources: [] },
    { entryType: "event", name: "pointerdown", startTime: 200, duration: 180, processingStart: 210, processingEnd: 330, interactionId: 7 },
  ]) {
    FakePerformanceObserver.deliver(entry);
  }
  // The instrumentations of the document load and of fetch end their spans after a short wait
  await vi.waitFor(async () => {
    await otel!.forceFlush();
    const names = exportedTo<ReadableSpan>("/v1/traces").map((span) => span.name);
    expect(names).toEqual(expect.arrayContaining(["documentLoad", "click", "longtask"]));
    expect(names.filter((name) => name === "GET")).toHaveLength(2);
  }, { timeout: 10_000, interval: 100 });
  // A hidden page ends the values of the vitals of the view. The span of the hidden period ends when the page shows again.
  setVisibility("hidden");
  setVisibility("visible");
  await otel.forceFlush();

  return weaverSamples([
    tracesBody(exportedTo<ReadableSpan>("/v1/traces")),
    logsBody(exportedTo<ReadableLogRecord>("/v1/logs")),
    metricsBody(exportedTo<ResourceMetrics>("/v1/metrics")),
  ]);
}

describe("the samples of init() for Weaver", () => {
  it("have each name in the registry, and are the pinned samples", async () => {
    const samples = await capturePage();

    expect(unknownNames(samples)).toEqual([]);
    const shapes = shapesOf(samples.filter(pinned));
    expect(shapes).toEqual(pinnedSamples("otel-ts-init.json", shapes));
    const names = (kind: (sample: WeaverSample) => string | undefined): string[] => shapes.flatMap((sample) => kind(sample) ?? []);
    // Each path of init() is in the pin
    expect([...new Set(names((sample) => ("span" in sample ? sample.span.name : undefined)))].sort()).toEqual([...PINNED_SPANS].sort());
    expect([...new Set(names((sample) => ("log" in sample ? sample.log.event_name : undefined)))].sort()).toEqual([...PINNED_EVENTS].sort());
    expect(names((sample) => ("metric" in sample ? sample.metric.name : undefined)).sort()).toEqual([...PINNED_METRICS].sort());
    // session.id is on each log record and each span
    for (const sample of shapes) {
      const attributes = "log" in sample ? sample.log.attributes : "span" in sample ? sample.span.attributes : undefined;
      if (attributes) expect(attributes.map((attribute) => attribute.name)).toContain("session.id");
    }
  }, 40_000);
});
