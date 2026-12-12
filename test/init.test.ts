import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { logs } from "@opentelemetry/api";
import type { Resource } from "@opentelemetry/resources";
import type { OtelTsConfig, OtelTsInstance } from "../src/index.js";
import { init } from "../src/index.js";
import { setupTracing } from "../src/tracing.js";
import { setupMetrics } from "../src/metrics.js";
import { setupLogs } from "../src/logs.js";
import { setupFaro } from "../src/faro.js";
import { SESSION_STORAGE_KEY, SESSION_TTL_MS } from "../src/constants.js";
import { hidePage, resetVisibility, setVisibility, showPage } from "./support/page.js";
import { getPageLifecycle, resetSharedPageLifecycle } from "page-lifecycle-tracker";
import { UUID_V4 } from "./support/uuid.js";
import { StackContextManager } from "@opentelemetry/sdk-trace";
import { AsyncContextManager } from "async-browser-context/opentelemetry";
import { unavailableMessage } from "../src/context-manager.js";

const providers = vi.hoisted(() => {
  const fakeProvider = () => ({
    forceFlush: vi.fn(() => Promise.resolve()),
    shutdown: vi.fn(() => Promise.resolve()),
  });
  // The logger of the diagnostics of init(): it takes each record
  const logger = { emit: vi.fn(), enabled: vi.fn(() => true) };
  return {
    tracer: fakeProvider(),
    meter: fakeProvider(),
    logger: { ...fakeProvider(), getLogger: vi.fn(() => logger), logger },
  };
});

vi.mock("../src/tracing.js", () => ({
  setupTracing: vi.fn(() => providers.tracer),
}));
vi.mock("../src/metrics.js", () => ({
  setupMetrics: vi.fn(() => providers.meter),
}));
vi.mock("../src/logs.js", () => ({
  setupLogs: vi.fn(() => providers.logger),
}));
vi.mock("../src/faro.js", () => ({ setupFaro: vi.fn() }));

const allProviders = Object.values(providers);

let instance: OtelTsInstance | undefined;

function start(config?: OtelTsConfig): OtelTsInstance {
  // The monitors of lag have their own tests (lag-page.test.ts): the fake providers here have no meter
  instance = init({ lagMonitors: false, ...config });
  return instance;
}

/** Shuts down the instance, then starts a new one: init() registers the context one time */
async function restart(config?: OtelTsConfig): Promise<OtelTsInstance> {
  await instance?.shutdown();
  return start(config);
}

afterEach(async () => {
  await instance?.shutdown();
  instance = undefined;
  // The shared lifecycle tracker of the page: each test starts with a new one
  resetSharedPageLifecycle();
  resetVisibility();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  sessionStorage.clear();
});

/** The resource each provider was set up with, from the latest init() */
function resources(): Record<"tracing" | "metrics" | "logs", Resource> {
  return {
    tracing: vi.mocked(setupTracing).mock.lastCall![0],
    metrics: vi.mocked(setupMetrics).mock.lastCall![0],
    logs: vi.mocked(setupLogs).mock.lastCall![0],
  };
}

function instanceId(): unknown {
  return resources().metrics.attributes["service.instance.id"];
}

/**
 * Everything the page has stored: sessionStorage (the only storage the
 * library uses) and cookies. Node 25's own `localStorage`, which has no
 * methods without `--localstorage-file`, hides happy-dom's here.
 */
function storedValues(): string {
  const session = Array.from({ length: sessionStorage.length }, (_, i) =>
    sessionStorage.getItem(sessionStorage.key(i)!),
  );
  return [...session, document.cookie].join("\n");
}

describe("init lifecycle", () => {
  it("exposes forceFlush, which flushes every provider", async () => {
    const otel = start();

    await otel.forceFlush();

    for (const provider of allProviders) {
      expect(provider.forceFlush).toHaveBeenCalledOnce();
      expect(provider.shutdown).not.toHaveBeenCalled();
    }
  });

  it("gives its logger provider to the two logs APIs, and removes it at the shutdown", async () => {
    // A library of the program can log with the package @opentelemetry/api-logs, which has its own global provider
    const apiLogs = createRequire(import.meta.url)("@opentelemetry/api-logs") as typeof import("@opentelemetry/api-logs");
    const otel = start();

    expect(logs.getLoggerProvider()).toBe(providers.logger);
    expect(apiLogs.logs.getLoggerProvider()).toBe(providers.logger);

    await otel.shutdown();

    expect(logs.getLoggerProvider()).not.toBe(providers.logger);
    expect(apiLogs.logs.getLoggerProvider()).not.toBe(providers.logger);
  });

  it("flushes every provider each time the page is hidden", () => {
    start();

    setVisibility("hidden");
    setVisibility("visible");
    setVisibility("hidden");
    setVisibility("visible");
    setVisibility("hidden");

    for (const provider of allProviders) {
      expect(provider.forceFlush).toHaveBeenCalledTimes(3);
    }
  });

  it("keeps providers running when the page is hidden", () => {
    start();

    setVisibility("hidden");
    setVisibility("visible");
    setVisibility("hidden");

    for (const provider of allProviders) {
      expect(provider.shutdown).not.toHaveBeenCalled();
    }
  });

  it("shuts every provider down exactly once when the page is discarded", async () => {
    const otel = start();

    hidePage(false);

    for (const provider of allProviders) {
      expect(provider.shutdown).toHaveBeenCalledOnce();
    }

    hidePage(false);
    await otel.shutdown();

    for (const provider of allProviders) {
      expect(provider.shutdown).toHaveBeenCalledOnce();
    }
  });

  it("subscribes to the shared lifecycle tracker in the export phase, and unsubscribes on shutdown", async () => {
    const tracker = getPageLifecycle();
    const subscribe = tracker.subscribe.bind(tracker);
    const unsubscribed = vi.fn();
    const phases: unknown[] = [];
    vi.spyOn(tracker, "subscribe").mockImplementation((listener, options) => {
      phases.push(options?.phase);
      const off = subscribe(listener, options);
      return () => {
        unsubscribed();
        off();
      };
    });
    const otel = start();

    await otel.shutdown();

    expect(phases).toEqual(["export"]);
    expect(unsubscribed).toHaveBeenCalledOnce();
  });

  it("flushes after the monitors of the page recorded the end of the page, whatever the order of the scripts", () => {
    const order: string[] = [];
    start().onBeforeFlush(() => order.push("before flush"));
    // A monitoring library that subscribes after otel-ts, in the default observe phase
    getPageLifecycle().subscribe(({ to }) => order.push(`monitor: ${to}`));

    hidePage(false);

    expect(order).toEqual(["monitor: terminated", "before flush"]);
  });

  it("does not flush providers after shutting down", async () => {
    const otel = start();

    // Unloading fires pagehide, then visibilitychange
    hidePage(false);
    setVisibility("hidden");
    await otel.forceFlush();

    for (const provider of allProviders) {
      expect(provider.forceFlush).not.toHaveBeenCalled();
    }
  });

  it("only flushes when the page enters the back/forward cache", () => {
    start();

    hidePage(true);

    for (const provider of allProviders) {
      expect(provider.forceFlush).toHaveBeenCalledOnce();
      expect(provider.shutdown).not.toHaveBeenCalled();
    }

    // Restored from the cache, then hidden again
    showPage(true);
    setVisibility("hidden");

    for (const provider of allProviders) {
      expect(provider.forceFlush).toHaveBeenCalledTimes(2);
    }
  });

  it("does not listen to beforeunload or unload", () => {
    const onWindow = vi.spyOn(window, "addEventListener");
    const onDocument = vi.spyOn(document, "addEventListener");

    start();

    const events = [...onWindow.mock.calls, ...onDocument.mock.calls].map(
      ([type]) => type,
    );
    expect(events).toContain("visibilitychange");
    expect(events).toContain("pagehide");
    expect(events).not.toContain("beforeunload");
    expect(events).not.toContain("unload");
  });

});

describe("onBeforeFlush", () => {
  /** When `mock` was first called, comparable across mocks */
  function firstCall(mock: { mock: { invocationCallOrder: number[] } }) {
    const [order] = mock.mock.invocationCallOrder;
    if (order === undefined) throw new Error("not called");
    return order;
  }

  it("runs listeners in registration order before the page-hide flush", () => {
    const otel = start();
    const first = vi.fn();
    const second = vi.fn();
    otel.onBeforeFlush(first);
    otel.onBeforeFlush(second);

    setVisibility("hidden");

    expect(firstCall(first)).toBeLessThan(firstCall(second));
    for (const provider of allProviders) {
      expect(firstCall(second)).toBeLessThan(firstCall(provider.forceFlush));
    }
  });

  it("gives listeners the lifecycle transition that started the flush, and no transition for a manual flush", async () => {
    const otel = start();
    const listener = vi.fn();
    otel.onBeforeFlush(listener);

    setVisibility("hidden");
    await otel.forceFlush();
    hidePage(false);

    const causes = listener.mock.calls.map(([cause]) => cause as { transition?: { to: string; trigger: string } });
    expect(causes.map((cause) => cause.transition?.to)).toEqual(["hidden", undefined, "terminated"]);
    expect(causes[2]!.transition?.trigger).toBe("pagehide");
  });

  it("runs listeners on every page hide", () => {
    const listener = vi.fn();
    start().onBeforeFlush(listener);

    setVisibility("hidden");
    setVisibility("visible");
    setVisibility("hidden");

    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("runs listeners before the shutdown when the page is discarded", () => {
    const listener = vi.fn();
    start().onBeforeFlush(listener);

    hidePage(false);

    expect(listener).toHaveBeenCalledOnce();
    for (const provider of allProviders) {
      expect(firstCall(listener)).toBeLessThan(firstCall(provider.shutdown));
    }
  });

  it("runs listeners at the start of a manual forceFlush()", async () => {
    const otel = start();
    const listener = vi.fn();
    otel.onBeforeFlush(listener);

    const flushed = otel.forceFlush();

    // Synchronously, before forceFlush() returns
    expect(listener).toHaveBeenCalledOnce();
    await flushed;
    for (const provider of allProviders) {
      expect(firstCall(listener)).toBeLessThan(firstCall(provider.forceFlush));
    }
  });

  it("runs listeners once at the start of a manual shutdown()", async () => {
    const otel = start();
    const listener = vi.fn();
    otel.onBeforeFlush(listener);

    await otel.shutdown();
    await otel.shutdown();
    await otel.forceFlush();
    hidePage(false);

    expect(listener).toHaveBeenCalledOnce();
    for (const provider of allProviders) {
      expect(firstCall(listener)).toBeLessThan(firstCall(provider.shutdown));
    }
  });

  it("keeps running listeners and flushing when a listener throws", () => {
    const otel = start();
    const after = vi.fn();
    otel.onBeforeFlush(() => {
      throw new Error("listener failed");
    });
    otel.onBeforeFlush(after);

    setVisibility("hidden");
    setVisibility("visible");
    setVisibility("hidden");

    expect(after).toHaveBeenCalledTimes(2);
    for (const provider of allProviders) {
      expect(provider.forceFlush).toHaveBeenCalledTimes(2);
    }
    // One error record of the diagnostics of otel-ts, not one on every flush
    const emitted = providers.logger.logger.emit;
    expect(providers.logger.getLogger).toHaveBeenCalledWith("@mark1russell7/otel-ts", undefined);
    expect(emitted).toHaveBeenCalledOnce();
    expect(emitted.mock.calls[0]![0]).toMatchObject({
      severityText: "ERROR",
      body: expect.stringContaining("onBeforeFlush listener threw"),
      attributes: { "exception.type": "Error", "exception.message": "listener failed" },
    });
  });

  it("emits the configuration as a debug record of otel-ts with debug true, and nothing without it", async () => {
    start({ serviceName: "shop" });
    expect(providers.logger.logger.emit).not.toHaveBeenCalled();

    await restart({ serviceName: "shop", debug: true });
    expect(providers.logger.logger.emit).toHaveBeenCalledOnce();
    expect(providers.logger.logger.emit.mock.calls[0]![0]).toMatchObject({
      severityText: "DEBUG",
      body: "Initialized",
      attributes: { serviceName: "shop", tracing: true },
    });
  });

  it("stops calling a listener once it is removed", () => {
    const otel = start();
    const removed = vi.fn();
    const kept = vi.fn();
    const remove = otel.onBeforeFlush(removed);
    otel.onBeforeFlush(kept);

    remove();
    remove();
    setVisibility("hidden");

    expect(removed).not.toHaveBeenCalled();
    expect(kept).toHaveBeenCalledOnce();
  });

  it("removes only one registration of a listener added twice", () => {
    const otel = start();
    const listener = vi.fn();
    const remove = otel.onBeforeFlush(listener);
    otel.onBeforeFlush(listener);

    remove();
    setVisibility("hidden");

    expect(listener).toHaveBeenCalledOnce();
  });

  it("does not run listeners again when a listener flushes", () => {
    const otel = start();
    const listener = vi.fn(() => void otel.forceFlush());
    otel.onBeforeFlush(listener);

    setVisibility("hidden");

    expect(listener).toHaveBeenCalledOnce();
  });
});

describe("init Faro", () => {
  const url = "https://faro.example.com/collect";

  it("sets up Faro when faroCollectorUrl is set and there is a DOM", () => {
    start({ faroCollectorUrl: url });

    expect(setupFaro).toHaveBeenCalledOnce();
    expect(setupFaro).toHaveBeenCalledWith(expect.anything(), url);
  });

  it("does not start Faro without faroCollectorUrl", async () => {
    // Faro has no transport then, and logs an error if it starts
    start();
    await restart({ faroCollectorUrl: "" });

    expect(setupFaro).not.toHaveBeenCalled();
  });

  it("does not start Faro when faro is false", () => {
    start({ faro: false, faroCollectorUrl: url });

    expect(setupFaro).not.toHaveBeenCalled();
  });
});

describe("init contextManager", () => {
  it("gives the tracing setup the manager of async-browser-context by default, and the choice of the app", async () => {
    start();
    expect(vi.mocked(setupTracing).mock.lastCall![1].contextManager).toBe("async");
    expect(vi.mocked(setupTracing).mock.lastCall![3]).toBeInstanceOf(AsyncContextManager);

    await restart({ contextManager: "stack" });
    expect(vi.mocked(setupTracing).mock.lastCall![1].contextManager).toBe("stack");
    expect(vi.mocked(setupTracing).mock.lastCall![3]).toBeInstanceOf(StackContextManager);
  });

  it("throws for zone, before it starts a provider or a listener", () => {
    const listeners = vi.spyOn(window, "addEventListener");
    // Not in the type of this entry, but a JavaScript app can give it
    const zone = { contextManager: "zone" } as unknown as OtelTsConfig;

    expect(() => start(zone)).toThrow(unavailableMessage("zone", "main"));

    expect(setupTracing).not.toHaveBeenCalled();
    expect(setupMetrics).not.toHaveBeenCalled();
    expect(setupLogs).not.toHaveBeenCalled();
    expect(listeners).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
  });

  it("does not make a context manager when tracing is off", () => {
    start({ contextManager: "zone", tracing: false } as unknown as OtelTsConfig);

    expect(setupTracing).not.toHaveBeenCalled();
  });
});

describe("init browser attributes", () => {
  it("puts the browser attributes on each resource by default", () => {
    start();

    const { tracing, metrics, logs } = resources();
    for (const resource of [tracing, metrics, logs]) {
      expect(resource.attributes["user_agent.original"]).toBe(navigator.userAgent);
      expect(resource.attributes["browser.language"]).toBe(navigator.language);
    }
  });

  it("leaves them out with browserAttributes: false, and the config attributes have priority", async () => {
    start({ browserAttributes: false });
    expect(resources().metrics.attributes["user_agent.original"]).toBeUndefined();

    await restart({ resourceAttributes: { "browser.language": "x-test" } });
    expect(resources().metrics.attributes["browser.language"]).toBe("x-test");
  });
});

describe("init service.instance.id", () => {
  it("sets service.instance.id from serviceInstanceId", () => {
    start({ serviceInstanceId: "checkout-7f3a" });

    expect(resources().tracing.attributes["service.instance.id"]).toBe(
      "checkout-7f3a",
    );
  });

  it("generates a random UUID v4 by default", () => {
    start();

    expect(instanceId()).toMatch(UUID_V4);
  });

  it("generates a new one for every init()", async () => {
    const ids = new Set<unknown>();

    for (let i = 0; i < 3; i++) {
      await start().shutdown();
      ids.add(instanceId());
    }

    expect(ids.size).toBe(3);
  });

  it("replaces an empty serviceInstanceId", () => {
    // An empty instance label is the same as none
    start({ serviceInstanceId: "" });

    expect(instanceId()).toMatch(UUID_V4);
  });

  it("is the same on the metrics, logs and traces resources", () => {
    start();

    const { tracing, metrics, logs } = resources();
    expect(metrics.attributes["service.instance.id"]).toMatch(UUID_V4);
    expect(logs.attributes["service.instance.id"]).toBe(
      metrics.attributes["service.instance.id"],
    );
    expect(tracing.attributes["service.instance.id"]).toBe(
      metrics.attributes["service.instance.id"],
    );
  });

  it("is not the session ID and is never stored", () => {
    const otel = start();

    expect(instanceId()).not.toBe(otel.getSessionId());
    expect(storedValues()).toContain(otel.getSessionId());
    expect(storedValues()).not.toContain(instanceId());
  });

  it("works where crypto.randomUUID() is missing (insecure contexts)", () => {
    const webCrypto = globalThis.crypto;
    vi.stubGlobal("crypto", {
      getRandomValues: (bytes: Uint8Array<ArrayBuffer>) => webCrypto.getRandomValues(bytes),
    });

    const otel = start({ sessionTracking: false });

    expect(instanceId()).toMatch(UUID_V4);
    expect(otel.getSessionId()).toMatch(UUID_V4);
  });
});

describe("init session.id", () => {
  it("keeps session.id off every resource", () => {
    start();

    for (const resource of Object.values(resources())) {
      expect(resource.attributes).not.toHaveProperty(["session.id"]);
    }
  });

  it("gives logs and traces a reader for the current session ID", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const otel = start();
    const forLogs = vi.mocked(setupLogs).mock.lastCall![2];
    const forSpans = vi.mocked(setupTracing).mock.lastCall![2];
    const first = otel.getSessionId();

    expect(forLogs()).toBe(first);
    expect(forSpans()).toBe(first);

    // 30 minutes without activity rotate the session; the readers follow
    vi.setSystemTime(Date.now() + SESSION_TTL_MS);
    const rotated = forLogs();

    expect(rotated).toMatch(UUID_V4);
    expect(rotated).not.toBe(first);
    expect(forSpans()).toBe(rotated);
    expect(otel.getSessionId()).toBe(rotated);
  });

  it("resumes the stored session", async () => {
    const first = start().getSessionId();
    await instance!.shutdown();

    expect(start().getSessionId()).toBe(first);
  });

  it("uses one unstored session ID when sessionTracking is false", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const otel = start({ sessionTracking: false });
    const sessionId = otel.getSessionId();

    vi.setSystemTime(Date.now() + SESSION_TTL_MS);

    expect(sessionId).toMatch(UUID_V4);
    expect(otel.getSessionId()).toBe(sessionId);
    expect(vi.mocked(setupLogs).mock.lastCall![2]()).toBe(sessionId);
    expect(sessionStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });
});
