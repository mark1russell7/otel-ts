import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { context, logs, trace } from "@opentelemetry/api";
import { AsyncContextManager } from "async-browser-context/opentelemetry";
import { seedOf } from "@mark1russell7/rigor-generators";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import fc from "fast-check";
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
  toOtlpSpans,
  PAGE_SPAN_MAX_VALUE_CHARS,
  type PageSpan,
  watchPageHealth,
  type PageErrorBasis,
  type PageErrorTarget,
  type PageHealthRecord,
} from "../src/page-health.js";
import { resetVisibility, setVisibility } from "./support/page.js";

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
    expect(record).toMatchObject({ event: "otel_ts.page.error", basis: "error", path: "/map", timeMs: T0, loadId: "load-1" });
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
    expect(log).toMatchObject({ severityNumber: 13, severityText: "WARN", eventName: "otel_ts.page.notice", body: { stringValue: notice } });
    expect(log?.attributes).toContainEqual({ key: "otel_ts.page.notice.count", value: { intValue: 1 } });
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
      event: "otel_ts.page.crash",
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
    expect(staleMarkRecord({ verdict: "discard", basis: "inferred", probe: "ping", mark: liveMark("b", "hidden"), age: 1 }, T0).event).toBe("otel_ts.page.discard");
    expect(staleMarkRecord({ verdict: "hang", basis: "other-tab", probe: "lock", mark: liveMark("c"), age: 1 }, T0).event).toBe("otel_ts.page.hang");
    expect(revivedRecord(liveMark("a"), T0)).toMatchObject({ event: "otel_ts.page.crash.retracted", timeMs: T0, basis: "revived", loadId: "a" });
  });

  it("have the ids of the last trace of the mark, and their log records have them too", () => {
    const mark = { ...liveMark("a"), trace: { traceId: TRACE, spanId: SPAN } };
    for (const verdict of ["crash", "discard", "hang"] as const) {
      const log = toOtlpLogRecord(staleMarkRecord({ verdict, basis: "same-tab", probe: "lock", mark, age: 1 }, T0));
      expect([log.eventName, log.traceId, log.spanId]).toEqual([`otel_ts.page.${verdict}`, TRACE, SPAN]);
    }
    expect(revivedRecord(mark, T0)).toMatchObject({ traceId: TRACE, spanId: SPAN });
    expect(revivedRecord({ ...mark, trace: { traceId: TRACE } } as typeof mark, T0)).not.toHaveProperty("spanId");
  });

  it("have no id for a text of the storage that is not an id", () => {
    for (const bad of [null, "text", {}, { traceId: 7 }, { traceId: "0".repeat(32) }, { traceId: TRACE.toUpperCase() }, { traceId: `${TRACE}0`, spanId: SPAN }]) {
      // The mark comes from the storage, so its trace can break the type of the package.
      const mark = { ...liveMark("a"), trace: bad } as ReturnType<typeof liveMark>;
      const record = staleMarkRecord({ verdict: "crash", basis: "same-tab", probe: "lock", mark, age: 1 }, T0);
      expect(record).not.toHaveProperty("traceId");
      expect(record).not.toHaveProperty("spanId");
    }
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
      eventName: "otel_ts.page.crash",
      body: { stringValue: "otel_ts.page.crash /map" },
      attributes: [
        { key: "otel_ts.page.health.basis", value: { stringValue: "same-tab" } },
        { key: "url.path", value: { stringValue: "/map" } },
        { key: "otel_ts.page.load.id", value: { stringValue: "a" } },
        { key: "otel_ts.page.health.probe", value: { stringValue: "lock" } },
        { key: "otel_ts.page.health.age_ms", value: { intValue: 30_000 } },
        { key: "otel_ts.page.load.start_ms", value: { intValue: T0 - 60_000 } },
        { key: "otel_ts.page.state", value: { stringValue: "visible" } },
        { key: "otel_ts.page.actions", value: { arrayValue: { values: [{ stringValue: "zoom" }] } } },
        { key: "otel_ts.page.sample.domNodes", value: { intValue: 1200 } },
        { key: "otel_ts.page.sample.heapMb", value: { doubleValue: 41.5 } },
      ],
    });
  });

  it("gives a stale report the time of its last beat, and the time of the report as the observed time", () => {
    const HOUR = 3_600_000;
    const mark = { ...liveMark("a"), start: T0 - 3 * HOUR, beat: T0 - 2 * HOUR };
    const log = toOtlpLogRecord(staleMarkRecord({ verdict: "crash", basis: "other-tab", probe: "lock", mark, age: 2 * HOUR }, T0));
    expect([log.timeUnixNano, log.observedTimeUnixNano]).toEqual([nanosOf(T0 - 2 * HOUR), nanosOf(T0)]);
    const attribute = (key: string) => log.attributes?.find((pair) => pair.key === key)?.value;
    expect([attribute("otel_ts.page.health.age_ms"), attribute("otel_ts.page.load.start_ms")]).toEqual([{ intValue: 2 * HOUR }, { intValue: T0 - 3 * HOUR }]);
  });

  it("leaves out a time that is not finite, and toOtlpLogs leaves out its record", () => {
    const good = staleMarkRecord({ verdict: "crash", basis: "same-tab", probe: "lock", mark: liveMark("a"), age: 1 }, Number.NaN);
    const bad: PageHealthRecord = { event: "otel_ts.page.crash", timeMs: Number.POSITIVE_INFINITY, basis: "same-tab", path: "/" };
    expect(() => toOtlpLogRecord(bad)).not.toThrow();
    expect(toOtlpLogRecord(bad)).not.toHaveProperty("timeUnixNano");
    // an observed time that is not finite gives the time of the event
    expect(toOtlpLogRecord(good).observedTimeUnixNano).toBe(nanosOf(T0 - 30_000));
    const logs = toOtlpLogs([bad, good, { ...bad, timeMs: Number.NaN }]).resourceLogs?.[0]?.scopeLogs?.[0]?.logRecords ?? [];
    expect(logs.map((log) => log.attributes?.find((pair) => pair.key === "otel_ts.page.load.id")?.value)).toEqual([{ stringValue: "a" }]);
  });

  it("gives each event its severity", () => {
    const severities = Object.values(PAGE_HEALTH_EVENTS).map((event) => {
      const record = toOtlpLogRecord({ event, timeMs: T0, basis: "same-tab", path: "/" });
      return [event, record.severityNumber, record.severityText];
    });
    expect(severities).toEqual([
      ["otel_ts.page.error", 17, "ERROR"],
      ["otel_ts.page.notice", 13, "WARN"],
      ["otel_ts.page.crash", 17, "ERROR"],
      ["otel_ts.page.discard", 13, "WARN"],
      ["otel_ts.page.hang", 13, "WARN"],
      ["otel_ts.page.crash.retracted", 9, "INFO"],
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
    expect(keys).toEqual(expect.arrayContaining(["otel_ts.page.health.basis", "otel_ts.page.load.id", "exception.type", "exception.message", "otel_ts.error.record.id", "otel_ts.error.causes"]));
    expect(log.attributes?.find((pair) => pair.key === "otel_ts.error.record.id")?.value).toEqual({ stringValue: records[0]!.error!.id });
  });

  it("keeps the time in nanoseconds exact past the safe integers", () => {
    for (const ms of [0, 1, 9_007_199_254, 9_007_199_255, T0, 4_102_444_800_000, Number.MAX_SAFE_INTEGER]) {
      const log = toOtlpLogRecord({ event: "otel_ts.page.crash", timeMs: ms, basis: "same-tab", path: "/" });
      expect(BigInt(log.timeUnixNano as string)).toBe(BigInt(ms) * 1_000_000n);
    }
    // a fraction of a millisecond goes away
    expect(toOtlpLogRecord({ event: "otel_ts.page.crash", timeMs: 1.9, basis: "same-tab", path: "/" }).timeUnixNano).toBe("1000000");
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
      ["otel_ts.page.crash", "same-tab", "ping", "load-1", T0, T0 + 1000, 1000],
    ]);

    // The first load was alive: its next beat writes its mark again and sends the retraction
    now += 1000;
    first.beat();
    expect(sentFirst.map((record) => [record.event, record.basis, record.loadId, record.timeMs])).toEqual([
      ["otel_ts.page.crash.retracted", "revived", "load-1", T0 + 2000],
    ]);
    expect(one.liveMark?.isRevived()).toBe(true);
    one.stop();
    two.stop();
  });

  it("gives the crash of the last load the trace of its last action, through the live mark of the package", async () => {
    const local = fakeStorage();
    const session = fakeStorage();
    let id = 0;
    const liveMark = (timers: LiveMarkTimers) => ({ localStorage: local, sessionStorage: session, locks: null, openChannel: null, timers, randomId: () => `load-${++id}`, path: () => "/map", now: () => T0 + id * 1000 });
    const first = fakeTimers();
    const one = watchPageHealth({ send: () => {}, liveMark: liveMark(first.timers), errors: false });
    const span = trace.wrapSpanContext({ traceId: TRACE, spanId: SPAN, traceFlags: 1 });
    context.with(trace.setSpan(context.active(), span), () => one.liveMark?.action("zoom"));
    // A beat of the timer has no active span, and it does not remove the ids
    first.beat();

    // The first load ends with no clean end: the second load of the tab finds its mark in the storage
    const sent: PageHealthRecord[] = [];
    const two = watchPageHealth({ send: (records) => sent.push(...records), liveMark: liveMark(fakeTimers().timers), errors: false });
    await two.ready;
    expect(sent.map((record) => [record.event, record.loadId, record.traceId, record.spanId])).toEqual([["otel_ts.page.crash", "load-1", TRACE, SPAN]]);
    // The log record has the ids in the fields of OTLP, so a store opens the trace from the crash
    const log = toOtlpLogs(sent).resourceLogs?.[0]?.scopeLogs?.[0]?.logRecords?.[0];
    expect([log?.traceId, log?.spanId]).toEqual([TRACE, SPAN]);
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
    expect(sent.map((record) => [record.event, record.loadId, record.error?.message])).toEqual([["otel_ts.page.error", "load-9", "boom"]]);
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

  it("sends 20 errors of one task in one call with the buffer, and in 20 calls with no buffer", async () => {
    const callsOf = async (buffer: boolean): Promise<[records: number, last: boolean][]> => {
      const fake = fakeTarget();
      const calls: [number, boolean][] = [];
      const watch = watchPageHealth({ send: (records, { last }) => calls.push([records.length, last]), buffer, liveMark: false, errors: { target: fake.target } });
      for (let n = 0; n < 20; n++) fake.fire("error", { error: new Error(`error ${n}`) });
      await new Promise((resolve) => setTimeout(resolve, 5));
      watch.stop();
      return calls;
    };
    expect(await callsOf(true)).toEqual([[20, false]]);
    expect(await callsOf(false)).toEqual(Array.from({ length: 20 }, () => [1, false]));
  });

  it("sends the records that wait when the page hides, when it ends and at stop, and each record one time", async () => {
    for (const leave of [() => setVisibility("hidden"), () => window.dispatchEvent(new Event("pagehide")), undefined]) {
      const fake = fakeTarget();
      const calls: [string | undefined, boolean][] = [];
      const watch = watchPageHealth({ send: (records, { last }) => calls.push(...records.map((record): [string | undefined, boolean] => [record.error?.message, last])), buffer: true, liveMark: false, errors: { target: fake.target } });
      fake.fire("error", { error: new Error("late") });
      expect(calls).toEqual([]);
      (leave ?? watch.stop)();
      expect(calls).toEqual([["late", true]]);
      // The task of the buffer comes later and has no record
      await new Promise((resolve) => setTimeout(resolve, 5));
      watch.stop();
      window.dispatchEvent(new Event("pagehide"));
      expect(calls).toEqual([["late", true]]);
      setVisibility("visible");
    }
    resetVisibility();
  });

  it("sends each record one time and in order, for each sequence of errors, tasks and ends of the page", () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom("error", "task", "leave"), { maxLength: 40 }), (steps) => {
        const fake = fakeTarget();
        const tasks: (() => void)[] = [];
        let leave = (): void => {};
        const sent: string[] = [];
        const calls: number[] = [];
        const env = { nextTask: (task: () => void) => void tasks.push(task), onLeave: (listener: () => void) => ((leave = listener), () => (leave = () => {})) };
        const send = (records: readonly PageHealthRecord[]): void => {
          calls.push(records.length);
          sent.push(...records.map((record) => record.error!.message));
        };
        const watch = watchPageHealth({ send, buffer: env, liveMark: false, errors: { target: fake.target, maxPerLoad: 100 } });
        const fired: string[] = [];
        for (const step of steps) {
          if (step === "error") {
            fired.push(`e${fired.length}`);
            fake.fire("error", { error: new Error(fired.at(-1)) });
          } else if (step === "task") tasks.shift()?.();
          else leave();
          // One task waits at most, so the buffer never grows the queue of the page
          expect(tasks.length).toBeLessThanOrEqual(1);
        }
        watch.stop();
        expect(sent).toEqual(fired);
        expect(calls).not.toContain(0);
      }),
      { seed: seedOf("otel-ts page health: the buffer sends each record one time"), numRuns: 200 },
    );
  });

  it("sends the records of the stale marks before `ready`, also with the buffer", async () => {
    const local = fakeStorage();
    const session = fakeStorage();
    let id = 0;
    const liveMark = () => ({ localStorage: local, sessionStorage: session, locks: null, openChannel: null, timers: fakeTimers().timers, randomId: () => `load-${++id}`, now: () => T0 + id * 1000 });
    const one = watchPageHealth({ send: () => {}, liveMark: liveMark(), errors: false });
    await one.ready;
    const sent: string[] = [];
    const two = watchPageHealth({ send: (records) => sent.push(...records.map((record) => record.event)), buffer: { nextTask: () => {}, onLeave: () => () => {} }, liveMark: liveMark(), errors: false });
    await two.ready;
    expect(sent).toEqual(["otel_ts.page.crash"]);
    one.stop();
    two.stop();
  });

  it("starts nothing with no live mark and no capture", async () => {
    const sent: unknown[] = [];
    const watch = watchPageHealth({ send: (records) => sent.push(records), liveMark: false, errors: false });
    await watch.ready;
    expect([watch.liveMark, watch.errors, sent]).toEqual([undefined, undefined, []]);
    watch.stop();
  });
});

describe("toOtlpSpans", () => {
  const ROOT: PageSpan = { traceId: TRACE, spanId: SPAN, name: "user.click", kind: "internal", start: T0, end: T0 + 250, attributes: { "ui.action": "click", "url.path": "/map" } };
  const CHILD: PageSpan = {
    traceId: TRACE,
    spanId: "c".repeat(16),
    parentSpanId: SPAN,
    name: "map/tiles",
    kind: "client",
    start: T0 + 10,
    end: T0 + 200.5,
    error: true,
    attributes: { "rpc.method": "map/tiles", "url.path": "/map?q=secret#part", "user.text": "a private note", "http.request.body": "{}" },
  };
  const allow = new Set(["rpc.method", "ui.action", "url.path"]);
  const spansOf = (body: ReturnType<typeof toOtlpSpans>) => body.resourceSpans?.[0]?.scopeSpans?.[0]?.spans ?? [];
  const attributesOf = (attributes: Record<string, unknown>) => spansOf(toOtlpSpans([{ ...ROOT, attributes }], { attributes: allow }))[0]?.attributes;

  it("gives the body of POST /v1/traces with the ids, the parent, the kind, the times and the status of each span", () => {
    const body = toOtlpSpans([ROOT, CHILD], { attributes: allow, resource: { "service.name": "web" }, scope: "web-shim" });
    expect(body.resourceSpans?.[0]?.resource?.attributes).toEqual([{ key: "service.name", value: { stringValue: "web" } }]);
    expect(body.resourceSpans?.[0]?.scopeSpans?.[0]?.scope).toEqual({ name: "web-shim" });
    const [root, child] = spansOf(body);
    expect(root).toEqual({
      traceId: TRACE,
      spanId: SPAN,
      name: "user.click",
      kind: 1,
      startTimeUnixNano: nanosOf(T0),
      endTimeUnixNano: nanosOf(T0 + 250),
      attributes: [
        { key: "ui.action", value: { stringValue: "click" } },
        { key: "url.path", value: { stringValue: "/map" } },
      ],
      status: { code: 0 },
    });
    expect(child).toMatchObject({ traceId: TRACE, parentSpanId: SPAN, kind: 3, endTimeUnixNano: `${T0 + 200}500000`, status: { code: 2 } });
  });

  it("drops each attribute that is not on the allow-list, and cuts the query and the fragment of the path", () => {
    const body = toOtlpSpans([CHILD], { attributes: allow });
    expect(spansOf(body)[0]?.attributes).toEqual([
      { key: "rpc.method", value: { stringValue: "map/tiles" } },
      { key: "url.path", value: { stringValue: "/map" } },
    ]);
    expect(JSON.stringify(body)).not.toMatch(/private note|secret|http\.request\.body/);
    expect(spansOf(toOtlpSpans([CHILD], { attributes: new Set() }))[0]?.attributes).toEqual([]);
    expect(body.resourceSpans?.[0]?.scopeSpans?.[0]?.scope).toEqual({ name: PAGE_HEALTH_SCOPE });
  });

  it("keeps only text, finite numbers and booleans, and cuts a long text", () => {
    expect(attributesOf({ "rpc.method": "x".repeat(PAGE_SPAN_MAX_VALUE_CHARS + 50), "ui.action": 3, "url.path": true })).toEqual([
      { key: "rpc.method", value: { stringValue: "x".repeat(PAGE_SPAN_MAX_VALUE_CHARS) } },
      { key: "ui.action", value: { intValue: 3 } },
      { key: "url.path", value: { boolValue: true } },
    ]);
    expect(attributesOf({ "ui.action": 1.5 })).toEqual([{ key: "ui.action", value: { doubleValue: 1.5 } }]);
    expect(attributesOf({ "rpc.method": { nested: 1 }, "ui.action": Number.NaN, "url.path": ["/a"] })).toEqual([]);
  });

  it("ends a span that ends before its start at its start, and leaves out a span with a time that is not finite", () => {
    const [early] = spansOf(toOtlpSpans([{ ...ROOT, end: T0 - 5 }], { attributes: allow }));
    expect(early?.endTimeUnixNano).toBe(early?.startTimeUnixNano);
    const bad = [{ ...ROOT, start: Number.NaN }, { ...ROOT, end: Number.POSITIVE_INFINITY }, { ...ROOT, start: Number.MAX_VALUE }];
    expect(spansOf(toOtlpSpans([...bad, CHILD], { attributes: allow })).map((span) => span.spanId)).toEqual([CHILD.spanId]);
  });

  it("puts the attributes of the host on each span, outside the allow-list and with no cut", () => {
    const text = "The call lost its link. ".repeat(20);
    const added = (span: PageSpan) => ({ "enduser.id": "p1", ...(span.error ? { "exception.message": text, expected: true, tries: 2 } : {}) });
    const [root, child] = spansOf(toOtlpSpans([ROOT, CHILD], { attributes: allow, added }));
    expect(root?.attributes).toEqual([
      { key: "ui.action", value: { stringValue: "click" } },
      { key: "url.path", value: { stringValue: "/map" } },
      { key: "enduser.id", value: { stringValue: "p1" } },
    ]);
    expect(child?.attributes).toEqual([
      { key: "rpc.method", value: { stringValue: "map/tiles" } },
      { key: "url.path", value: { stringValue: "/map" } },
      { key: "enduser.id", value: { stringValue: "p1" } },
      { key: "exception.message", value: { stringValue: text } },
      { key: "expected", value: { boolValue: true } },
      { key: "tries", value: { intValue: 2 } },
    ]);
  });

  it("drops the value of the page also when the host gives its key with no value or with a number that is not finite", () => {
    const attributes = { "rpc.method": "admin", "ui.action": "admin", "url.path": "/map" };
    for (const none of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY]) {
      const host = { "rpc.method": none as number, "ui.action": "click" };
      expect(spansOf(toOtlpSpans([{ ...ROOT, attributes }], { attributes: allow, added: () => host }))[0]?.attributes).toEqual([
        { key: "url.path", value: { stringValue: "/map" } },
        { key: "ui.action", value: { stringValue: "click" } },
      ]);
    }
  });

  it("leaves out only the spans for which the function of the host throws, and gives one error record for them", async () => {
    const capture = captureTelemetry();
    logs.setGlobalLoggerProvider(capture.loggerProvider);
    try {
      const added = (span: PageSpan) => {
        if (span.name === "broken") throw new TypeError("id is not a text");
        if (span.error) throw new Error("no session");
        return { "enduser.id": "p1" };
      };
      expect(spansOf(toOtlpSpans([CHILD, ROOT, CHILD, { ...ROOT, name: "broken" }], { attributes: allow, added })).map((span) => span.spanId)).toEqual([ROOT.spanId]);
      const records = await capture.logRecords();
      expect(records.map((record) => [record.instrumentationScope.name, record.severityText, record.body, record.attributes["otel_ts.error.causes"]])).toEqual([
        [PAGE_HEALTH_SCOPE, "ERROR", expect.stringContaining("3 of 4 spans"), ["Error: no session", "TypeError: id is not a text"]],
      ]);
      toOtlpSpans([ROOT], { attributes: allow, added });
      expect(await capture.logRecords()).toHaveLength(1);
    } finally {
      logs.disable();
      await capture.shutdown();
    }
  });

  it("property: the page cannot change an attribute of the host, and each key comes one time", () => {
    const key = fc.constantFrom("rpc.method", "url.path", "enduser.id", "__proto__");
    const page = fc.dictionary(key, fc.string({ maxLength: 20 }));
    fc.assert(
      fc.property(page, page, (given, host) => {
        const allowed = new Set(["rpc.method", "url.path", "enduser.id"]);
        const [span] = spansOf(toOtlpSpans([{ ...ROOT, attributes: given }], { attributes: allowed, added: () => host }));
        const keys = (span?.attributes ?? []).map((pair) => pair.key);
        expect(new Set(keys).size).toBe(keys.length);
        for (const [name, value] of Object.entries(host)) expect(span?.attributes).toContainEqual({ key: name, value: { stringValue: value } });
      }),
      { seed: seedOf("page-health toOtlpSpans added") },
    );
  });

  it("property: no key outside the allow-list and no long text leaves the page", () => {
    const key = fc.constantFrom("rpc.method", "url.path", "ui.action", "user.text", "__proto__", "constructor");
    const attributes = fc.dictionary(key, fc.oneof(fc.anything(), fc.string({ minLength: 190, maxLength: 260 })));
    fc.assert(
      fc.property(attributes, fc.subarray(["rpc.method", "url.path", "ui.action"]), (given, listed) => {
        const [span] = spansOf(toOtlpSpans([{ ...ROOT, attributes: given }], { attributes: new Set(listed) }));
        for (const pair of span?.attributes ?? []) {
          expect(listed).toContain(pair.key);
          expect(pair.value?.stringValue?.length ?? 0).toBeLessThanOrEqual(PAGE_SPAN_MAX_VALUE_CHARS);
        }
      }),
      { seed: seedOf("page-health toOtlpSpans allow-list") },
    );
  });
});
