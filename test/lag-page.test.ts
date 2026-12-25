/**
 * The page start of `init()` starts the monitors of `@mark1russell7/lag`: the lag of the main thread, the long
 * animation frames, the vitals INP, LCP and CLS, and the changes of the page lifecycle. Their metrics go to the meter
 * provider of the instance, which exports them over OTLP.
 *
 * Each series has the route of the page in `url.template`, with a value of a closed set. No series has an id
 * attribute: an id makes one series for each session or page view.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { context, propagation, trace, type Attributes } from "@opentelemetry/api";
import type { MeterProvider } from "@opentelemetry/sdk-metrics";
import { seedOf } from "@mark1russell7/rigor-generators";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { init, type OtelTsInstance } from "../src/index.js";
import { PAGE_LAG_STARTS, ROUTE_OTHER, routeReader } from "../src/page-lag.js";
import { resetVisibility, setVisibility } from "./support/page.js";

/** The meter provider that the mock of `setupMetrics()` gives to `init()` */
const sdk = vi.hoisted(() => ({ meterProvider: undefined as MeterProvider | undefined }));

// The metrics of the instance go to the capture, so the test reads each series and its attributes
vi.mock("../src/metrics.js", () => ({ setupMetrics: () => sdk.meterProvider }));
vi.mock("../src/faro.js", () => ({ setupFaro: vi.fn() }));

/** A performance entry, as a `PerformanceObserver` gives it */
type Entry = { readonly entryType: string; readonly name: string; readonly startTime: number; readonly duration: number } & Record<string, unknown>;

/** The entry types of a Chromium page that the monitors observe */
const SUPPORTED = ["long-animation-frame", "event", "first-input", "layout-shift", "paint", "largest-contentful-paint"];

/** A `PerformanceObserver` that gets its entries from the test */
class FakePerformanceObserver {
  static readonly supportedEntryTypes: readonly string[] = SUPPORTED;
  static readonly observers = new Set<FakePerformanceObserver>();

  /** This function gives each entry to the observers of its type. */
  static deliver(...entries: readonly Entry[]): void {
    for (const entry of entries) {
      for (const observer of [...FakePerformanceObserver.observers]) {
        if (observer.type === entry.entryType) observer.callback(entryList([entry]), observer);
      }
    }
  }

  /** The entry types that the observers observe */
  static observed(): string[] {
    return [...FakePerformanceObserver.observers].map((observer) => observer.type);
  }

  type = "";

  constructor(private readonly callback: (list: ReturnType<typeof entryList>, observer: FakePerformanceObserver) => void) {}

  observe(options: { type: string }): void {
    this.type = options.type;
    FakePerformanceObserver.observers.add(this);
  }

  disconnect(): void {
    FakePerformanceObserver.observers.delete(this);
  }

  takeRecords(): Entry[] {
    return [];
  }
}

/** The list of entries of one delivery */
function entryList(entries: readonly Entry[]) {
  return {
    getEntries: () => [...entries],
    getEntriesByType: (type: string) => entries.filter((entry) => entry.entryType === type),
    getEntriesByName: (name: string) => entries.filter((entry) => entry.name === name),
  };
}

/** One data point of a metric of the meter `lag` */
interface LagPoint {
  readonly name: string;
  readonly attributes: Attributes;
}

/** An attribute that holds an id, for example `session.id`, `page.id` or `lag.page_view.id` */
const isIdKey = (key: string): boolean => /(^|[._])id$/i.test(key);

/** The series that the acceptance names: main-thread lag, long frames, INP, LCP, CLS and the page lifecycle */
const LAG_SERIES = [
  "lag.drift.delay",
  "lag.loaf.blocking",
  "lag.web_vital.inp",
  "lag.web_vital.lcp",
  "lag.web_vital.cls",
  "lag.lifecycle.transitions",
];

let otel: OtelTsInstance | undefined;

afterEach(async () => {
  await otel?.shutdown();
  otel = undefined;
  setVisibility("visible");
  resetVisibility();
  history.replaceState(null, "", "/");
  FakePerformanceObserver.observers.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  trace.disable();
  context.disable();
  propagation.disable();
});

/** A capture of the telemetry, and its meter provider as the meter provider of the next `init()` */
function capture() {
  const telemetry = captureTelemetry();
  sdk.meterProvider = telemetry.meterProvider;
  vi.stubGlobal("PerformanceObserver", FakePerformanceObserver);
  const points: LagPoint[] = [];
  /** This function adds the points of the meter `lag` after the last collection. The reader collects deltas. */
  const collect = async (): Promise<readonly LagPoint[]> => {
    const { resourceMetrics } = await telemetry.metricReader.collect();
    for (const scope of resourceMetrics.scopeMetrics) {
      if (scope.scope.name !== "lag") continue;
      for (const metric of scope.metrics) {
        for (const point of metric.dataPoints) points.push({ name: metric.descriptor.name, attributes: point.attributes });
      }
    }
    return points;
  };
  /** This function gives the points of the counter of the starts, as pairs of the attributes and the value. */
  const starts = async (): Promise<unknown[]> => {
    const { resourceMetrics } = await telemetry.metricReader.collect();
    const metrics = resourceMetrics.scopeMetrics.flatMap((scope) => scope.metrics).filter((metric) => metric.descriptor.name === PAGE_LAG_STARTS);
    return metrics.flatMap((metric) => metric.dataPoints.map((point) => [point.attributes, point.value]));
  };
  return { collect, starts };
}

describe("the monitors of lag in the page start", () => {
  it("export each series with the route of the page in url.template and with no id attribute", async () => {
    const { collect } = capture();
    history.replaceState(null, "", "/checkout");
    // The option of the routes: the closed set of the values of url.template
    otel = init({ tracing: false, logs: false, faro: false, lagMonitors: { routes: ["/", "/checkout"] } });

    // The monitors load after init() returns: the page start does not wait for their code
    await vi.waitFor(() => expect(FakePerformanceObserver.observed()).toContain("long-animation-frame"), { timeout: 10_000 });

    FakePerformanceObserver.deliver(
      { entryType: "long-animation-frame", name: "long-animation-frame", startTime: 50, duration: 120, blockingDuration: 70, renderStart: 0, scripts: [] },
      { entryType: "paint", name: "first-contentful-paint", startTime: 90, duration: 0 },
      { entryType: "largest-contentful-paint", name: "", startTime: 140, duration: 0 },
      { entryType: "layout-shift", name: "", startTime: 160, duration: 0, value: 0.2, hadRecentInput: false, sources: [] },
      { entryType: "event", name: "pointerdown", startTime: 200, duration: 180, processingStart: 210, processingEnd: 330, interactionId: 7 },
    );

    // DriftLag records the lag of the main thread after its first window of timer steps
    await vi.waitFor(
      async () => expect((await collect()).map((point) => point.name)).toContain("lag.drift.delay"),
      { timeout: 15_000, interval: 100 },
    );

    // A hidden page is a lifecycle change, and it ends the values of the vitals of the view
    setVisibility("hidden");
    await otel.forceFlush();
    const points = await collect();

    const names = new Set(points.map((point) => point.name));
    for (const name of LAG_SERIES) expect([...names], name).toContain(name);
    for (const point of points) {
      expect(point.attributes["url.template"], point.name).toBe("/checkout");
      expect(Object.keys(point.attributes).filter(isIdKey), point.name).toEqual([]);
    }
  }, 40_000);

  it("start with no option in a page", async () => {
    capture();
    otel = init({ tracing: false, logs: false, faro: false });

    await vi.waitFor(() => expect(FakePerformanceObserver.observed()).toContain("long-animation-frame"), { timeout: 10_000 });
    expect(FakePerformanceObserver.observed()).toEqual(expect.arrayContaining(["event", "layout-shift", "largest-contentful-paint"]));
  }, 20_000);

  it.each([
    [undefined, "phone", "full"],
    ["full", "phone", "full"],
    ["phone", "desktop", "phone"],
    ["auto", "phone", "phone"],
    ["auto", "desktop", "full"],
  ] as const)("with the profile %s on a %s, start the monitors of the profile %s and count the start", async (profile, device, expected) => {
    const { starts } = capture();
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(device === "phone" ? "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" : "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0");
    const frames = vi.spyOn(globalThis, "requestAnimationFrame");
    otel = init({ tracing: false, logs: false, faro: false, lagMonitors: { routes: ["/"], profile } });

    // The start counts after each monitor started, also the monitor that asks for a callback in each frame
    let points: unknown[] = [];
    await vi.waitFor(async () => {
      points = await starts();
      expect(points).not.toEqual([]);
    }, { timeout: 10_000 });
    expect(points).toEqual([[{ "otel_ts.page.lag.profile": expected, "url.template": "/" }, 1]]);
    expect(frames.mock.calls.length > 0).toBe(expected === "full");
    expect(FakePerformanceObserver.observed()).toEqual(expect.arrayContaining(["long-animation-frame", "event", "layout-shift"]));
  }, 20_000);

  it("give _OTHER to a route that is not in the closed set", async () => {
    const { collect } = capture();
    history.replaceState(null, "", "/orders/8812");
    otel = init({ tracing: false, logs: false, faro: false, lagMonitors: { routes: ["/", "/orders"] } });
    await vi.waitFor(() => expect(FakePerformanceObserver.observed()).toContain("long-animation-frame"), { timeout: 10_000 });

    FakePerformanceObserver.deliver({ entryType: "long-animation-frame", name: "long-animation-frame", startTime: 50, duration: 120, blockingDuration: 70, renderStart: 0, scripts: [] });
    const points = (await collect()).filter((point) => point.name === "lag.loaf.blocking");

    expect(points).not.toEqual([]);
    for (const point of points) expect(point.attributes["url.template"]).toBe(ROUTE_OTHER);
  }, 20_000);

  it("start no monitor with lagMonitors false", async () => {
    const { collect } = capture();
    otel = init({ tracing: false, logs: false, faro: false, lagMonitors: false });
    // The code of the monitors is in the module cache after this import, so a start would come before the timer
    await import("../src/page-lag.js");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(FakePerformanceObserver.observed()).toEqual([]);
    expect(await collect()).toEqual([]);
  });

  it("stop the monitors at shutdown()", async () => {
    capture();
    otel = init({ tracing: false, logs: false, faro: false });
    await vi.waitFor(() => expect(FakePerformanceObserver.observed()).toContain("long-animation-frame"), { timeout: 10_000 });

    await otel.shutdown();
    expect(FakePerformanceObserver.observed()).toEqual([]);
  }, 20_000);

  it("start no monitor when shutdown() comes before their code loads", async () => {
    capture();
    otel = init({ tracing: false, logs: false, faro: false });
    await otel.shutdown();
    await import("../src/page-lag.js");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(FakePerformanceObserver.observed()).toEqual([]);
  });
});

describe("the route of the page", () => {
  it("is a value of the closed set, else _OTHER", () => {
    const path = fc.oneof(fc.constantFrom("/", "/checkout", "/users/:id"), fc.webPath(), fc.string());
    fc.assert(
      fc.property(fc.uniqueArray(path, { maxLength: 5 }), path, (routes, current) => {
        const route = routeReader({ routes, route: () => current })();
        expect(route).toBe(routes.includes(current) ? current : ROUTE_OTHER);
      }),
      { seed: seedOf("otel-ts page lag: the route is a value of the closed set"), numRuns: 200 },
    );
  });

  it("is _OTHER when the reader gives no route or throws", () => {
    expect(routeReader({ routes: ["/"], route: () => undefined })()).toBe(ROUTE_OTHER);
    expect(routeReader({ routes: ["/"], route: () => { throw new Error("no router"); } })()).toBe(ROUTE_OTHER);
  });

  it("is the path of the page by default", () => {
    history.replaceState(null, "", "/checkout");
    expect(routeReader({ routes: ["/checkout"] })()).toBe("/checkout");
    expect(routeReader({})()).toBe(ROUTE_OTHER);
  });
});
