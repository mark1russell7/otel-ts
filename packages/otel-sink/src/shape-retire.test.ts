/**
 * The retire of a service from the shape record. The gate of the shape fails a service that stops its traces. A retire
 * says that the stop is on purpose, so the gate passes. A span of the service after the retire brings it back.
 */
import { localDev } from "@mark1russell7/service";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { afterEach, describe, expect, it } from "vitest";
import { traces, type SpanSpec } from "./fixtures.test-util.ts";
import { SINK_METRICS, sinkMetrics } from "./metrics.ts";
import { spanRows } from "./otlp.ts";
import { SHAPE_CHECK_LAG_MS, shapeCheck, shapeRecord } from "./shape-check.ts";
import { type TraceShapeRun, traceShapeRatchet } from "./shape-ratchet.ts";
import {
  MAX_RETIRE_REASON_LENGTH,
  MAX_RETIRE_SERVICE_LENGTH,
  retireShapeService,
  shapeRetirementProblems,
  shapeRetirements,
} from "./shape-retire.ts";
import { TRACE_SHAPE_MEASURES } from "./shape.ts";
import { openStore, type Store } from "./store.ts";
import { startSink } from "../test/sink.test-util.ts";

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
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
/** Four traces of a service on day `d` with two spans each, from 00:00 of that day */
const day = (d: number, service: string): SpanSpec[] =>
  [0, 1, 2, 3].flatMap((i) => {
    const trace = nextTrace++;
    const startMs = T0 + d * DAY + i * 60_000;
    return [
      { trace, span: trace * 10, startMs, durationMs: 50, service },
      { trace, span: trace * 10 + 1, parent: trace * 10, startMs: startMs + 1, durationMs: 10, service },
    ];
  });

/** The services send their traces on day `d`, and the check of that day runs. */
const oneDay = (opened: Store, d: number, ...services: string[]): ReturnType<typeof shapeCheck> => {
  const spans = services.flatMap((service) => day(d, service));
  if (spans.length > 0) opened.insert({ spans: spanRows(traces(spans)) });
  return shapeCheck(opened.db, checkAt(d));
};

/** A store with a week of api and web, and then a day of web only */
const stopped = (): Store => {
  const opened = store();
  for (let d = 0; d < 7; d++) oneDay(opened, d, "api", "web");
  oneDay(opened, 7, "web");
  return opened;
};

const servicesOf = (list: readonly { readonly service: string }[]): string[] => [...new Set(list.map((one) => one.service))];

describe("a retired service", () => {
  it("is no loss, while the same record with no retire gives the quiet loss", async () => {
    const kept = stopped();
    const opened = stopped();
    retireShapeService(opened.db, { service: "api", reason: "  the api moved into web  " }, checkAt(7) + HOUR);

    const without = shapeRecord(kept.db);
    expect(without.losses.map((verdict) => [verdict.service, verdict.quiet])).toEqual(TRACE_SHAPE_MEASURES.map(() => ["api", true]));
    expect(without.retired).toEqual([]);

    const record = shapeRecord(opened.db);
    expect(record.losses).toEqual([]);
    expect(servicesOf(record.verdicts)).toEqual(["web"]);
    expect(record.retired).toEqual([{ service: "api", atMs: checkAt(7) + HOUR, reason: "the api moved into web" }]);

    const values = new Map((await sinkMetrics(() => opened).readings(checkAt(8))).readings.map((reading) => [reading.series, reading.value]));
    expect([values.get(SINK_METRICS.shapeLosses), values.get(SINK_METRICS.shapeRetired)]).toEqual([0, 1]);
  });

  it("stays out when the next run reads its last spans from before the retire", () => {
    const opened = store();
    for (let d = 0; d < 7; d++) oneDay(opened, d, "api", "web");
    // api sends its last traces at the start of day 7, and the owner retires it at noon, before the run of that day
    opened.insert({ spans: spanRows(traces([...day(7, "api"), ...day(7, "web")])) });
    retireShapeService(opened.db, { service: "api", reason: "shut down" }, T0 + 7 * DAY + 12 * HOUR);
    const first = shapeCheck(opened.db, checkAt(7));
    expect(servicesOf(first.run!.readings)).toEqual(["web"]);
    const next = oneDay(opened, 8, "web");
    expect([next.losses, servicesOf(next.retired)]).toEqual([[], ["api"]]);
  });

  it("comes back with a span after the retire, and its next silence is a loss again", () => {
    const opened = stopped();
    retireShapeService(opened.db, { service: "api", reason: "shut down" }, checkAt(7) + HOUR);
    for (let d = 8; d < 12; d++) expect(oneDay(opened, d, "web").losses).toEqual([]);

    const back = oneDay(opened, 12, "api", "web");
    expect([servicesOf(back.verdicts), back.retired, back.losses]).toEqual([["api", "web"], [], []]);
    // The retire keeps its record, also when the service is back
    expect(shapeRetirements(opened.db)).toHaveLength(1);
    // A second retire of the service: the list keeps both records, the newest first, and the record names the newest
    retireShapeService(opened.db, { service: "api", reason: "shut down again" }, checkAt(12) + HOUR);
    expect(shapeRetirements(opened.db).map((one) => one.reason)).toEqual(["shut down again", "shut down"]);
    expect(shapeRecord(opened.db).retired).toEqual([{ service: "api", atMs: checkAt(12) + HOUR, reason: "shut down again" }]);

    // Take the second retire away, so that the silence of api is a fault again
    opened.db.prepare("DELETE FROM shape_retired WHERE at_ms > ?").run(checkAt(8));
    // The 4 runs without api during the retire are not a gap of the record: one quiet run is a loss
    const quiet = oneDay(opened, 13, "web");
    expect(quiet.losses.map((verdict) => [verdict.service, verdict.quiet, verdict.silentRuns, verdict.longestGap])).toEqual(
      TRACE_SHAPE_MEASURES.map(() => ["api", true, 1, 0]),
    );
  });

  it("has one span for the retire, with the service", async () => {
    const capture = captureTelemetry();
    const unregister = capture.register();
    const opened = store();
    try {
      retireShapeService(opened.db, { service: "api", reason: "shut down" }, T0);
      expect(() => retireShapeService(opened.db, { service: "api", reason: " " }, T0)).toThrow(RangeError);
      const spans = (await capture.spans()).filter((span) => span.name === "otel_sink.shape.retire");
      expect(spans.map((span) => [span.attributes["otel_sink.shape.service"], span.status.code])).toEqual([
        ["api", 0],
        [undefined, 2],
      ]);
    } finally {
      unregister();
      await capture.shutdown();
    }
  });

  it("refuses a bad input and a bad time, and writes nothing", () => {
    expect(shapeRetirementProblems({ service: "api", reason: "shut down" })).toEqual([]);
    expect(shapeRetirementProblems(null)).toEqual(["the input must be an object with service and reason"]);
    expect(shapeRetirementProblems({ service: " ", reason: "x".repeat(MAX_RETIRE_REASON_LENGTH + 1), atMs: 5 })).toEqual([
      `service must be a text of 1 to ${MAX_RETIRE_SERVICE_LENGTH} characters`,
      `reason must be a text of 1 to ${MAX_RETIRE_REASON_LENGTH} characters`,
      "atMs is not a field of the input",
    ]);
    const opened = store();
    for (const atMs of [-1, 1.5, Number.NaN]) expect(() => retireShapeService(opened.db, { service: "api", reason: "r" }, atMs)).toThrow(/the time of the retire/);
    expect(shapeRetirements(opened.db)).toEqual([]);
  });
});

describe("traceShapeRatchet: a retire", () => {
  const runs: TraceShapeRun[] = [0, 1, 2, 3, 4, 5].map((d) => ({
    at: new Date(T0 + d * DAY).toISOString(),
    readings: [{ service: "api", measure: "deep.share", value: 1 }],
  }));

  it("skips a series with no reading after the retire time, and keeps a series with a newer reading", () => {
    const of = (atMs: number) => traceShapeRatchet(runs, TRACE_SHAPE_MEASURES, { retired: [{ service: "api", atMs }] }).length;
    // The window of a run ends before its time, so a retire at the time of the newest reading skips the series
    expect([of(T0 + 6 * DAY), of(T0 + 5 * DAY), of(T0 + 5 * DAY - 1)]).toEqual([0, 0, 1]);
    expect(traceShapeRatchet(runs, TRACE_SHAPE_MEASURES, { retired: [{ service: "web", atMs: T0 + 6 * DAY }] })).toHaveLength(1);
    expect(() => of(Number.NaN)).toThrow(/is not a time/);
  });
});

describe("the routes of a retire", () => {
  it("adds a record with the time of the sink, lists it, and refuses a bad request", async () => {
    const { life, port } = await startSink({ profile: localDev, path: ":memory:", now: () => T0 });
    const url = `http://127.0.0.1:${port}/api/trace-shape/retired`;
    const post = (body: string, type = "application/json") => fetch(url, { method: "POST", headers: { "content-type": type }, body });
    try {
      const body = JSON.stringify({ service: "api", reason: "shut down" });
      // A web page of another origin can send text/plain with no preflight
      expect((await post(body, "text/plain")).status).toBe(415);
      expect((await post("{")).status).toBe(400);
      // The limit of the body of a write is 64 KiB
      expect((await post(JSON.stringify({ service: "api", reason: "r".repeat(64 * 1024) }))).status).toBe(413);
      const refused = await post(JSON.stringify({ service: "api" }));
      expect([refused.status, await refused.json()]).toEqual([400, { problems: [`reason must be a text of 1 to ${MAX_RETIRE_REASON_LENGTH} characters`] }]);
      expect(await (await fetch(url)).json()).toEqual([]);

      const added = await post(body);
      const record = { service: "api", atMs: T0, reason: "shut down" };
      expect([added.status, await added.json()]).toEqual([200, record]);
      expect(await (await fetch(url)).json()).toEqual([record]);
      const shape = (await (await fetch(`http://127.0.0.1:${port}/api/trace-shape/ratchet`)).json()) as { retired: unknown };
      expect(shape.retired).toEqual([record]);
    } finally {
      await life.shutdown("the test ended");
    }
    expect(await life.done).toBe(0);
  });
});
