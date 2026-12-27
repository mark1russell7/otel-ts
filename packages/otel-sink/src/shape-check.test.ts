import { captureTelemetry, type OwnSdkTelemetryCapture } from "@mark1russell7/rigor-testkit/otel";
import { context, SeverityNumber, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { afterEach, describe, expect, it } from "vitest";
import { traces, type SpanSpec } from "./fixtures.test-util.ts";
import { SINK_METRICS, sinkMetrics } from "./metrics.ts";
import { spanRows } from "./otlp.ts";
import {
  lastShapeRun,
  SHAPE_CHECK_ATTRIBUTES,
  SHAPE_CHECK_EVERY_MS,
  SHAPE_CHECK_LAG_MS,
  SHAPE_CHECK_WINDOW_MS,
  SHAPE_RECORD_KEEP,
  SHAPE_CHECK_SPAN,
  shapeCheck,
  shapeRecord,
  shapeRuns,
} from "./shape-check.ts";
import { TRACE_SHAPE_MEASURES } from "./shape.ts";
import { openStore, type Store } from "./store.ts";

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 1);
/** The time of the check of day `d`: the window of the check is day `d` */
const checkAt = (d: number): number => T0 + (d + 1) * DAY + SHAPE_CHECK_LAG_MS;

let open: Store[] = [];
const store = (): Store => {
  const opened = openStore(":memory:");
  open.push(opened);
  return opened;
};
afterEach(() => {
  for (const opened of open) opened.close();
  open = [];
});

let nextTrace = 1;
/** Four traces of a service on day `d`: with two spans each when `deep`, else with one span each. The default service is api. */
const day = (d: number, deep: boolean, service = "api"): SpanSpec[] =>
  [0, 1, 2, 3].flatMap((i) => {
    const trace = nextTrace++;
    const startMs = T0 + d * DAY + i * 60_000;
    const root: SpanSpec = { trace, span: trace * 10, startMs, durationMs: 50, service };
    return deep ? [root, { trace, span: trace * 10 + 1, parent: trace * 10, startMs: startMs + 1, durationMs: 10, service }] : [root];
  });

/**
 * Four requests from web to api on day `d`: the CLIENT span of web, then the SERVER span of api with one child span.
 * With `lost: "parent"`, web does not export its span. With `lost: "header"`, web sends no `traceparent`, so api starts
 * a trace of its own. With `lost: "child"`, api makes no span for its work.
 */
const calls = (d: number, lost?: "parent" | "header" | "child"): SpanSpec[] =>
  [0, 1, 2, 3].flatMap((i) => {
    const trace = nextTrace++;
    const span = trace * 10;
    const startMs = T0 + d * DAY + i * 60_000;
    const served = lost === "header" ? nextTrace++ : trace;
    return [
      ...(lost === "parent" ? [] : [{ trace, span, startMs, durationMs: 50, service: "web" }]),
      { trace: served, span: span + 1, startMs: startMs + 1, durationMs: 40, service: "api", ...(lost === "header" ? {} : { parent: span }) },
      ...(lost === "child" ? [] : [{ trace: served, span: span + 2, parent: span + 1, startMs: startMs + 2, durationMs: 10, service: "api" }]),
    ];
  });

const add = (opened: Store, spans: readonly SpanSpec[]): void => {
  opened.insert({ spans: spanRows(traces(spans)) });
};

/** The value of each series of the metrics of the sink at the time `at` */
const valuesOf = async (metrics: ReturnType<typeof sinkMetrics>, at: number): Promise<Map<string, number>> =>
  new Map((await metrics.readings(at)).readings.map((reading) => [reading.series, reading.value]));

describe("shapeCheck", () => {
  it("keeps one run for each window of a day, and no run before its time", () => {
    const opened = store();
    add(opened, day(0, true));
    const first = shapeCheck(opened.db, checkAt(0));
    expect(first.run?.at).toBe(new Date(T0 + DAY).toISOString());
    expect(first.run?.readings.find((reading) => reading.measure === "deep.share")).toEqual({ service: "api", measure: "deep.share", value: 1 });
    expect(lastShapeRun(opened.db)).toBe(T0 + DAY);
    // One hour later, and after a restart of the sink: the newest run is too recent
    expect(shapeCheck(opened.db, checkAt(0) + 60 * 60 * 1000).run).toBeNull();
    expect(shapeCheck(opened.db, checkAt(0)).run).toBeNull();
    // The next day: a new run, whose window starts at the end of the window of the first run
    add(opened, day(1, true));
    const second = shapeCheck(opened.db, checkAt(1));
    expect(second.run?.at).toBe(new Date(T0 + 2 * DAY).toISOString());
    expect(shapeRuns(opened.db).map((run) => run.at)).toEqual([first.run?.at, second.run?.at]);
    expect(SHAPE_CHECK_WINDOW_MS).toBe(SHAPE_CHECK_EVERY_MS);
  });

  it("keeps no row for a window with no spans", () => {
    const opened = store();
    const check = shapeCheck(opened.db, checkAt(0));
    expect(check.run).toEqual({ at: new Date(T0 + DAY).toISOString(), readings: [] });
    expect(check).toMatchObject({ runs: 0, lastMs: null, verdicts: [], losses: [] });
  });

  it("holds the share of deep traces for a week, then fails its drop", () => {
    const opened = store();
    for (let d = 0; d < 7; d++) {
      add(opened, day(d, true));
      const check = shapeCheck(opened.db, checkAt(d));
      expect(check.losses).toEqual([]);
    }
    add(opened, day(7, false));
    const check = shapeCheck(opened.db, checkAt(7));
    expect(check.runs).toBe(8);
    const lost = check.losses.map((verdict) => [verdict.service, verdict.measure, verdict.ratchet.value]);
    expect(lost).toContainEqual(["api", "deep.share", 0]);
    expect(lost).toContainEqual(["api", "spans_per_trace.p50", 1]);
    // The record gives the same state, and writes nothing
    expect(shapeRecord(opened.db).losses).toEqual(check.losses);
    expect(shapeRuns(opened.db)).toHaveLength(8);
  });

  it.each([
    ["parent", ["spans_per_trace.p50", "spans_per_trace.p90", "cross_service.share", "orphans.share"]],
    ["header", ["spans_per_trace.p50", "spans_per_trace.p90", "cross_service.share"]],
    ["child", ["spans_per_trace.p50", "spans_per_trace.p90"]],
  ] as const)("holds the traces across two services for a week, then fails a lost %s", (lost, measures) => {
    const opened = store();
    for (let d = 0; d < 7; d++) {
      add(opened, calls(d));
      expect(shapeCheck(opened.db, checkAt(d)).losses).toEqual([]);
    }
    add(opened, calls(7, lost));
    const check = shapeCheck(opened.db, checkAt(7));
    const ofApi = check.losses.filter((verdict) => verdict.service === "api" && !verdict.quiet).map((verdict) => verdict.measure);
    expect(ofApi).toEqual(measures);
  });

  it("gives the losses and the age of the record as metrics", async () => {
    const opened = store();
    let clock = checkAt(0);
    const metrics = sinkMetrics(() => opened, () => clock);
    const empty = await valuesOf(metrics, clock);
    expect(empty.get(SINK_METRICS.shapeLosses)).toBe(0);
    expect(empty.has(SINK_METRICS.shapeAge)).toBe(false);
    for (let d = 0; d < 5; d++) add(opened, day(d, true));
    for (let d = 0; d < 5; d++) shapeCheck(opened.db, checkAt(d));
    add(opened, day(5, false));
    shapeCheck(opened.db, checkAt(5));
    clock = checkAt(5) + 1000;
    const reading = await valuesOf(metrics, clock);
    expect(reading.get(SINK_METRICS.shapeLosses)).toBeGreaterThanOrEqual(1);
    // The window of the newest run ended at the start of day 6: the age is the lag of the check and 1 s
    expect(reading.get(SINK_METRICS.shapeAge)).toBe((SHAPE_CHECK_LAG_MS + 1000) / 1000);
  });

  it("fails each measure of a service that stops its traces after a week, and counts them in the metric", async () => {
    const opened = store();
    let clock = checkAt(0);
    const metrics = sinkMetrics(() => opened, () => clock);
    for (let d = 0; d < 7; d++) {
      add(opened, [...day(d, true), ...day(d, true, "web")]);
      expect(shapeCheck(opened.db, checkAt(d)).losses).toEqual([]);
    }
    // The exporter of api breaks on day 7. The run of day 7 has the readings of web only.
    add(opened, day(7, true, "web"));
    const check = shapeCheck(opened.db, checkAt(7));
    expect(check.run?.readings.map((reading) => reading.service)).not.toContain("api");
    expect(check.losses.map((verdict) => [verdict.service, verdict.measure])).toEqual(TRACE_SHAPE_MEASURES.map((measure) => ["api", measure.id]));
    expect(check.losses.map((verdict) => [verdict.quiet, verdict.silentRuns, verdict.ratchet.state])).toEqual(TRACE_SHAPE_MEASURES.map(() => [true, 1, "hold"]));
    clock = checkAt(7) + 1000;
    expect((await valuesOf(metrics, clock)).get(SINK_METRICS.shapeLosses)).toBe(TRACE_SHAPE_MEASURES.length);
    // The other side: api sends traces again on day 8, and the record has no loss
    add(opened, [...day(8, true), ...day(8, true, "web")]);
    expect(shapeCheck(opened.db, checkAt(8)).losses).toEqual([]);
  });

  it("keeps the newest runs only", () => {
    const opened = store();
    const insert = opened.db.prepare("INSERT INTO shape_runs (at_ms, service, measure, value) VALUES (?, 'api', 'deep.share', 1)");
    for (let i = 0; i < SHAPE_RECORD_KEEP + 5; i++) insert.run(T0 - (SHAPE_RECORD_KEEP + 5 - i) * DAY);
    add(opened, day(0, true));
    expect(shapeCheck(opened.db, checkAt(0)).run).not.toBeNull();
    const count = opened.db.prepare("SELECT COUNT(DISTINCT at_ms) AS n FROM shape_runs").get();
    expect(Number(count?.["n"])).toBe(SHAPE_RECORD_KEEP);
    expect(shapeRuns(opened.db, 3).map((run) => Date.parse(run.at))).toEqual([T0 - 2 * DAY, T0 - DAY, T0 + DAY]);
  });

  it("refuses an option that is not a positive number, and a bad limit of the runs", () => {
    const opened = store();
    expect(() => shapeCheck(opened.db, checkAt(0), { everyMs: 0 })).toThrow(/everyMs is 0/);
    expect(() => shapeCheck(opened.db, checkAt(0), { lagMs: Number.NaN })).toThrow(/lagMs is NaN/);
    expect(() => shapeRuns(opened.db, 0)).toThrow(/the limit of the runs is 0/);
  });
});

describe("the telemetry of a check", () => {
  const stops: (() => void | Promise<void>)[] = [];
  afterEach(async () => {
    for (const stop of stops.splice(0).reverse()) await stop();
  });

  /** This function registers a capture and a context manager, and removes them after the test. */
  const captured = (): OwnSdkTelemetryCapture => {
    const manager = new AsyncLocalStorageContextManager().enable();
    context.setGlobalContextManager(manager);
    const capture = captureTelemetry();
    const unregister = capture.register();
    stops.push(async () => {
      unregister();
      await capture.shutdown();
      context.disable();
      manager.disable();
    });
    return capture;
  };

  const a = SHAPE_CHECK_ATTRIBUTES;

  it("makes one span in a new trace for each check, with the reads of the store as its children", async () => {
    const capture = captured();
    const opened = store();
    add(opened, day(0, true));
    // A tick of a loop is not a part of the work that is active: the check starts a new trace.
    trace.getTracer("test").startActiveSpan("request", (request) => {
      shapeCheck(opened.db, checkAt(0));
      request.end();
    });
    shapeCheck(opened.db, checkAt(0) + 60 * 60 * 1000);
    const spans = await capture.spans();
    const checks = spans.filter((span) => span.name === SHAPE_CHECK_SPAN);
    expect(checks.map((span) => [span.kind, span.parentSpanContext?.spanId, span.status.code])).toEqual([
      [SpanKind.INTERNAL, undefined, SpanStatusCode.UNSET],
      [SpanKind.INTERNAL, undefined, SpanStatusCode.UNSET],
    ]);
    const request = spans.find((span) => span.name === "request");
    expect(checks[0]?.spanContext().traceId).not.toBe(request?.spanContext().traceId);
    expect(checks.map((span) => span.links.map((link) => link.context.spanId))).toEqual([[request?.spanContext().spanId], []]);
    expect(checks.map((span) => [span.attributes[a.kept], span.attributes[a.readings], span.attributes[a.runs], span.attributes[a.losses]])).toEqual([
      [true, TRACE_SHAPE_MEASURES.length, 1, 0],
      [false, 0, 1, 0],
    ]);
    // Each check is a deep trace: the SQLite reads of the check are its children.
    for (const check of checks) {
      const children = spans.filter((span) => span.parentSpanContext?.spanId === check.spanContext().spanId);
      expect(children.length).toBeGreaterThan(0);
      expect(children.every((span) => span.spanContext().traceId === check.spanContext().traceId)).toBe(true);
    }
    expect((await capture.logRecords()).filter((record) => record.severityNumber !== undefined && record.severityNumber >= SeverityNumber.WARN)).toEqual([]);
  });

  it("gives one WARN log record for each loss of a new run, in the trace of the check, and none for a check with no new run", async () => {
    const capture = captured();
    const opened = store();
    for (let d = 0; d < 7; d++) {
      add(opened, day(d, true));
      shapeCheck(opened.db, checkAt(d));
    }
    expect(await capture.logRecords()).toEqual([]);
    add(opened, day(7, false));
    const check = shapeCheck(opened.db, checkAt(7));
    expect(check.losses.length).toBeGreaterThan(0);
    // One hour later: no new run, thus no new record of the same losses
    shapeCheck(opened.db, checkAt(7) + 60 * 60 * 1000);
    const records = await capture.logRecords();
    expect(records).toHaveLength(check.losses.length);
    const span = (await capture.spans()).filter((s) => s.name === SHAPE_CHECK_SPAN).at(-2);
    expect(span?.attributes[a.losses]).toBe(check.losses.length);
    for (const record of records) {
      expect(record.severityNumber).toBe(SeverityNumber.WARN);
      expect(record.spanContext?.spanId).toBe(span?.spanContext().spanId);
    }
    expect(records.map((record) => [record.attributes[a.service], record.attributes[a.measure], record.attributes[a.quiet]])).toEqual(
      check.losses.map((verdict) => [verdict.service, verdict.measure, false]),
    );
    const deep = records.find((record) => record.attributes[a.measure] === "deep.share");
    expect(deep?.attributes).toMatchObject({ [a.service]: "api", [a.value]: 0, [a.state]: "loss" });
    expect(typeof deep?.attributes[a.limit]).toBe("number");
    expect(String(deep?.body)).toContain("deep.share");
  });

  it("names a quiet service in the record of its loss", async () => {
    const capture = captured();
    const opened = store();
    for (let d = 0; d < 7; d++) {
      add(opened, [...day(d, true), ...day(d, true, "web")]);
      shapeCheck(opened.db, checkAt(d));
    }
    add(opened, day(7, true, "web"));
    shapeCheck(opened.db, checkAt(7));
    const records = await capture.logRecords();
    expect(records).toHaveLength(TRACE_SHAPE_MEASURES.length);
    expect(records.every((record) => record.attributes[a.service] === "api" && record.attributes[a.quiet] === true)).toBe(true);
    expect(String(records[0]?.body)).toContain("sent no traces");
  });

  it("fails its span and gives an ERROR log record with an error record when the check throws, and the error passes through", async () => {
    const capture = captured();
    const opened = openStore(":memory:");
    opened.close();
    expect(() => shapeCheck(opened.db, checkAt(0))).toThrow();
    const [span] = (await capture.spans()).filter((s) => s.name === SHAPE_CHECK_SPAN);
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    expect(span?.attributes["error.type"]).toBe("Error");
    expect(span?.events.map((event) => event.name)).toEqual(["exception"]);
    const records = await capture.logRecords();
    expect(records.map((record) => record.severityNumber)).toEqual([SeverityNumber.ERROR]);
    expect(records[0]?.spanContext?.spanId).toBe(span?.spanContext().spanId);
    expect(records[0]?.attributes["exception.type"]).toBe("Error");
    expect(records[0]?.attributes["otel_ts.error.record.id"]).toEqual(expect.any(String));
  });
});
