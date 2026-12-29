import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { context, trace } from "@opentelemetry/api";
import { seedOf } from "@mark1russell7/rigor-generators";
import { AsyncContextManager } from "async-browser-context/opentelemetry";
import fc from "fast-check";
import { withErrorKind } from "../src/error-kind.js";
import {
  MAX_RECORDS_PER_VIEW,
  PAGE_USAGE_EVENTS,
  PAGE_USAGE_SCOPE,
  toOtlpUsageLogRecord,
  toOtlpUsageLogs,
  USAGE_OTHER,
  watchPageUsage,
  type PageUsageRecord,
  type PageUsageWatch,
  type WatchPageUsageOptions,
} from "../src/page-usage.js";
import { createStartWatch, startVitals } from "../src/page.js";
import { hidePage, resetVisibility, setVisibility, showPage } from "./support/page.js";

const T0 = Date.UTC(2026, 11, 2, 9);
const TRACE = "0af7651916cd43dd8448eb211c80319c";
const SPAN = "b7ad6b7169203331";

let watch: PageUsageWatch | undefined;

beforeAll(() => {
  context.setGlobalContextManager(new AsyncContextManager().enable());
});

afterAll(() => {
  context.disable();
});

beforeEach(() => {
  vi.useFakeTimers({ now: T0, toFake: ["Date", "setTimeout", "clearTimeout"] });
});

afterEach(() => {
  watch?.stop();
  watch = undefined;
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetVisibility();
  document.body.innerHTML = "";
});

/** A watch of one page, with each call of `send` */
function start(options: Partial<WatchPageUsageOptions> = {}) {
  const calls: { records: readonly PageUsageRecord[]; last: boolean }[] = [];
  watch = watchPageUsage({
    routes: ["/orders/"],
    route: () => "/orders/",
    actions: ["order.open"],
    send: (records, { last }) => calls.push({ records, last }),
    ...options,
  });
  /** The records until now, with the ones that wait for the next task */
  const records = (event?: string): PageUsageRecord[] => {
    vi.advanceTimersByTime(0);
    return calls.flatMap((call) => call.records).filter((record) => event === undefined || record.event === event);
  };
  return { calls, records, usage: watch! };
}

/** An uncaught error of the page */
const throwInPage = (error: unknown): void => {
  const event = new Event("error");
  Object.defineProperty(event, "error", { value: error });
  window.dispatchEvent(event);
};

/** A rejection that no code handled */
const rejectInPage = (reason: unknown): void => {
  const event = new Event("unhandledrejection");
  Object.defineProperty(event, "reason", { value: reason });
  window.dispatchEvent(event);
};

describe("the views of watchPageUsage", () => {
  it("give one record at the start, with the route, the role and the way of the start", () => {
    const { records } = start({ roles: ["owner", "guest"], role: () => "guest" });
    expect(records()).toEqual([
      { event: "otel_ts.usage.view", timeMs: T0, viewId: expect.stringMatching(/^[0-9a-f-]{36}$/) as string, route: "/orders/", role: "guest", navigation: "navigate" },
    ]);
  });

  it.each([
    ["reload", "reload"],
    ["back_forward", "back-forward"],
    ["prerender", "prerender"],
    ["a new type", "navigate"],
  ])("read the navigation type %s of the browser", (type, navigation) => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type } as unknown as PerformanceEntry]);
    expect(start().records()[0]?.navigation).toBe(navigation);
  });

  it("wait for the first time that a person sees the page", () => {
    setVisibility("hidden");
    const { records } = start();
    vi.advanceTimersByTime(60_000);
    expect(records()).toEqual([]);
    setVisibility("visible");
    expect(records()).toMatchObject([{ event: "otel_ts.usage.view", timeMs: T0 + 60_000 }]);
  });

  it("start again after a return from the cache of the browser, and not at the first pageshow", () => {
    const { records } = start();
    showPage(false);
    expect(records("otel_ts.usage.view")).toHaveLength(1);
    hidePage(true);
    showPage(true);
    const views = records("otel_ts.usage.view");
    expect(views.map((view) => view.navigation)).toEqual(["navigate", "back-forward-cache"]);
    expect(new Set(views.map((view) => view.viewId)).size).toBe(2);
  });

  it("start again when the app changes its route, and the old view gets its time", () => {
    let route = "/orders/";
    const { records, usage } = start({ routes: ["/orders/", "/orders/{id}/"], route: () => route });
    vi.advanceTimersByTime(3000);
    route = "/orders/{id}/";
    usage.view();
    expect(records().map(({ event, route: of, navigation, visibleMs }) => [event, of, navigation ?? visibleMs])).toEqual([
      ["otel_ts.usage.view", "/orders/", "navigate"],
      ["otel_ts.usage.view_time", "/orders/", 3000],
      ["otel_ts.usage.view", "/orders/{id}/", "soft-navigation"],
    ]);
  });

  it("take the path of the page with no reader of the route", () => {
    const { records } = start({ routes: [location.pathname], route: undefined as never });
    expect(records()[0]?.route).toBe(location.pathname);
  });
});

describe("the view time", () => {
  it("counts only the visible time, with one record for each hide", () => {
    const { records } = start();
    vi.advanceTimersByTime(5000);
    setVisibility("hidden");
    vi.advanceTimersByTime(60_000);
    setVisibility("visible");
    vi.advanceTimersByTime(2000);
    setVisibility("hidden");
    hidePage(false);
    expect(records("otel_ts.usage.view_time").map((record) => record.visibleMs)).toEqual([5000, 2000]);
    expect(records("otel_ts.usage.view")).toHaveLength(1);
  });

  it("goes out at once with `last` when the page hides, because no later task is sure", () => {
    const { calls } = start();
    vi.advanceTimersByTime(5000);
    calls.length = 0;
    setVisibility("hidden");
    expect(calls).toMatchObject([{ last: true, records: [{ event: "otel_ts.usage.view_time", visibleMs: 5000 }] }]);
  });

  it("goes out when the page ends with no change of its visibility", () => {
    const { calls } = start();
    vi.advanceTimersByTime(5000);
    calls.length = 0;
    hidePage(false);
    expect(calls).toMatchObject([{ last: true, records: [{ visibleMs: 5000 }] }]);
  });

  it("makes no record after a clock that went back", () => {
    let at = T0;
    const { records } = start({ now: () => at });
    at -= 1000;
    setVisibility("hidden");
    expect(records("otel_ts.usage.view_time")).toEqual([]);
  });
});

describe("the actions", () => {
  it("record a call and a click on an element with the attribute, or inside one", () => {
    document.body.innerHTML = `<button data-usage-action="order.open"><b>Open</b></button><i>none</i>`;
    const { records, usage } = start();
    usage.action("order.open");
    document.querySelector("b")!.dispatchEvent(new Event("click", { bubbles: true }));
    document.querySelector("i")!.dispatchEvent(new Event("click", { bubbles: true }));
    expect(records("otel_ts.usage.action").map((record) => record.action)).toEqual(["order.open", "order.open"]);
    expect(usage.dropped).toBe(0);
  });

  it("make no record for a name that is not in the list, and count it", () => {
    const { records, usage } = start();
    usage.action("order.pay");
    expect([records("otel_ts.usage.action"), usage.dropped]).toEqual([[], 1]);
  });

  it("read no click with `clicks: false`", () => {
    document.body.innerHTML = `<button data-usage-action="order.open">Open</button>`;
    const { records } = start({ clicks: false });
    document.querySelector("button")!.dispatchEvent(new Event("click", { bubbles: true }));
    expect(records("otel_ts.usage.action")).toEqual([]);
  });

  it("have a limit for each view, and a new view starts at zero", () => {
    const { records, usage } = start();
    for (let index = 0; index < MAX_RECORDS_PER_VIEW + 5; index++) usage.action("order.open");
    expect([records("otel_ts.usage.action").length, usage.dropped]).toEqual([MAX_RECORDS_PER_VIEW, 5]);
    usage.view();
    usage.action("order.open");
    expect(records("otel_ts.usage.action")).toHaveLength(MAX_RECORDS_PER_VIEW + 1);
  });
});

describe("the errors", () => {
  it("give the kind or the name of the class, and no message", () => {
    const { records } = start();
    throwInPage(new TypeError("the order of a person is undefined"));
    rejectInPage(withErrorKind(new Error("full"), "busy"));
    rejectInPage(undefined);
    expect(records("otel_ts.usage.error").map((record) => record.errorType)).toEqual(["TypeError", "busy", USAGE_OTHER]);
    expect(JSON.stringify(records())).not.toContain("person");
  });

  it("make no record for a notice of the browser, which has no error", () => {
    const { records, usage } = start();
    throwInPage(undefined);
    throwInPage(null);
    expect([records("otel_ts.usage.error"), usage.dropped]).toEqual([[], 0]);
  });

  it("stay out with `errors: false`", () => {
    const { records } = start({ errors: false });
    throwInPage(new TypeError("x"));
    expect(records("otel_ts.usage.error")).toEqual([]);
  });
});

describe("the Web Vitals", () => {
  it("take the metric of `web-vitals`, with the change from the last value of the view", () => {
    const { records, usage } = start();
    usage.vital({ name: "INP", value: 80, rating: "good" });
    usage.vital({ name: "INP", value: 240, rating: "needs-improvement" });
    usage.vital({ name: "CLS", value: 0.02 });
    expect(records("browser.web_vital").map((record) => record.vital)).toEqual([
      { name: "inp", value: 80, delta: 80, rating: "good" },
      { name: "inp", value: 240, delta: 160, rating: "needs-improvement" },
      { name: "cls", value: 0.02, delta: 0.02 },
    ]);
  });

  it("drop an unknown name and a value that is not a finite number", () => {
    const { records, usage } = start();
    usage.vital({ name: "FID", value: 1 });
    usage.vital({ name: "LCP", value: Number.NaN });
    usage.vital({ name: "LCP", value: 1, rating: "some text" });
    expect([records("browser.web_vital").map((record) => record.vital), usage.dropped]).toEqual([[{ name: "lcp", value: 1, delta: 1 }], 2]);
  });

  it("go out at once from a hidden page, because `web-vitals` gives the last values there", () => {
    const { calls, usage } = start();
    setVisibility("hidden");
    calls.length = 0;
    usage.vital({ name: "LCP", value: 900 });
    expect(calls).toMatchObject([{ last: true, records: [{ event: "browser.web_vital" }] }]);
  });
});

describe("the watch", () => {
  it("gives the records of one task together", () => {
    const { calls, usage } = start();
    usage.action("order.open");
    usage.vital({ name: "FCP", value: 300 });
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(0);
    expect(calls.map((call) => [call.records.length, call.last])).toEqual([[3, false]]);
  });

  it("puts the ids of the active span on a record", () => {
    const { records, usage } = start();
    const span = trace.wrapSpanContext({ traceId: TRACE, spanId: SPAN, traceFlags: 1 });
    context.with(trace.setSpan(context.active(), span), () => usage.action("order.open"));
    expect(records("otel_ts.usage.action")).toMatchObject([{ traceId: TRACE, spanId: SPAN }]);
    expect(records("otel_ts.usage.view")[0]).not.toHaveProperty("traceId");
  });

  it("goes on after a send that throws and after one that rejects", async () => {
    let calls = 0;
    const { usage } = start({
      send: () => {
        calls++;
        if (calls === 1) throw new Error("no network");
        return Promise.reject(new Error("no network"));
      },
    });
    for (let round = 0; round < 3; round++) {
      usage.action("order.open");
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(calls).toBe(3);
  });

  it("sends the last view time at `stop()`, and records nothing after it", () => {
    document.body.innerHTML = `<button data-usage-action="order.open">Open</button>`;
    const { calls, usage } = start();
    vi.advanceTimersByTime(4000);
    calls.length = 0;
    usage.stop();
    expect(calls).toMatchObject([{ last: true, records: [{ event: "otel_ts.usage.view_time", visibleMs: 4000 }] }]);
    usage.stop();
    usage.view();
    usage.action("order.open");
    usage.vital({ name: "LCP", value: 1 });
    document.querySelector("button")!.dispatchEvent(new Event("click", { bubbles: true }));
    throwInPage(new Error("late"));
    setVisibility("hidden");
    setVisibility("visible");
    showPage(true);
    vi.advanceTimersByTime(1000);
    expect([calls.length, usage.dropped]).toEqual([1, 0]);
  });

  it("registers nothing where there is no document", () => {
    vi.stubGlobal("document", undefined);
    try {
      expect(watchPageUsage({ routes: [], send: () => {} })).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the closed sets", () => {
  it("give `_OTHER` for a reader that throws, for an unknown route and for an unknown role", () => {
    const { records, usage } = start({
      route: () => {
        throw new Error("no router");
      },
      roles: ["guest"],
      role: () => "a person",
    });
    usage.action("order.open");
    expect(records().map(({ route, role }) => [route, role])).toEqual([
      [USAGE_OTHER, USAGE_OTHER],
      [USAGE_OTHER, USAGE_OTHER],
    ]);
  });

  it("let no name of a person and no folder of a person into a record or into the OTLP body", () => {
    // The names have a capital in the middle, so no fixed word of a record can hold one
    const person = fc.stringMatching(/^[A-Z][a-z]{2,8}Zq[a-z]{2,8}$/);
    fc.assert(
      fc.property(person, (name) => {
        document.body.innerHTML = "";
        const button = document.createElement("button");
        button.setAttribute("data-usage-action", `open.${name}`);
        document.body.append(button);
        const { records, usage } = start({ route: () => `/home/${name}/notes?by=${name}`, roles: ["owner"], role: () => name });
        usage.action(name);
        button.dispatchEvent(new Event("click", { bubbles: true }));
        usage.vital({ name, value: 1 });
        usage.vital({ name: "LCP", value: 1, rating: name });
        const named = new Error(`${name} has no order`);
        named.name = name;
        throwInPage(named);
        rejectInPage(name);
        rejectInPage({ name, message: name });
        setVisibility("hidden");
        const all = records();
        usage.stop();
        resetVisibility();
        expect(all.length).toBeGreaterThanOrEqual(5);
        expect(JSON.stringify([all, toOtlpUsageLogs(all)])).not.toContain(name);
      }),
      { seed: seedOf("page-usage closed sets"), numRuns: 50 },
    );
  });
});

describe("the Web Vitals of the first script of a page", () => {
  it("become events of the semantic conventions, with no module that measures them", () => {
    const { records, usage } = start();
    const recorded: Record<string, readonly object[]> = {
      navigation: [{ type: "navigate", startTime: 0, responseStart: 900.4, responseEnd: 950, transferSize: 2000 }],
      paint: [{ name: "first-contentful-paint", startTime: 1200 }],
      "largest-contentful-paint": [{ startTime: 4100 }],
      event: [{ interactionId: 3, duration: 96 }],
    };
    const timers: (() => void)[] = [];
    const listeners: ((event: unknown) => void)[] = [];
    const page = { visibilityState: "visible", addEventListener: (_: string, listener: (event: unknown) => void) => void listeners.push(listener) };
    const env = {
      document: page,
      performance: { timeOrigin: T0, now: () => 5000, getEntriesByType: (type: string) => recorded[type] ?? [] },
      PerformanceObserver: class {
        static readonly supportedEntryTypes = ["event", "largest-contentful-paint", "layout-shift", "longtask"];
        constructor(readonly next: (list: { getEntries(): readonly object[] }) => void) {}
        observe({ type }: { type: string }): void {
          this.next({ getEntries: () => recorded[type] ?? [] });
        }
      },
      setTimeout: (handler: () => void) => timers.push(handler),
    };
    createStartWatch({ prefix: "ui", sources: [] }, env, (report) => startVitals(report).forEach((vital) => usage.vital(vital)));
    page.visibilityState = "hidden";
    listeners.forEach((listener) => listener(undefined));

    const sent = records(PAGE_USAGE_EVENTS.vital).map(toOtlpUsageLogRecord);
    const read = (key: string) => sent.map(({ attributes }) => Object.values(attributes?.find((one) => one.key === key)?.value ?? {})[0]);
    expect(sent.map((record) => record.eventName)).toEqual(Array(5).fill("browser.web_vital"));
    expect(read("browser.web_vital.name")).toEqual(["ttfb", "fcp", "lcp", "cls", "inp"]);
    expect(read("browser.web_vital.value").map(Number)).toEqual([900, 1200, 4100, 0, 96]);
    expect(read("browser.web_vital.rating")).toEqual(["needs-improvement", "good", "poor", "good", "good"]);
  });
});

describe("the OTLP body", () => {
  const base = { timeMs: T0, viewId: "v1", route: "/orders/" } as const;
  const attributes = (record: PageUsageRecord): Record<string, unknown> =>
    Object.fromEntries((toOtlpUsageLogRecord(record).attributes ?? []).map(({ key, value }) => [key, Object.values(value ?? {})[0]]));

  it("has the names of the registry for each kind of record", () => {
    const view = { "url.template": "/orders/", "otel_ts.usage.view.id": "v1" };
    expect(attributes({ ...base, event: PAGE_USAGE_EVENTS.view, role: "guest", navigation: "reload" })).toEqual({ ...view, "otel_ts.usage.viewer.role": "guest", "otel_ts.usage.view.navigation": "reload" });
    expect(attributes({ ...base, event: PAGE_USAGE_EVENTS.time, visibleMs: 1200 })).toEqual({ ...view, "otel_ts.usage.view.visible_ms": 1200 });
    expect(attributes({ ...base, event: PAGE_USAGE_EVENTS.action, action: "order.open" })).toEqual({ ...view, "otel_ts.usage.action.name": "order.open" });
    expect(attributes({ ...base, event: PAGE_USAGE_EVENTS.error, errorType: "TypeError" })).toEqual({ ...view, "error.type": "TypeError" });
    expect(attributes({ ...base, event: PAGE_USAGE_EVENTS.vital, navigation: "navigate", vital: { name: "lcp", value: 900.5, delta: 900.5, rating: "good" } })).toEqual({
      ...view,
      "browser.web_vital.id": "v1-lcp",
      "browser.web_vital.name": "lcp",
      "browser.web_vital.value": 900.5,
      "browser.web_vital.delta": 900.5,
      "browser.web_vital.rating": "good",
      "browser.web_vital.navigation_type": "navigate",
    });
  });

  it("has the time, the event name, the severity and the trace of the record", () => {
    expect(toOtlpUsageLogRecord({ ...base, event: PAGE_USAGE_EVENTS.error, errorType: "TypeError", traceId: TRACE, spanId: SPAN })).toMatchObject({
      timeUnixNano: `${T0}000000`,
      severityNumber: 17,
      severityText: "ERROR",
      eventName: "otel_ts.usage.error",
      body: { stringValue: "otel_ts.usage.error /orders/" },
      traceId: TRACE,
      spanId: SPAN,
    });
    expect(toOtlpUsageLogRecord({ ...base, event: PAGE_USAGE_EVENTS.view })).toMatchObject({ severityNumber: 9, severityText: "INFO" });
  });

  it("has the scope and the resource, and leaves out a record with no time", () => {
    const body = toOtlpUsageLogs([{ ...base, event: PAGE_USAGE_EVENTS.view }, { ...base, event: PAGE_USAGE_EVENTS.view, timeMs: Number.NaN }], { "service.name": "shop" });
    expect(body.resourceLogs?.[0]?.resource?.attributes).toEqual([{ key: "service.name", value: { stringValue: "shop" } }]);
    const scope = body.resourceLogs?.[0]?.scopeLogs?.[0];
    expect([scope?.scope?.name, scope?.logRecords?.length]).toEqual([PAGE_USAGE_SCOPE, 1]);
  });
});
