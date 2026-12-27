import { captureTelemetry, type OwnSdkTelemetryCapture } from "@mark1russell7/rigor-testkit/otel";
import { localDev } from "@mark1russell7/service";
import { context, SeverityNumber, SpanStatusCode, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COVERAGE_CHECK_ATTRIBUTES, COVERAGE_CHECK_SPAN, COVERAGE_CHECK_WINDOW_MS, type CoverageCheck, coverageCheck, type CoverageGate } from "./coverage-check.ts";
import { type CoverageFloor, coverageGateOf, coverageGateProblems, type CoverageGateConfig } from "./coverage-floor.ts";
import { logs, metrics, traces } from "./fixtures.test-util.ts";
import { declare } from "./index.ts";
import { SINK_METRICS, sinkMetrics } from "./metrics.ts";
import { logRows, pointRows, spanRows } from "./otlp.ts";
import { openStore, type Store } from "./store.ts";
import { startSink } from "../test/sink.test-util.ts";

const NOW = Date.UTC(2026, 11, 6, 12);
const HOUR = 60 * 60 * 1000;

const undo: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step();
});

const store = (): Store => {
  const opened = openStore(":memory:");
  undo.push(() => opened.close());
  return opened;
};

/** Four spans of the service api at the time `atMs`: the first `carried` spans carry the person */
const spansAt = (atMs: number, carried: number): ReturnType<typeof traces> =>
  traces([0, 1, 2, 3].map((i) => ({ trace: atMs + i, span: i + 1, startMs: atMs + i, durationMs: 1, ...(i < carried ? { attributes: { "enduser.id": "u1" } } : {}) })));

const PERSON: CoverageFloor = { service: "api", signal: "spans", key: "enduser.id", share: 0.75 };
const gateOf = (...floors: CoverageFloor[]): CoverageGateConfig => ({ floors });

describe("coverageCheck", () => {
  it("holds a share at its floor, and breaks when one more record drops the key", () => {
    const opened = store();
    opened.insert({ spans: spanRows(spansAt(NOW - 1000, 3)) });
    const good = coverageCheck(opened.db, NOW, gateOf(PERSON));
    expect(good).toEqual({ atMs: NOW, sinceMs: NOW - COVERAGE_CHECK_WINDOW_MS, readings: [{ floor: PERSON, records: 4, share: 0.75, holds: true }], breaks: [], overruns: [], budgets: [], limits: [], limitBreaks: [] });
    // The flip: the next hour has one span fewer with the person
    opened.insert({ spans: spanRows(spansAt(NOW + HOUR - 1000, 2)) });
    expect(coverageCheck(opened.db, NOW + HOUR, gateOf(PERSON)).breaks).toEqual([{ floor: PERSON, records: 4, share: 0.5, holds: false }]);
  });

  it("breaks each floor of a service with no record of the signal: silence is not a pass", () => {
    const opened = store();
    opened.insert({ spans: spanRows(spansAt(NOW - 1000, 4)) });
    const silent: CoverageFloor = { service: "web", signal: "spans", key: "trace_id", share: 0 };
    const noLogs: CoverageFloor = { service: "api", signal: "logs", key: "trace_id", share: 0 };
    expect(coverageCheck(opened.db, NOW, gateOf(PERSON, silent, noLogs)).breaks).toEqual([
      { floor: silent, records: 0, share: null, holds: false },
      { floor: noLogs, records: 0, share: null, holds: false },
    ]);
  });

  it("breaks a floor with the direction lower when a metric point carries a key of high cardinality", () => {
    const opened = store();
    opened.insert({ points: pointRows(metrics(NOW - 1000)) });
    const lower = (key: string): CoverageFloor => ({ service: "api", signal: "metrics", key, share: 0, better: "lower" });
    // One of the two points of the fixture carries the attribute `route`
    expect(coverageCheck(opened.db, NOW, gateOf(lower("enduser.id"), lower("route"))).breaks).toEqual([{ floor: lower("route"), records: 2, share: 0.5, holds: false }]);
  });

  it("reads the window of the gate, and each signal of a service", () => {
    const opened = store();
    opened.insert({ spans: spanRows(spansAt(NOW - 2 * HOUR, 4)), logs: logRows(logs([{ timeMs: NOW - 1000, severity: 9, body: "a", trace: 1 }])) });
    const logFloor: CoverageFloor = { service: "api", signal: "logs", key: "trace_id", share: 1 };
    expect(coverageCheck(opened.db, NOW, gateOf(PERSON, logFloor)).breaks.map(({ floor }) => floor)).toEqual([PERSON]);
    expect(coverageCheck(opened.db, NOW, { ...gateOf(PERSON, logFloor), windowMs: 3 * HOUR }).breaks).toEqual([]);
  });
});

describe("the gate as data", () => {
  it("reads a JSON text, and names each problem of a floor", () => {
    expect(coverageGateOf(JSON.stringify(gateOf(PERSON)))).toEqual(gateOf(PERSON));
    expect(() => coverageGateOf(`{"floors":[{"service":"","signal":"traces","key":"a\\"b","share":2,"better":"up"}],"windowMs":0}`)).toThrow(RangeError);
    const bad = { floors: [{ service: "", signal: "traces", key: 'a"b', share: 2, better: "up" }, 3], windowMs: 0 } as unknown as CoverageGateConfig;
    expect(coverageGateProblems(bad)).toEqual([
      "windowMs must be a positive finite number",
      "floor 0: service must be a text",
      "floor 0: signal must be one of spans, logs, metrics",
      expect.stringMatching(/^floor 0: each key of keys must have/),
      "floor 0: share must be a number from 0 to 1",
      "floor 0: better must be higher or lower",
      "floor 1 must be an object",
    ]);
    expect(coverageGateProblems(gateOf())).toEqual(["floors, budgets or limits must have one entry or more"]);
    expect(coverageGateProblems([] as unknown as CoverageGateConfig)).toEqual(["the gate of the coverage must be an object with floors"]);
    expect(coverageGateProblems({} as CoverageGateConfig)).toEqual(["floors must be a list"]);
    expect(coverageGateProblems(gateOf({ service: "api", signal: "metrics", key: "trace_id", share: 1 }))).toEqual(["floor 0: a metric point has no trace id of its own"]);
    expect(coverageGateProblems(gateOf(PERSON, { ...PERSON, share: 1 }))).toEqual(["two floors name api, spans and enduser.id"]);
    const many = Array.from({ length: 21 }, (_, i): CoverageFloor => ({ ...PERSON, key: `k${i}` }));
    expect(coverageGateProblems(gateOf(...many))).toEqual(["the floors of api name more than 20 keys"]);
  });

  it("stops the declaration of a service with a bad gate", () => {
    expect(() => declare({ port: 0, probePort: 0, profile: localDev, path: ":memory:", coverage: gateOf() })).toThrow(/floors, budgets or limits must have one entry/);
  });
});

describe("the telemetry of a check", () => {
  const captured = (): OwnSdkTelemetryCapture => {
    const manager = new AsyncLocalStorageContextManager().enable();
    context.setGlobalContextManager(manager);
    const capture = captureTelemetry();
    const unregister = capture.register();
    undo.push(async () => {
      unregister();
      await capture.shutdown();
      context.disable();
      manager.disable();
    });
    return capture;
  };
  const a = COVERAGE_CHECK_ATTRIBUTES;

  it("makes one span in a new trace, with the reads as its children and one WARN log record for each break", async () => {
    const capture = captured();
    const opened = store();
    opened.insert({ spans: spanRows(spansAt(NOW - 1000, 2)) });
    const silent: CoverageFloor = { service: "web", signal: "logs", key: "trace_id", share: 1 };
    trace.getTracer("test").startActiveSpan("request", (request) => {
      coverageCheck(opened.db, NOW, gateOf(PERSON, silent, { ...PERSON, key: "trace_id", share: 1 }));
      request.end();
    });
    const spans = await capture.spans();
    const check = spans.find((span) => span.name === COVERAGE_CHECK_SPAN);
    expect(check?.parentSpanContext).toBeUndefined();
    const request = spans.find((span) => span.name === "request");
    expect(check?.links.map((link) => link.context.spanId)).toEqual([request?.spanContext().spanId]);
    expect(check?.attributes).toMatchObject({ [a.floors]: 3, [a.breaks]: 2 });
    expect(spans.filter((span) => span.parentSpanContext?.spanId === check?.spanContext().spanId).length).toBeGreaterThan(0);
    const records = await capture.logRecords();
    expect(records.map((record) => [record.severityNumber, record.spanContext?.spanId])).toEqual([
      [SeverityNumber.WARN, check?.spanContext().spanId],
      [SeverityNumber.WARN, check?.spanContext().spanId],
    ]);
    expect(records[0]?.attributes).toMatchObject({ [a.service]: "api", [a.signal]: "spans", [a.key]: "enduser.id", [a.value]: 0.5, [a.limit]: 0.75, [a.records]: 4 });
    expect(records[1]?.attributes).toMatchObject({ [a.service]: "web", [a.signal]: "logs", [a.records]: 0 });
    expect(records[1]?.attributes).not.toHaveProperty(a.value);
    expect(String(records[1]?.body)).toContain("has no logs");
  });

  it("fails its span and gives an ERROR log record when the read throws, and the error passes through", async () => {
    const capture = captured();
    const opened = openStore(":memory:");
    opened.close();
    expect(() => coverageCheck(opened.db, NOW, gateOf(PERSON))).toThrow();
    const span = (await capture.spans()).find((candidate) => candidate.name === COVERAGE_CHECK_SPAN);
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    expect(span?.attributes["error.type"]).toBe("Error");
    const records = await capture.logRecords();
    expect(records.map((record) => [record.severityNumber, record.spanContext?.spanId])).toEqual([[SeverityNumber.ERROR, span?.spanContext().spanId]]);
  });
});

describe("the metrics of the floors", () => {
  const valuesOf = async (opened: Store, last: () => CoverageCheck | null, at: number): Promise<Map<string, number>> =>
    new Map((await sinkMetrics(() => opened, () => at, undefined, last).readings(at)).readings.map((reading) => [reading.series, reading.value]));

  it("gives the breaks, the share of each floor and the age of the newest check, and no value before it", async () => {
    const opened = store();
    opened.insert({ spans: spanRows(spansAt(NOW - 1000, 2)) });
    const before = await valuesOf(opened, () => null, NOW);
    expect([...before.keys()].filter((series) => series.startsWith("otel_sink.coverage."))).toEqual([]);
    const check = coverageCheck(opened.db, NOW, gateOf(PERSON, { ...PERSON, service: "web" }));
    const after = await valuesOf(opened, () => check, NOW + 5000);
    expect(after.get(SINK_METRICS.coverageBreaks)).toBe(2);
    expect(after.get(SINK_METRICS.coverageAge)).toBe(5);
    // The silent service web has no share
    expect([...after].filter(([series]) => series.startsWith(SINK_METRICS.coverageShare))).toEqual([
      [`${SINK_METRICS.coverageShare}{otel_sink.coverage.key="enduser.id",otel_sink.coverage.service="api",otel_sink.coverage.signal="spans"}`, 0.5],
    ]);
  });
});

describe("the worker of the check", () => {
  const start = async (coverage: CoverageGateConfig | undefined, onCoverageCheck?: (check: CoverageCheck) => void): Promise<string> => {
    const { life, port } = await startSink({ profile: localDev, path: ":memory:", now: () => NOW, coverage, coverageCheckEverySeconds: 0.05, onCoverageCheck });
    undo.push(async () => {
      await life.shutdown("the test ended");
    });
    return `http://127.0.0.1:${String(port)}`;
  };
  const post = (url: string, body: unknown): Promise<Response> => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("breaks before the records come, holds after them, and answers with the newest check", async () => {
    const onCheck = vi.fn<(check: CoverageCheck) => void>();
    const url = await start(gateOf(PERSON), onCheck);
    await vi.waitFor(() => expect(onCheck.mock.lastCall?.[0].breaks).toHaveLength(1), { timeout: 5000 });
    await post(`${url}/v1/traces`, spansAt(NOW - 1000, 4));
    await vi.waitFor(() => expect(onCheck.mock.lastCall?.[0].breaks).toEqual([]), { timeout: 5000 });
    const gate = (await (await fetch(`${url}/api/coverage/floors`)).json()) as CoverageGate;
    expect(gate.floors).toEqual([PERSON]);
    expect(gate.last).toMatchObject({ atMs: NOW, breaks: [], readings: [{ records: 4, share: 1, holds: true }] });
  });

  it("has no floor and no worker by default", async () => {
    const url = await start(undefined);
    expect(await (await fetch(`${url}/api/coverage/floors`)).json()).toEqual({ floors: [], last: null });
  });
});
