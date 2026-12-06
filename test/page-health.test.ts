import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { context, trace } from "@opentelemetry/api";
import { AsyncContextManager } from "async-browser-context/opentelemetry";
import type { LiveMarkStorage, LiveMarkTimers } from "page-lifecycle-tracker/live-mark";
import {
  BROWSER_NOTICES,
  PAGE_HEALTH_EVENTS,
  browserNotice,
  PAGE_HEALTH_SCOPE,
  capturePageErrors,
  revivedRecord,
  staleMarkRecord,
  toOtlpLogRecord,
  toOtlpLogs,
  watchPageHealth,
  type PageErrorBasis,
  type PageErrorTarget,
  type PageHealthRecord,
} from "../src/page-health.js";

beforeAll(() => {
  context.setGlobalContextManager(new AsyncContextManager().enable());
});

afterAll(() => {
  context.disable();
});

const T0 = Date.UTC(2026, 11, 2, 9);
const TRACE = "0af7651916cd43dd8448eb211c80319c";
const SPAN = "b7ad6b7169203331";

/** A target of events whose listeners the test starts itself */
function fakeTarget() {
  const listeners = new Map<PageErrorBasis, Set<(event: unknown) => void>>([
    ["error", new Set()],
    ["unhandledrejection", new Set()],
  ]);
  const target: PageErrorTarget = {
    addEventListener: (type, listener) => listeners.get(type)!.add(listener),
    removeEventListener: (type, listener) => listeners.get(type)!.delete(listener),
  };
  const fire = (type: PageErrorBasis, event: unknown): void => {
    for (const listener of listeners.get(type)!) listener(event);
  };
  return { target, fire, count: () => listeners.get("error")!.size + listeners.get("unhandledrejection")!.size };
}

/** A capture into a list of records, with a fake target */
function capture(options: Partial<Parameters<typeof capturePageErrors>[0]> = {}) {
  const records: PageHealthRecord[] = [];
  const fake = fakeTarget();
  const handle = capturePageErrors({ target: fake.target, now: () => T0, path: () => "/map", onRecord: (record) => records.push(record), ...options })!;
  return { records, handle, ...fake };
}

describe("capturePageErrors", () => {
  it("gives one record for an uncaught error, with the path and no query string or hash", () => {
    const { records, fire } = capture({ path: () => "/map?token=abc#tile", loadId: () => "load-1" });
    fire("error", { error: new TypeError("tiles is undefined"), message: "Uncaught TypeError: tiles is undefined" });
    expect(records).toHaveLength(1);
    const [record] = records;
    expect(record).toMatchObject({ event: "browser.page.error", basis: "error", path: "/map", timeMs: T0, loadId: "load-1" });
    expect(record?.error).toMatchObject({ name: "TypeError", message: "tiles is undefined", at: new Date(T0).toISOString() });
    expect(record?.error?.causes[0]?.stack).toBeUndefined();
  });

  it("gives the reason of an unhandled rejection, also when it is not an error", () => {
    const { records, fire } = capture();
    fire("unhandledrejection", { reason: "the map did not load" });
    fire("unhandledrejection", { reason: new RangeError("zoom out of range") });
    expect(records.map((record) => [record.basis, record.error?.name, record.error?.message])).toEqual([
      ["unhandledrejection", "string", "the map did not load"],
      ["unhandledrejection", "RangeError", "zoom out of range"],
    ]);
  });

  it("gives `Script error.` for an error of a script of a different origin", () => {
    const { records, fire } = capture();
    fire("error", {});
    expect(records[0]?.error?.message).toBe("Script error.");
  });

  it("holds the trace id and the span id of the active span", () => {
    const { records, fire } = capture();
    const span = trace.wrapSpanContext({ traceId: TRACE, spanId: SPAN, traceFlags: 1 });
    context.with(trace.setSpan(context.active(), span), () => fire("error", { error: new Error("in a span") }));
    fire("error", { error: new Error("outside a span") });
    expect(records.map((record) => [record.traceId, record.spanId])).toEqual([
      [TRACE, SPAN],
      [undefined, undefined],
    ]);
    expect(records[0]?.error?.traceId).toBe(TRACE);
  });

  it("limits the length of each message, and of each cause", () => {
    const { records, fire } = capture({ maxMessageLength: 10 });
    fire("error", { error: new Error("a".repeat(50), { cause: new Error("b".repeat(50)) }) });
    expect(records[0]?.error?.message).toBe(`${"a".repeat(9)}…`);
    expect(records[0]?.error?.causes.map((cause) => cause.message)).toEqual([`${"a".repeat(9)}…`, `${"b".repeat(9)}…`]);
  });

  it("removes a secret from the message", () => {
    const { records, fire } = capture();
    fire("error", { error: new Error("GET https://user:hunter2@example.com/x failed") });
    expect(records[0]?.error?.message).not.toContain("hunter2");
  });

  it("gives one record for each distinct error, and counts the repeats", () => {
    const { records, handle, fire } = capture();
    for (let i = 0; i < 3; i++) fire("error", { error: new Error("same") });
    fire("unhandledrejection", { reason: new Error("same") });
    expect(records).toHaveLength(2);
    expect([handle.count, handle.dropped]).toEqual([2, 2]);
  });

  it("keeps at most maxPerLoad records, for each sequence of up to 5 errors of 3 kinds", () => {
    // All 364 sequences, each with each limit from 0 to 4
    const sequences: number[][] = [[]];
    for (let i = 0; i < sequences.length; i++) if (sequences[i]!.length < 5) for (const n of [0, 1, 2]) sequences.push([...sequences[i]!, n]);
    expect(sequences).toHaveLength(364);
    for (const errors of sequences) {
      for (let maxPerLoad = 0; maxPerLoad <= 4; maxPerLoad++) {
        const { records, handle, fire } = capture({ maxPerLoad });
        for (const n of errors) fire("error", { error: new Error(`error ${n}`) });
        const firstSeen = [...new Set(errors)].slice(0, maxPerLoad).map((n) => `error ${n}`);
        expect(records.map((record) => record.error?.message)).toEqual(firstSeen);
        expect(handle.count + handle.dropped).toBe(errors.length);
      }
    }
  });

  it("never throws in the handler of the page", () => {
    const { records, fire } = capture({ path: () => { throw new Error("no location"); }, loadId: () => { throw new Error("no load"); } });
    const hostile = Object.defineProperty({}, "error", { get: () => { throw new Error("a getter that throws"); } });
    expect(() => fire("error", hostile)).not.toThrow();
    expect(records).toEqual([]);
    const { records: second, fire: fireSecond } = capture({ path: () => { throw new Error("no location"); } });
    fireSecond("error", hostile);
    expect(second.map((record) => [record.path, record.error?.message])).toEqual([["/", "Script error."]]);
  });

  it("gives a notice of the browser as a WARN notice with a count, not as an error, and keeps the limit of the errors", () => {
    const { records, fire, handle } = capture({ loadId: () => "load-1", maxPerLoad: 1 });
    const notice = "ResizeObserver loop completed with undelivered notifications.";
    // Chrome sends the notice as an ErrorEvent with no error object.
    fire("error", { error: null, message: notice });
    expect(records).toEqual([{ event: PAGE_HEALTH_EVENTS.notice, timeMs: T0, basis: "error", path: "/map", loadId: "load-1", notice, count: 1 }]);
    // A notice does not use the limit of the errors: the first error still gets its record.
    fire("error", { error: new Error("a real error") });
    expect(records.map((record) => record.event)).toEqual([PAGE_HEALTH_EVENTS.notice, PAGE_HEALTH_EVENTS.error]);
    expect(handle.count).toBe(1);
    expect(handle.notices).toBe(1);
    const [log] = toOtlpLogs([records[0]!], { "service.name": "web" }).resourceLogs?.[0]?.scopeLogs?.[0]?.logRecords ?? [];
    expect(log).toMatchObject({ severityNumber: 13, severityText: "WARN", eventName: "browser.page.notice", body: { stringValue: notice } });
    expect(log?.attributes).toContainEqual({ key: "page.notice.count", value: { intValue: 1 } });
    expect(log?.attributes?.some((pair) => pair.key.startsWith("exception."))).toBe(false);
  });

  it("gives a notice that repeats a record at the counts 1, 10, 100 and 1000, so a loop shows as a count that grows", () => {
    const { records, fire, handle } = capture();
    for (let i = 0; i < 1500; i++) fire("error", { message: "ResizeObserver loop limit exceeded" });
    expect(records.map((record) => record.count)).toEqual([1, 10, 100, 1000]);
    expect(handle.notices).toBe(1500);
    expect(handle.dropped).toBe(0);
  });

  it("knows a notice only by its text and by no error object", () => {
    for (const message of ["ResizeObserver loop completed with undelivered notifications.", "ResizeObserver loop limit exceeded"]) {
      expect(browserNotice({ message }), message).toBe(message);
      expect(BROWSER_NOTICES.some((notice) => notice.test(message))).toBe(true);
    }
    // A thrown error with the same text is an error of the page.
    expect(browserNotice({ error: new Error("x"), message: "ResizeObserver loop limit exceeded" })).toBeUndefined();
    for (const event of [{ message: "Script error." }, { message: "Uncaught ResizeObserver loop limit exceeded" }, {}, null, undefined, "text"]) expect(browserNotice(event)).toBeUndefined();
    const { records, fire } = capture();
    fire("unhandledrejection", { reason: "ResizeObserver loop limit exceeded" });
    expect(records.map((record) => record.event)).toEqual([PAGE_HEALTH_EVENTS.error]);
  });

  it("removes its listeners at stop", () => {
    const { handle, fire, count, records } = capture();
    expect(count()).toBe(2);
    handle.stop();
    handle.stop();
    expect(count()).toBe(0);
    fire("error", { error: new Error("after the stop") });
    expect(records).toEqual([]);
  });

  it("listens on the window by default", () => {
    const records: PageHealthRecord[] = [];
    const handle = capturePageErrors({ onRecord: (record) => records.push(record) });
    expect(handle).toBeDefined();
    const event = new Event("unhandledrejection");
    Object.defineProperty(event, "reason", { value: new Error("on the window") });
    window.dispatchEvent(event);
    handle?.stop();
    window.dispatchEvent(event);
    expect(records.map((record) => record.error?.message)).toEqual(["on the window"]);
  });
});

const liveMark = (id: string, state: "visible" | "hidden" | "frozen" = "visible") => ({
  v: 1 as const,
  id,
  path: "/map",
  start: T0 - 60_000,
  beat: T0 - 30_000,
  state,
  sample: { domNodes: 1200, heapMb: 41.5 },
  actions: ["zoom"],
});

describe("the records of the live mark", () => {
  it("give the event of each verdict, at the last beat, with the basis, the probe, the age and the start of the load", () => {
    const crash = staleMarkRecord({ verdict: "crash", basis: "same-tab", probe: "lock", mark: liveMark("a"), age: 30_000 }, T0);
    expect(crash).toEqual({
      event: "browser.page.crash",
      timeMs: T0 - 30_000,
      observedMs: T0,
      basis: "same-tab",
      path: "/map",
      loadId: "a",
      loadStartMs: T0 - 60_000,
      state: "visible",
      sample: { domNodes: 1200, heapMb: 41.5 },
      actions: ["zoom"],
      probe: "lock",
      ageMs: 30_000,
    });
    expect(staleMarkRecord({ verdict: "discard", basis: "inferred", probe: "ping", mark: liveMark("b", "hidden"), age: 1 }, T0).event).toBe("browser.page.discard");
    expect(staleMarkRecord({ verdict: "hang", basis: "other-tab", probe: "lock", mark: liveMark("c"), age: 1 }, T0).event).toBe("browser.page.hang");
    expect(revivedRecord(liveMark("a"), T0)).toMatchObject({ event: "browser.page.crash.retracted", timeMs: T0, basis: "revived", loadId: "a" });
  });
});

/** The time of `ms` in nanoseconds, as OTLP JSON gives it */
const nanosOf = (ms: number): string => (BigInt(ms) * 1_000_000n).toString();

describe("toOtlpLogs", () => {
  it("gives the body of POST /v1/logs with the severity, the event name and the attributes of each record", () => {
    const crash = staleMarkRecord({ verdict: "crash", basis: "same-tab", probe: "lock", mark: liveMark("a"), age: 30_000 }, T0 + 0.75);
    expect(crash.timeMs).toBe(T0 - 30_000);
    const body = toOtlpLogs([crash], { "service.name": "web", "deployment.version": 3 });
    expect(body.resourceLogs?.[0]?.resource?.attributes).toEqual([
      { key: "service.name", value: { stringValue: "web" } },
      { key: "deployment.version", value: { intValue: 3 } },
    ]);
    expect(body.resourceLogs?.[0]?.scopeLogs?.[0]?.scope).toEqual({ name: PAGE_HEALTH_SCOPE });
    const [record] = body.resourceLogs?.[0]?.scopeLogs?.[0]?.logRecords ?? [];
    expect(record).toEqual({
      timeUnixNano: `${T0 - 30_000}000000`,
      observedTimeUnixNano: `${T0}000000`,
      severityNumber: 17,
      severityText: "ERROR",
      eventName: "browser.page.crash",
      body: { stringValue: "browser.page.crash /map" },
      attributes: [
        { key: "page.health.basis", value: { stringValue: "same-tab" } },
        { key: "url.path", value: { stringValue: "/map" } },
        { key: "page.load.id", value: { stringValue: "a" } },
        { key: "page.health.probe", value: { stringValue: "lock" } },
        { key: "page.health.age_ms", value: { intValue: 30_000 } },
        { key: "page.load.start_ms", value: { intValue: T0 - 60_000 } },
        { key: "page.state", value: { stringValue: "visible" } },
        { key: "page.actions", value: { arrayValue: { values: [{ stringValue: "zoom" }] } } },
        { key: "page.sample.domNodes", value: { intValue: 1200 } },
        { key: "page.sample.heapMb", value: { doubleValue: 41.5 } },
      ],
    });
  });

  it("gives a stale report the time of its last beat, and the time of the report as the observed time", () => {
    const HOUR = 3_600_000;
    const mark = { ...liveMark("a"), start: T0 - 3 * HOUR, beat: T0 - 2 * HOUR };
    const log = toOtlpLogRecord(staleMarkRecord({ verdict: "crash", basis: "other-tab", probe: "lock", mark, age: 2 * HOUR }, T0));
    expect([log.timeUnixNano, log.observedTimeUnixNano]).toEqual([nanosOf(T0 - 2 * HOUR), nanosOf(T0)]);
    const attribute = (key: string) => log.attributes?.find((pair) => pair.key === key)?.value;
    expect([attribute("page.health.age_ms"), attribute("page.load.start_ms")]).toEqual([{ intValue: 2 * HOUR }, { intValue: T0 - 3 * HOUR }]);
  });

  it("leaves out a time that is not finite, and toOtlpLogs leaves out its record", () => {
    const good = staleMarkRecord({ verdict: "crash", basis: "same-tab", probe: "lock", mark: liveMark("a"), age: 1 }, Number.NaN);
    const bad: PageHealthRecord = { event: "browser.page.crash", timeMs: Number.POSITIVE_INFINITY, basis: "same-tab", path: "/" };
    expect(() => toOtlpLogRecord(bad)).not.toThrow();
    expect(toOtlpLogRecord(bad)).not.toHaveProperty("timeUnixNano");
    // an observed time that is not finite gives the time of the event
    expect(toOtlpLogRecord(good).observedTimeUnixNano).toBe(nanosOf(T0 - 30_000));
    const logs = toOtlpLogs([bad, good, { ...bad, timeMs: Number.NaN }]).resourceLogs?.[0]?.scopeLogs?.[0]?.logRecords ?? [];
    expect(logs.map((log) => log.attributes?.find((pair) => pair.key === "page.load.id")?.value)).toEqual([{ stringValue: "a" }]);
  });

  it("gives each event its severity", () => {
    const severities = Object.values(PAGE_HEALTH_EVENTS).map((event) => {
      const record = toOtlpLogRecord({ event, timeMs: T0, basis: "same-tab", path: "/" });
      return [event, record.severityNumber, record.severityText];
    });
    expect(severities).toEqual([
      ["browser.page.error", 17, "ERROR"],
      ["browser.page.notice", 13, "WARN"],
      ["browser.page.crash", 17, "ERROR"],
      ["browser.page.discard", 13, "WARN"],
      ["browser.page.hang", 13, "WARN"],
      ["browser.page.crash.retracted", 9, "INFO"],
    ]);
  });

  it("gives an error its exception attributes, its trace and its span, and one url.path", () => {
    const { records, fire } = capture({ loadId: () => "load-2" });
    const span = trace.wrapSpanContext({ traceId: TRACE, spanId: SPAN, traceFlags: 1 });
    context.with(trace.setSpan(context.active(), span), () => fire("error", { error: new Error("outer", { cause: new Error("inner") }) }));
    const log = toOtlpLogRecord(records[0]!);
    expect([log.traceId, log.spanId, log.body]).toEqual([TRACE, SPAN, { stringValue: "Error: outer" }]);
    const keys = (log.attributes ?? []).map((pair) => pair.key);
    expect(keys.filter((key) => key === "url.path")).toHaveLength(1);
    expect(keys).toEqual(expect.arrayContaining(["page.health.basis", "page.load.id", "exception.type", "exception.message", "error.record.id", "error.causes"]));
    expect(log.attributes?.find((pair) => pair.key === "error.record.id")?.value).toEqual({ stringValue: records[0]!.error!.id });
  });

  it("keeps the time in nanoseconds exact past the safe integers", () => {
    for (const ms of [0, 1, 9_007_199_254, 9_007_199_255, T0, 4_102_444_800_000, Number.MAX_SAFE_INTEGER]) {
      const log = toOtlpLogRecord({ event: "browser.page.crash", timeMs: ms, basis: "same-tab", path: "/" });
      expect(BigInt(log.timeUnixNano as string)).toBe(BigInt(ms) * 1_000_000n);
    }
    // a fraction of a millisecond goes away
    expect(toOtlpLogRecord({ event: "browser.page.crash", timeMs: 1.9, basis: "same-tab", path: "/" }).timeUnixNano).toBe("1000000");
  });
});

/** A storage of strings in a map */
function fakeStorage(): LiveMarkStorage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    key: (index) => [...items.keys()][index] ?? null,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
}

/** Timers that the test starts itself. A timeout ends at once. */
function fakeTimers() {
  const intervals = new Set<() => void>();
  const timers: LiveMarkTimers = {
    setInterval: (callback) => (intervals.add(callback), callback),
    clearInterval: (handle) => void intervals.delete(handle as () => void),
    setTimeout: (callback) => queueMicrotask(callback),
  };
  return { timers, beat: () => intervals.forEach((callback) => callback()) };
}

describe("watchPageHealth", () => {
  it("sends the crash of the last load of the tab, then a retraction when that load continues", async () => {
    const local = fakeStorage();
    const session = fakeStorage();
    let id = 0;
    let now = T0;
    const options = (timers: LiveMarkTimers) => ({ localStorage: local, sessionStorage: session, locks: null, openChannel: null, timers, randomId: () => `load-${++id}`, path: () => "/map", now: () => now });
    const sentFirst: PageHealthRecord[] = [];
    const first = fakeTimers();
    const one = watchPageHealth({ send: (records) => sentFirst.push(...records), liveMark: options(first.timers), errors: false, now: () => now });
    await one.ready;
    expect(sentFirst).toEqual([]);

    // The first load does not answer the ping (no channel), so the second load of the tab reports it
    now += 1000;
    const sentSecond: PageHealthRecord[] = [];
    const two = watchPageHealth({ send: (records) => sentSecond.push(...records), liveMark: options(fakeTimers().timers), errors: false, now: () => now });
    await two.ready;
    // The time of the crash is the last beat of the first load, and the second load saw it 1 s later
    expect(sentSecond.map((record) => [record.event, record.basis, record.probe, record.loadId, record.timeMs, record.observedMs, record.ageMs])).toEqual([
      ["browser.page.crash", "same-tab", "ping", "load-1", T0, T0 + 1000, 1000],
    ]);

    // The first load was alive: its next beat writes its mark again and sends the retraction
    now += 1000;
    first.beat();
    expect(sentFirst.map((record) => [record.event, record.basis, record.loadId, record.timeMs])).toEqual([
      ["browser.page.crash.retracted", "revived", "load-1", T0 + 2000],
    ]);
    expect(one.liveMark?.isRevived()).toBe(true);
    one.stop();
    two.stop();
  });

  it("sends each uncaught error with the id of the current load", async () => {
    const sent: PageHealthRecord[] = [];
    const fake = fakeTarget();
    const watch = watchPageHealth({
      send: (records) => sent.push(...records),
      liveMark: { localStorage: fakeStorage(), sessionStorage: fakeStorage(), locks: null, openChannel: null, timers: fakeTimers().timers, randomId: () => "load-9" },
      errors: { target: fake.target, path: () => "/map" },
      now: () => T0,
    });
    await watch.ready;
    fake.fire("error", { error: new Error("boom") });
    expect(sent.map((record) => [record.event, record.loadId, record.error?.message])).toEqual([["browser.page.error", "load-9", "boom"]]);
    watch.stop();
    expect(fake.count()).toBe(0);
  });

  it("goes on when the send throws or rejects", async () => {
    const fake = fakeTarget();
    let calls = 0;
    const send = (): Promise<void> => {
      calls++;
      if (calls === 1) throw new Error("offline");
      return Promise.reject(new Error("offline"));
    };
    const watch = watchPageHealth({ send, liveMark: false, errors: { target: fake.target } });
    await watch.ready;
    expect(() => fake.fire("error", { error: new Error("one") })).not.toThrow();
    expect(() => fake.fire("error", { error: new Error("two") })).not.toThrow();
    expect(calls).toBe(2);
    watch.stop();
  });

  it("starts nothing with no live mark and no capture", async () => {
    const sent: unknown[] = [];
    const watch = watchPageHealth({ send: (records) => sent.push(records), liveMark: false, errors: false });
    await watch.ready;
    expect([watch.liveMark, watch.errors, sent]).toEqual([undefined, undefined, []]);
    watch.stop();
  });
});
