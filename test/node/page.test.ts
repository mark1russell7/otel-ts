/**
 * The tests of the entry `/page`: the context of a page, the measure of its start, the scripts of the two, and the
 * tracer port. A fake window stands in for the browser. The scripts operate in a new global context with no module.
 */
import { createContext, runInContext } from "node:vm";
import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_STORAGE_KEY, SESSION_TTL_MS } from "../../src/constants.js";
import {
  createPageContext,
  createStartWatch,
  pageContextScript,
  pageTracer,
  startVitals,
  startWatchScript,
  type PageKeyPress,
  type PageSpanValue,
  type StartReport,
} from "../../src/page.js";

const NOW = 1_700_000_000_000;
const SESSION = { sessionKey: SESSION_STORAGE_KEY, sessionIdleMs: SESSION_TTL_MS };

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

function memory(start: Record<string, string> = {}) {
  const values = new Map(Object.entries(start));
  return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
}

/** A window with storages, an address, ids in order, and the key listeners of the page */
function fakeWindow(options: { session?: Record<string, string>; local?: Record<string, string> } = {}) {
  let next = 0;
  const listeners: { type: string; listener: (event: PageKeyPress) => void; capture: boolean | undefined }[] = [];
  return {
    listeners,
    press: (event: PageKeyPress) => listeners.filter((each) => each.type === "keydown").forEach((each) => each.listener(event)),
    location: { pathname: "/board" },
    localStorage: memory(options.local),
    sessionStorage: memory(options.session),
    crypto: { randomUUID: () => `id-${++next}` },
    document: { addEventListener: (type: string, listener: (event: PageKeyPress) => void, capture?: boolean) => void listeners.push({ type, listener, capture }) },
  };
}

const OPEN: PageKeyPress = { code: "KeyC", altKey: true, shiftKey: true };
const TEAM = { team: { storageKey: "app-team", source: "the team switcher", otherwise: { value: "default", source: "no choice" } } };

describe("the context of a page", () => {
  it("gives a span the session, the load and the stored choices, and not the keys of the server", () => {
    const window = fakeWindow({ local: { "app-team": "blue" } });
    const page = createPageContext({ ...SESSION, stored: TEAM, fixed: { "enduser.id": { value: "ada", source: "the login" } } }, window);
    expect(page.attributes()).toEqual({ "session.id": "id-2", "page.id": "id-1", team: "blue" });
    expect(page.keys()).toEqual({
      "session.id": { value: "id-2", source: "sessionStorage of the tab" },
      "page.id": { value: "id-1", source: "this load of the page" },
      team: { value: "blue", source: "the team switcher" },
      "enduser.id": { value: "ada", source: "the login" },
      "url.path": { value: "/board", source: "the address of the page" },
    });
    window.localStorage.values.clear();
    expect(page.attributes()).not.toHaveProperty("team");
    expect(page.keys()["team"]).toEqual({ value: "default", source: "no choice" });
  });

  it("continues the session that the SDK stored, and starts a new one after the idle time", () => {
    const window = fakeWindow({ session: { [SESSION_STORAGE_KEY]: JSON.stringify({ id: "sdk", timestamp: NOW - SESSION_TTL_MS + 1 }) } });
    const page = createPageContext(SESSION, window);
    expect(page.attributes()["session.id"]).toBe("sdk");
    vi.setSystemTime(NOW + SESSION_TTL_MS - 1);
    expect(page.keys()["session.id"]?.source).toBe("sessionStorage of the tab");
    vi.setSystemTime(NOW + SESSION_TTL_MS);
    // A read is not activity, so the ended session stays until the next span.
    expect(page.keys()["session.id"]).toEqual({ value: "sdk", source: "a session that ended: the next span starts a new one" });
    expect(page.attributes()["session.id"]).toBe("id-2");
    expect(JSON.parse(window.sessionStorage.getItem(SESSION_STORAGE_KEY) ?? "")).toEqual({ id: "id-2", timestamp: NOW + SESSION_TTL_MS });
  });

  it("keeps one session in its memory when the storages throw", () => {
    const blocked = () => {
      throw new Error("blocked");
    };
    const page = createPageContext({ ...SESSION, stored: TEAM }, { ...fakeWindow(), sessionStorage: { getItem: blocked, setItem: blocked }, localStorage: { getItem: blocked } });
    const id = page.attributes()["session.id"];
    expect(page.attributes()["session.id"]).toBe(id);
    expect(page.keys()["session.id"]).toEqual({ value: id, source: "memory of the page: the storage is blocked" });
  });

  it("makes ids with no randomUUID and with no crypto", () => {
    const random = vi.spyOn(Math, "random");
    const known = createPageContext(SESSION, { crypto: { getRandomValues: (array: Uint8Array) => array.fill(171) } }).attributes();
    expect(known["page.id"]).toBe("ab".repeat(16));
    const bare = createPageContext(SESSION, { crypto: undefined }).attributes();
    expect(bare["page.id"]).toMatch(/^[0-9a-f]{32}$/);
    expect(bare["session.id"]).toMatch(/^[0-9a-f]{32}$/);
    expect(bare["session.id"]).not.toBe(bare["page.id"]);
    // `Math.random()` is not a source of ids: a scan of the code refuses it.
    expect(random).not.toHaveBeenCalled();
    random.mockRestore();
  });

  it("keeps only the last log records", () => {
    const page = createPageContext({ ...SESSION, logsMax: 2 }, fakeWindow());
    page.log([1, 2]);
    page.log([3]);
    expect(page.logs()).toEqual([2, 3]);
  });

  it("opens the inspector with its keys, in the capture phase, and tries again after a failed load", async () => {
    const window = fakeWindow();
    const toggleInspector = vi.fn();
    const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ toggleInspector });
    createPageContext(SESSION, window, load);
    expect(window.listeners[0]?.capture).toBe(true);
    for (const other of [{ code: "KeyX" }, { altKey: false }, { shiftKey: false }, { ctrlKey: true }, { metaKey: true }, { repeat: true }]) window.press({ ...OPEN, ...other });
    expect(load).not.toHaveBeenCalled();
    const preventDefault = vi.fn();
    window.press({ ...OPEN, preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    window.press(OPEN);
    await vi.waitFor(() => expect(toggleInspector).toHaveBeenCalledOnce());
  });

  it("has no key and no inspector with no module", async () => {
    const window = fakeWindow();
    const page = createPageContext(SESSION, window);
    expect(window.listeners).toEqual([]);
    await expect(page.inspect()).rejects.toThrow("The page has no inspector.");
  });
});

interface FakeEntry {
  readonly type: string;
  readonly [field: string]: unknown;
}

/** A page with a clock, entries of the browser, and timers that the test starts. The browser did not give the entries of `waits` yet. */
function fakePage(entries: readonly FakeEntry[], options: { hidden?: boolean; width?: number; waits?: readonly FakeEntry[]; types?: readonly string[] } = {}) {
  let now = 0;
  let waits = options.waits ?? [];
  const types = options.types ?? ["event", "largest-contentful-paint", "layout-shift", "longtask"];
  const timers: { handler: () => void; ms: number }[] = [];
  const hide: ((event: unknown) => void)[] = [];
  const document = { visibilityState: options.hidden === true ? "hidden" : "visible", addEventListener: (_: string, handler: (event: unknown) => void) => void hide.push(handler) };
  return {
    timers,
    at: (ms: number) => {
      now = ms;
    },
    wait: (entry: FakeEntry) => {
      waits = [...waits, entry];
    },
    leave: () => {
      document.visibilityState = "hidden";
      hide.forEach((handler) => handler(undefined));
    },
    env: {
      document,
      screen: { width: options.width ?? 1920, height: 1080 },
      setTimeout: (handler: () => void, ms: number) => timers.push({ handler, ms }),
      performance: { timeOrigin: NOW, now: () => now, getEntriesByType: (type: string) => entries.filter((entry) => entry.type === type).map((entry) => (entry.type === "navigation" ? { ...entry, type: entry["kind"] } : entry)) },
      PerformanceObserver: class {
        static readonly supportedEntryTypes = types;
        readonly next: (list: { getEntries(): readonly FakeEntry[] }) => void;
        type = "";
        constructor(next: (list: { getEntries(): readonly FakeEntry[] }) => void) {
          this.next = next;
        }
        observe({ type }: { type: string }): void {
          this.type = type;
          this.next({ getEntries: () => entries.filter((entry) => entry.type === type) });
        }
        takeRecords(): readonly FakeEntry[] {
          const taken = waits.filter((entry) => entry.type === this.type);
          waits = waits.filter((entry) => entry.type !== this.type);
          return taken;
        }
      },
    },
  };
}

const LOAD: readonly FakeEntry[] = [
  { type: "navigation", kind: "reload", startTime: 0, responseStart: 40.4, responseEnd: 60, transferSize: 1000 },
  { type: "paint", name: "first-contentful-paint", startTime: 100.2 },
  { type: "resource", responseEnd: 90, transferSize: 500 },
  { type: "resource", responseEnd: 200, transferSize: 250 },
  { type: "resource", responseEnd: 95, transferSize: 0 },
  { type: "resource", responseEnd: 900, transferSize: 70 },
  { type: "longtask", startTime: 80, duration: 60 },
  { type: "longtask", startTime: 150, duration: 90 },
  { type: "longtask", startTime: 400, duration: 500 },
  { type: "largest-contentful-paint", startTime: 120 },
  { type: "largest-contentful-paint", startTime: 310.6 },
  { type: "layout-shift", startTime: 100, value: 0.1 },
  { type: "layout-shift", startTime: 600, value: 0.05 },
  { type: "layout-shift", startTime: 700, value: 0.9, hadRecentInput: true },
  { type: "layout-shift", startTime: 5000, value: 0.12 },
  { type: "event", interactionId: 1, duration: 48 },
  { type: "event", interactionId: 1, duration: 112 },
  { type: "event", interactionId: 0, duration: 900 },
];
const UI = { prefix: "ui", sources: ["device", "server"] };

describe("the watch of the start of a page", () => {
  it("reports the start after the useful content, and the vitals when the page goes hidden", () => {
    const page = fakePage(LOAD);
    const reports: StartReport[] = [];
    const watch = createStartWatch(UI, page.env, (one) => reports.push(one));
    page.at(300);
    watch.useful("device");
    page.at(350);
    watch.useful("server");
    expect(page.timers.map((timer) => timer.ms)).toEqual([60_000, 1000]);
    expect(reports).toEqual([]);
    page.timers[1]?.handler();
    page.timers[0]?.handler();
    expect(reports).toEqual([
      {
        name: "ui.start",
        start: NOW,
        end: NOW + 300,
        attributes: {
          "ui.start.device": "desktop",
          "ui.start.kind": "reload",
          "ui.start.source": "device",
          "ui.start.ttfb_ms": 40,
          "ui.start.paint_ms": 100,
          "ui.start.paint_requests": 2,
          "ui.start.paint_bytes": 1500,
          "ui.start.useful_ms": 300,
          "ui.start.requests": 3,
          "ui.start.bytes": 1750,
          "ui.start.tasks_ms": 150,
          "ui.start.task_max_ms": 90,
        },
      },
    ]);
    page.at(9000);
    page.leave();
    page.leave();
    expect(reports.slice(1)).toEqual([
      { name: "ui.vitals", start: NOW, end: NOW + 9000, attributes: { "ui.start.device": "desktop", "ui.vitals.lcp_ms": 311, "ui.vitals.cls": 0.15, "ui.vitals.inp_ms": 112 } },
    ]);
  });

  it("reports a visit that ends before the content, on a phone", () => {
    const page = fakePage([], { width: 390 });
    const reports: StartReport[] = [];
    const watch = createStartWatch(UI, page.env, (one) => reports.push(one));
    page.at(700);
    page.leave();
    watch.useful("device");
    expect(reports.map((one) => one.name)).toEqual(["ui.start", "ui.vitals"]);
    expect(reports[0]?.attributes).toMatchObject({ "ui.start.device": "phone", "ui.start.kind": "navigate", "ui.start.source": "none", "ui.start.requests": 0, "ui.start.task_max_ms": 0 });
    expect(reports[0]?.attributes).not.toHaveProperty("ui.start.useful_ms");
    expect(reports[0]?.end).toBe(NOW + 700);
  });

  it("takes its names and its limits from the settings, and keeps an unknown source out of the values", () => {
    const page = fakePage([]);
    const reports: StartReport[] = [];
    createStartWatch({ prefix: "shop", sources: ["cache"], settleMs: 5, limitMs: 9 }, page.env, (one) => reports.push(one)).useful("user 7");
    expect(page.timers.map((timer) => timer.ms)).toEqual([9, 5]);
    page.timers[1]?.handler();
    expect(reports[0]).toMatchObject({ name: "shop.start", attributes: { "shop.start.source": "other" } });
  });

  it("gives no report in a hidden tab and in a browser with no times", () => {
    const hidden = fakePage(LOAD, { hidden: true });
    const report = vi.fn();
    createStartWatch(UI, hidden.env, report).useful("device");
    hidden.leave();
    createStartWatch(UI, { ...hidden.env, performance: undefined }, report).useful("device");
    expect(hidden.timers).toEqual([]);
    expect(report).not.toHaveBeenCalled();
  });
});

/** The reports of a visit that ends at 9 s, with its first useful content at 300 ms */
function visit(entries: readonly FakeEntry[], waits: readonly FakeEntry[] = []): StartReport[] {
  const page = fakePage(entries, { waits });
  const reports: StartReport[] = [];
  const watch = createStartWatch(UI, page.env, (one) => reports.push(one));
  page.at(300);
  watch.useful("device");
  page.at(9000);
  page.leave();
  return reports;
}

describe("the entries that the browser did not give yet", () => {
  it("are in the reports of a page that goes hidden: the last input before a person leaves", () => {
    const last = { type: "event", interactionId: 2, duration: 640 };
    expect(visit(LOAD)[1]?.attributes["ui.vitals.inp_ms"]).toBe(112);
    expect(visit(LOAD, [last])[1]?.attributes["ui.vitals.inp_ms"]).toBe(640);
  });

  it("are in the start report that a timer sends", () => {
    const page = fakePage(LOAD, { waits: [{ type: "longtask", startTime: 200, duration: 130 }] });
    const reports: StartReport[] = [];
    const watch = createStartWatch(UI, page.env, (one) => reports.push(one));
    page.at(300);
    watch.useful("device");
    page.timers[1]?.handler();
    expect(reports).toHaveLength(1);
    expect(reports[0]?.attributes).toMatchObject({ "ui.start.tasks_ms": 280, "ui.start.task_max_ms": 130 });
    // The input after the start report is in the report of the visit.
    page.wait({ type: "event", interactionId: 9, duration: 700 });
    page.leave();
    expect(reports[1]?.attributes["ui.vitals.inp_ms"]).toBe(700);
  });

  it("change no report: a visit gives the same reports for each place where the browser cuts its entries", () => {
    const times = fc.integer({ min: 0, max: 8000 });
    const entry: fc.Arbitrary<FakeEntry> = fc.oneof(
      fc.record({ type: fc.constant("longtask"), startTime: times, duration: fc.integer({ min: 50, max: 900 }) }),
      fc.record({ type: fc.constant("largest-contentful-paint"), startTime: times }),
      fc.record({ type: fc.constant("layout-shift"), startTime: times, value: fc.double({ min: 0, max: 1, noNaN: true }), hadRecentInput: fc.boolean() }),
      fc.record({ type: fc.constant("event"), startTime: times, interactionId: fc.integer({ min: 0, max: 60 }), duration: fc.integer({ min: 40, max: 2000 }) }),
    );
    fc.assert(
      fc.property(fc.array(entry, { maxLength: 80 }), fc.nat(80), (made, cut) => {
        const entries = [...made].sort((a, b) => Number(a["startTime"]) - Number(b["startTime"]));
        expect(visit(entries.slice(0, cut), entries.slice(cut))).toEqual(visit(entries));
      }),
      { seed: seedOf("page start waiting entries"), numRuns: 200 },
    );
  });
});

describe("the Web Vitals of the reports", () => {
  it("have the names of the semantic conventions, from the recorded entries of a visit", () => {
    expect(visit(LOAD).map(startVitals)).toEqual([
      [
        { name: "ttfb", value: 40, rating: "good" },
        { name: "fcp", value: 100, rating: "good" },
      ],
      [
        { name: "lcp", value: 311, rating: "good" },
        { name: "cls", value: 0.15, rating: "needs-improvement" },
        { name: "inp", value: 112, rating: "good" },
      ],
    ]);
  });

  it("have no value that the browser did not measure", () => {
    // A page with no shift has the score 0. A browser that does not measure shifts gives no score.
    expect(visit([]).map(startVitals)).toEqual([[], [{ name: "cls", value: 0, rating: "good" }]]);
    const other = fakePage([], { types: ["event", "largest-contentful-paint"] });
    const reports: StartReport[] = [];
    createStartWatch(UI, other.env, (one) => reports.push(one));
    other.leave();
    expect(reports[1]?.attributes).toEqual({ "ui.start.device": "desktop" });
    expect(reports.map(startVitals)).toEqual([[], []]);
    expect(startVitals({ name: "ui.vitals", start: 0, end: 1, attributes: { "ui.vitals.lcp_ms": "310", "ui.vitals.cls": Number.NaN, "shop.vitals.inp_ms": 7 } })).toEqual([]);
  });

  it("rate a value by the two limits of web.dev, and a limit belongs to the better rating", () => {
    const rated = (name: string, end: string, value: number) => startVitals({ name, start: 0, end: 1, attributes: { [`${name}.${end}`]: value } })[0]?.rating;
    for (const [report, end, good, fair, step] of [
      ["ui.start", "ttfb_ms", 800, 1800, 1],
      ["ui.start", "paint_ms", 1800, 3000, 1],
      ["ui.vitals", "lcp_ms", 2500, 4000, 1],
      ["ui.vitals", "cls", 0.1, 0.25, 0.0001],
      ["ui.vitals", "inp_ms", 200, 500, 1],
    ] as const) {
      expect([good, good + step, fair, fair + step].map((value) => rated(report, end, value))).toEqual(["good", "needs-improvement", "needs-improvement", "poor"]);
    }
  });
});

describe("the scripts of a page", () => {
  it("make the context with no module, and the storage key of the SDK", () => {
    const window = fakeWindow({ local: { "app-team": "blue" } });
    const script = pageContextScript({ name: "pageContext", stored: TEAM, inspector: "/shared/inspector.js" });
    runInContext(script, createContext({ window }));
    const page = (window as { pageContext?: { attributes(): Record<string, string> } }).pageContext;
    expect(page?.attributes()).toEqual({ "session.id": "id-2", "page.id": "id-1", team: "blue" });
    expect([...window.sessionStorage.values.keys()]).toEqual([SESSION_STORAGE_KEY]);
    expect(window.listeners).toHaveLength(1);
    expect(script).toContain('import("/shared/inspector.js")');
  });

  it("start the watch with no module, and give each report to the function of the page", () => {
    const page = fakePage(LOAD);
    const reports: StartReport[] = [];
    const window: Record<string, unknown> = { ...page.env, send: (one: StartReport) => reports.push(one) };
    runInContext(startWatchScript({ ...UI, name: "startWatch", report: "send" }), createContext({ window }));
    (window["startWatch"] as { useful(source: string): void }).useful("server");
    page.leave();
    expect(reports.map((one) => one.name)).toEqual(["ui.start", "ui.vitals"]);
    expect(reports[0]?.attributes["ui.start.source"]).toBe("server");
  });

  it("hold no text that ends the script element, and refuse a name that is code", () => {
    const evil = "</script><script>alert(1)</script>\u2028";
    const script = pageContextScript({ name: "a", inspector: evil, fixed: { "enduser.id": { value: evil, source: evil } } });
    expect(script).not.toContain("</script>");
    expect(script).not.toContain("\u2028");
    const window = fakeWindow();
    runInContext(script, createContext({ window }));
    expect((window as unknown as { a: { keys(): Record<string, unknown> } }).a.keys()["enduser.id"]).toEqual({ value: evil, source: evil });
    expect(() => pageContextScript({ name: "a=1;b" })).toThrow(TypeError);
    expect(() => startWatchScript({ ...UI, name: "a", report: "send(1);x" })).toThrow(TypeError);
  });
});

describe("the tracer port of a page", () => {
  const port = () => {
    const spans: { name: string; attributes: unknown; end?: unknown; ends: number }[] = [];
    const tracer = pageTracer((name, attributes) => {
      const span: (typeof spans)[number] = { name, attributes, ends: 0 };
      spans.push(span);
      return {
        end: (result) => {
          span.end = result;
          span.ends += 1;
        },
      };
    });
    return { spans, tracer };
  };

  it("gives the attributes at the start and at the end", () => {
    const { spans, tracer } = port();
    const attributes: Record<string, PageSpanValue> = { nodes: 3 };
    const span = tracer.startSpan("canvas.draw", { attributes });
    span.setAttribute("edges", 2);
    span.setStatus({ code: 1 });
    span.end();
    span.end();
    expect(attributes).toEqual({ nodes: 3 });
    expect(spans).toEqual([{ name: "canvas.draw", attributes: { nodes: 3 }, end: { attributes: { nodes: 3, edges: 2 } }, ends: 1 }]);
  });

  it("gives a failed span its type of error, and never the message of the status", () => {
    const { spans, tracer } = port();
    const typed = tracer.startSpan("save");
    typed.setAttribute("error.type", "TypeError");
    typed.setStatus({ code: 2, message: "the words of a person" });
    typed.end();
    const plain = tracer.startSpan("save");
    plain.setStatus({ code: 2, message: "the words of a person" });
    plain.end();
    expect(spans.map((each) => each.end)).toEqual([{ error: "TypeError", attributes: { "error.type": "TypeError" } }, { error: "error", attributes: {} }]);
    expect(JSON.stringify(spans)).not.toContain("the words of a person");
  });
});
