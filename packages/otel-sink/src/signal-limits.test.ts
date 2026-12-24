import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { localDev } from "@mark1russell7/service";
import { context, SeverityNumber } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { METRIC_OTEL_SDK_PROCESSOR_LOG_PROCESSED, METRIC_OTEL_SDK_PROCESSOR_SPAN_PROCESSED } from "@opentelemetry/semantic-conventions/incubating";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COVERAGE_CHECK_ATTRIBUTES, COVERAGE_CHECK_SPAN, type CoverageCheck, coverageCheck } from "./coverage-check.ts";
import { coverageGateOf, coverageGateProblems, type CoverageGateConfig } from "./coverage-floor.ts";
import type { ExportLagReading } from "./export-lag.ts";
import { nanos, type SpanSpec, traces } from "./fixtures.test-util.ts";
import { SINK_METRICS, sinkMetrics } from "./metrics.ts";
import { type MetricsExport, pointRows, spanRows } from "./otlp.ts";
import { LOSS_METRICS, MAX_SIGNAL_LIMITS, SIGNAL_MEASURES, type SignalLimit } from "./signal-limits.ts";
import { openStore, type Store } from "./store.ts";
import { startSink } from "../test/sink.test-util.ts";

const NOW = Date.UTC(2026, 11, 6, 12);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A time in the window of the traces, which ends 5 minutes before the check */
const T = NOW - 30 * MINUTE;

const undo: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step();
});

const store = (): Store => {
  const opened = openStore(":memory:");
  undo.push(() => opened.close());
  return opened;
};

/** One point of a counter of losses. `startMs` with null makes a point of the delta temporality. */
interface LossPoint {
  readonly timeMs: number;
  readonly value: number;
  readonly startMs?: number | null;
  readonly errorType?: string | null;
  readonly metric?: string;
  readonly instance?: string;
}

/** This function gives an export with the points of the counters of the batch processors of the service `api`. */
const losses = (...list: readonly LossPoint[]): MetricsExport => ({
  resourceMetrics: list.map(({ timeMs, value, startMs = T - 2 * HOUR, errorType = "queue_full", metric = LOSS_METRICS["lost.spans"], instance = "a" }) => ({
    resource: { attributes: Object.entries({ "service.name": "api", "service.instance.id": instance }).map(([key, text]) => ({ key, value: { stringValue: text } })) },
    scopeMetrics: [
      {
        metrics: [
          {
            name: metric,
            unit: "{span}",
            sum: {
              isMonotonic: true,
              aggregationTemporality: startMs === null ? 1 : 2,
              dataPoints: [
                {
                  timeUnixNano: nanos(timeMs),
                  ...(startMs === null ? {} : { startTimeUnixNano: nanos(startMs) }),
                  asInt: String(value),
                  attributes: errorType === null ? [] : [{ key: "error.type", value: { stringValue: errorType } }],
                },
              ],
            },
          },
        ],
      },
    ],
  })),
});

/** Each limit of the gate of a service `api` that calls a service `db` */
const LIMITS: readonly SignalLimit[] = [
  { measure: "cross_service.traces", limit: 2 },
  { service: "api", measure: "deep.share", limit: 1 },
  { service: "db", measure: "orphans.share", limit: 0 },
  { service: "api", measure: "lost.spans", limit: 0 },
  { service: "api", measure: "lost.logs", limit: 5 },
  { service: "api", measure: "lag.spans", limit: 60 },
];
const gateOf = (...limits: SignalLimit[]): CoverageGateConfig => ({ floors: [], limits });
const GATE = gateOf(...LIMITS);
const lagOf = (longestMs: number): ExportLagReading[] => [{ service: "api", signal: "spans", lastMs: 0, longestMs }];

/** Two good traces: a request of `api` with a child span, which is the parent of a span of `db` */
const goodSpans = (): SpanSpec[] =>
  [1, 2].flatMap((trace) => [
    { trace, span: 1, startMs: T, durationMs: 9 },
    { trace, span: 2, parent: 1, startMs: T + 1, durationMs: 5 },
    { trace, span: 3, parent: 2, startMs: T + 2, durationMs: 1, service: "db" },
  ]);

/** This function checks a store with the spans and the losses, and gives the measures of the broken limits. */
const brokenOf = (spans: readonly SpanSpec[], points: readonly LossPoint[] = [], lagMs = 1000): string[] => {
  const opened = store();
  opened.insert({ spans: spanRows(traces(spans)), points: pointRows(losses(...points)) });
  return coverageCheck(opened.db, NOW, GATE, lagOf(lagMs)).limitBreaks.map(({ limit }) => limit.measure);
};

describe("the limits of the telemetry", () => {
  it("hold for two services with whole traces, no lost record and fast exports", () => {
    const opened = store();
    opened.insert({ spans: spanRows(traces(goodSpans())) });
    const check = coverageCheck(opened.db, NOW, GATE, lagOf(1000));
    expect(check.limitBreaks).toEqual([]);
    expect(check.limits.map(({ value, unit, better, holds }) => [value, unit, better, holds])).toEqual([
      [2, "{trace}", "higher", true],
      [1, "1", "higher", true],
      [0, "1", "lower", true],
      [0, "{span}", "lower", true],
      [0, "{log_record}", "lower", true],
      [1, "s", "lower", true],
    ]);
  });

  it("breaks on one planted fault of each reading, and only its own limit", () => {
    // The calls of one trace of three have no child span
    expect(brokenOf([...goodSpans(), { trace: 3, span: 1, startMs: T, durationMs: 9 }])).toEqual(["deep.share"]);
    // The second service starts a trace of its own
    expect(brokenOf([...goodSpans().slice(0, 5), { trace: 9, span: 3, startMs: T, durationMs: 1, service: "db" }])).toEqual(["cross_service.traces"]);
    // The caller did not export the parent of the span of db
    expect(brokenOf([...goodSpans(), { trace: 1, span: 4, parent: 99, startMs: T, durationMs: 1, service: "db" }])).toEqual(["orphans.share"]);
    expect(brokenOf(goodSpans(), [{ timeMs: T, value: 1 }])).toEqual(["lost.spans"]);
    expect(brokenOf(goodSpans(), [{ timeMs: T, value: 6, metric: LOSS_METRICS["lost.logs"] }])).toEqual(["lost.logs"]);
    expect(brokenOf(goodSpans(), [], 60_001)).toEqual(["lag.spans"]);
  });

  it("breaks each limit of the traces of a silent service, and holds a limit of a lag with no export", () => {
    const opened = store();
    const check = coverageCheck(opened.db, NOW, GATE);
    expect(check.limitBreaks.map(({ limit, value }) => [limit.measure, value])).toEqual([
      ["cross_service.traces", 0],
      ["deep.share", null],
      ["orphans.share", null],
    ]);
    expect(check.limits.at(-1)).toMatchObject({ value: null, holds: true });
  });

  it("does not read the spans of the last 5 minutes, because their parents can arrive later", () => {
    const late: SpanSpec = { trace: 1, span: 4, parent: 99, startMs: NOW - MINUTE, durationMs: 1, service: "db" };
    expect(brokenOf([...goodSpans(), late])).toEqual([]);
  });
});

describe("the count of the lost records", () => {
  it("reads the counters of the conventions", () => {
    expect(LOSS_METRICS).toEqual({ "lost.spans": METRIC_OTEL_SDK_PROCESSOR_SPAN_PROCESSED, "lost.logs": METRIC_OTEL_SDK_PROCESSOR_LOG_PROCESSED });
  });

  const lost = (...points: LossPoint[]): number | null => {
    const opened = store();
    opened.insert({ points: pointRows(losses(...points)) });
    return coverageCheck(opened.db, NOW, gateOf({ service: "api", measure: "lost.spans", limit: 0 })).limits[0]?.value ?? null;
  };

  it("is the increase in the window, with the point before the window as its base", () => {
    expect(lost({ timeMs: NOW - HOUR - MINUTE, value: 40 }, { timeMs: T, value: 40 }, { timeMs: T + MINUTE, value: 43 })).toBe(3);
    expect(lost({ timeMs: NOW - HOUR - MINUTE, value: 40 }, { timeMs: T, value: 40 })).toBe(0);
  });

  it("counts a new series, a new start and a drop of the value from 0", () => {
    expect(lost({ timeMs: T, value: 4 })).toBe(4);
    expect(lost({ timeMs: T, value: 4 }, { timeMs: T + MINUTE, value: 6, startMs: T + 1 })).toBe(10);
    expect(lost({ timeMs: T, value: 4 }, { timeMs: T + MINUTE, value: 1 })).toBe(5);
  });

  it("adds the instances, the causes and the points of the delta temporality", () => {
    expect(lost({ timeMs: T, value: 4 }, { timeMs: T, value: 2, instance: "b" }, { timeMs: T, value: 1, errorType: "Error" })).toBe(7);
    expect(lost({ timeMs: T, value: 4, startMs: null }, { timeMs: T + MINUTE, value: 6, startMs: null })).toBe(10);
  });

  it("leaves out the records that the processor passed, and the points outside the window", () => {
    expect(lost({ timeMs: T, value: 900, errorType: null })).toBe(0);
    expect(lost({ timeMs: NOW - HOUR - 1, value: 4 }, { timeMs: NOW, value: 9 })).toBe(0);
  });
});

describe("the limits as data", () => {
  it("reads a JSON text, and names each problem of a limit", () => {
    expect(coverageGateOf(JSON.stringify(GATE))).toEqual(GATE);
    const problems = (limits: unknown): string[] => coverageGateProblems({ floors: [], limits } as CoverageGateConfig);
    expect(problems([])).toEqual(["floors, budgets or limits must have one entry or more"]);
    expect(problems("all")[0]).toBe("limits must be a list");
    expect(problems([3, { measure: "lost.spans", limit: -1 }, { measure: "cross_service.traces", service: "api", limit: 1 }])).toEqual([
      "limit 0 must be an object",
      "limit 1: service must be a text",
      "limit 1: limit must be a number from 0",
      "limit 2: cross_service.traces reads all the traces, so it has no service",
    ]);
    expect(problems([{ measure: "lost", service: "api", limit: 1 }])).toEqual([`limit 0: measure must be one of ${SIGNAL_MEASURES.map(({ id }) => id).join(", ")}`]);
    expect(problems([LIMITS[1], { ...LIMITS[1], limit: 0 }])).toEqual(["limit 1: another limit names the same measure and service"]);
    expect(problems(Array.from({ length: MAX_SIGNAL_LIMITS + 1 }, () => LIMITS[1]))).toEqual([`limits has more than ${MAX_SIGNAL_LIMITS} entries`]);
  });
});

describe("the telemetry of the limits", () => {
  it("gives one WARN log record for each broken limit in the trace of the check, and the metric of the count", async () => {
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
    const opened = store();
    opened.insert({ points: pointRows(losses({ timeMs: T, value: 3 })) });
    const check = coverageCheck(opened.db, NOW, gateOf({ service: "api", measure: "lost.spans", limit: 2 }, { service: "web", measure: "deep.share", limit: 0.5 }));
    const a = COVERAGE_CHECK_ATTRIBUTES;
    const span = (await capture.spans()).find((candidate) => candidate.name === COVERAGE_CHECK_SPAN);
    expect(span?.attributes).toMatchObject({ [a.breaks]: 0, [a.limitBreaks]: 2 });
    const records = await capture.logRecords();
    expect(records.map((record) => [record.severityNumber, record.spanContext?.spanId])).toEqual([
      [SeverityNumber.WARN, span?.spanContext().spanId],
      [SeverityNumber.WARN, span?.spanContext().spanId],
    ]);
    expect(records[0]?.body).toBe("The measure lost.spans of the service api is 3 {span}. The limit is 2 (lower is better).");
    expect(records[0]?.attributes).toMatchObject({ [a.service]: "api", [a.measure]: "lost.spans", [a.value]: 3, [a.limit]: 2 });
    expect(records[1]?.attributes).toMatchObject({ [a.service]: "web", [a.measure]: "deep.share" });
    expect(records[1]?.attributes).not.toHaveProperty(a.value);
    const { readings } = await sinkMetrics(() => opened, () => NOW, undefined, () => check).readings(NOW);
    expect(readings.find(({ series }) => series === SINK_METRICS.limitBreaks)?.value).toBe(2);
  });
});

describe("the worker of the check", () => {
  it("breaks the limit of a lag one time for one slow export, and answers with the limits", async () => {
    const checks: CoverageCheck[] = [];
    const gate = gateOf({ service: "api", measure: "lag.spans", limit: 60 });
    const { life, port } = await startSink({ profile: localDev, path: ":memory:", now: () => NOW, coverage: gate, coverageCheckEverySeconds: 0.05, onCoverageCheck: (check) => checks.push(check) });
    undo.push(async () => {
      await life.shutdown("the test ended");
    });
    const url = `http://127.0.0.1:${String(port)}`;
    const reply = await fetch(`${url}/v1/traces`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(traces([{ trace: 1, span: 1, startMs: NOW - 90_000, durationMs: 0 }])) });
    expect(reply.status).toBe(200);
    await vi.waitFor(() => expect(checks.findIndex(({ limitBreaks }) => limitBreaks.length > 0)).toBeGreaterThanOrEqual(0), { timeout: 5000 });
    const broken = checks.findIndex(({ limitBreaks }) => limitBreaks.length > 0);
    expect(checks[broken]?.limitBreaks[0]).toMatchObject({ value: 90, holds: false });
    await vi.waitFor(() => expect(checks.length).toBeGreaterThan(broken + 1), { timeout: 5000 });
    expect(checks[broken + 1]?.limitBreaks).toEqual([]);
    expect(await (await fetch(`${url}/api/coverage/floors`)).json()).toMatchObject({ limits: gate.limits, last: { limits: [{ limit: gate.limits?.[0], unit: "s" }] } });
  });
});
