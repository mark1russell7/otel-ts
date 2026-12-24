/**
 * The registry of the metrics of the service runner, `@mark1russell7/service`: `semconv/model/service.yaml` of the
 * repository. Each program on the runner sends these metrics with no code of its own, and the sink is one of them. This
 * test makes the file and its samples (`semconv/samples/service.json`) from the list below, and CI checks the two with
 * OpenTelemetry Weaver. `UPDATE_SEMCONV_SAMPLES=1` writes them.
 *
 * The list is not free text. The test collects the metrics of the installed runner and compares each one with its row:
 * the name, the instrument, the unit and the attributes. The runner has no catalog, thus its instruments are the source.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import * as runner from "@mark1russell7/service/otel";
import type { Meter } from "@opentelemetry/api";
import { DataPointType, type MetricData } from "@opentelemetry/sdk-metrics";
import { describe, expect, it } from "vitest";

const semconv = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "semconv");

interface Row {
  readonly name: string;
  readonly instrument: "counter" | "updowncounter" | "gauge" | "histogram";
  readonly unit: string;
  readonly brief: string;
  /** The attributes of each point */
  readonly each: readonly string[];
  /** The attributes of some points, for example of a failure */
  readonly some?: readonly string[];
}

const LOOP = ["loop.name", "loop.lane"];
const POOL = ["pool.name"];

/** The metrics that the runner defines, in its own namespaces */
const OWN: readonly Row[] = [
  { name: "loop.rounds", instrument: "counter", unit: "{round}", brief: "The rounds of a loop that started.", each: LOOP },
  { name: "loop.failures", instrument: "counter", unit: "{round}", brief: "The rounds of a loop that failed, with the rounds past their timeout.", each: [...LOOP, "error.type"] },
  { name: "loop.skipped", instrument: "counter", unit: "{round}", brief: "The rounds of a loop that did not occur.", each: LOOP, some: ["loop.skip.cause"] },
  { name: "loop.deferred", instrument: "counter", unit: "{round}", brief: "The rounds of a loop that waited for the window of the budget.", each: LOOP },
  { name: "loop.lateness", instrument: "histogram", unit: "s", brief: "The real start of a round minus its planned start.", each: LOOP },
  { name: "loop.round.duration", instrument: "histogram", unit: "s", brief: "The end of a round minus its start.", each: LOOP, some: ["error.type"] },
  { name: "loop.inflight", instrument: "updowncounter", unit: "{round}", brief: "The rounds of a loop whose scope did not close yet.", each: LOOP },
  { name: "pool.queue.length", instrument: "gauge", unit: "{job}", brief: "The jobs that wait for a worker of a pool.", each: POOL },
  { name: "pool.jobs.active", instrument: "gauge", unit: "{job}", brief: "The jobs that the workers of a pool do at this time.", each: POOL },
  { name: "pool.size", instrument: "gauge", unit: "{job}", brief: "The most jobs that a pool does at one time.", each: POOL },
  { name: "pool.wait.duration", instrument: "histogram", unit: "s", brief: "The wait of a job for a worker of its pool.", each: POOL },
  { name: "pool.job.duration", instrument: "histogram", unit: "s", brief: "The time that a worker of a pool took for a job.", each: [...POOL, "pool.job.outcome"], some: ["error.type"] },
  { name: "service.part.restarts", instrument: "counter", unit: "{restart}", brief: "The parts that a supervisor started again.", each: ["service.part.group", "service.part.name", "service.part.restart.cause"] },
];

/** The metrics of the conventions that the runner sends. The registry imports them, and it does not define them again. */
const IMPORTED: readonly Row[] = [
  { name: "http.server.request.duration", instrument: "histogram", unit: "s", brief: "", each: ["http.request.method", "http.response.status_code", "http.route", "url.scheme"], some: ["error.type"] },
  { name: "http.client.request.duration", instrument: "histogram", unit: "s", brief: "", each: ["http.request.method", "http.response.status_code", "server.address", "server.port"], some: ["error.type"] },
];

/** The attributes that the runner defines, with an example of each. Their type is the type of the example. */
const ATTRIBUTES: Readonly<Record<string, { readonly brief: string; readonly example: string | number }>> = {
  "loop.name": { brief: "The name of the loop. For a worker of a service it is the name of the worker.", example: "feed" },
  "loop.lane": { brief: "The lane of the loop, from 0. A loop with a concurrency of more than one has more lanes.", example: 0 },
  "loop.skip.cause": { brief: "The cause of a round that a closed gate refused.", example: "busy" },
  "pool.name": { brief: "The name of the pool of workers.", example: "pages" },
  "pool.job.outcome": { brief: "The end of the job: done, failed, refused or cut.", example: "done" },
  "service.part.group": { brief: "The group of the part that a supervisor holds.", example: "demo" },
  "service.part.name": { brief: "The name of the part in its group.", example: "db" },
  "service.part.restart.cause": { brief: "The cause of the start again: exit, not ready, not alive, start failed or held.", example: "exit" },
};

const INTEGERS = new Set(["http.response.status_code", "server.port", "loop.lane"]);

const model = (): string =>
  [
    "# The metrics of the service runner, @mark1russell7/service. packages/otel-sink/src/semconv-service.test.ts makes this",
    "# file and compares it with the instruments of the installed runner. Do not edit it. UPDATE_SEMCONV_SAMPLES=1 writes it.",
    "imports:",
    "  metrics:",
    ...IMPORTED.map(({ name }) => `    - ${name}`),
    "groups:",
    "  - id: registry.service",
    "    type: attribute_group",
    "    display_name: Service runner attributes",
    "    brief: The attributes of the metrics of the service runner.",
    "    attributes:",
    ...Object.entries(ATTRIBUTES).flatMap(([name, { brief, example }]) => [
      `      - id: ${name}`,
      `        type: ${typeof example === "number" ? "int" : "string"}`,
      "        stability: development",
      `        brief: ${JSON.stringify(brief)}`,
      `        examples: [${JSON.stringify(example)}]`,
    ]),
    // Weaver resolves an attribute of a dependency only when a group of this registry refers to it
    ...["http.route", "url.scheme"].map((name) => `      - ref: ${name}`),
    ...OWN.flatMap(({ name, instrument, unit, brief, each, some = [] }) => [
      "",
      `  - id: metric.${name}`,
      "    type: metric",
      `    metric_name: ${name}`,
      "    stability: development",
      `    brief: ${JSON.stringify(brief)}`,
      `    instrument: ${instrument}`,
      `    unit: ${JSON.stringify(unit)}`,
      "    attributes:",
      ...each.flatMap((attribute) => [`      - ref: ${attribute}`, "        requirement_level: required"]),
      ...some.flatMap((attribute) => [`      - ref: ${attribute}`, "        requirement_level: recommended"]),
    ]),
    "",
  ].join("\n");

/** One sample for each metric: a point with the attributes of each point, and a point that also has the other ones. */
const samples = (): string => {
  const attributes = (names: readonly string[]) => names.map((name) => ({ name, value: INTEGERS.has(name) ? 0 : "x" }));
  const list = [...OWN, ...IMPORTED].map(({ name, instrument, unit, each, some }) => ({
    metric: {
      name,
      instrument,
      unit,
      data_points: [each, ...(some === undefined ? [] : [[...each, ...some]])].map((names) => ({ attributes: attributes(names), ...(instrument === "histogram" ? { count: 1, sum: 0 } : { value: 0 }) })),
    },
  }));
  return `${JSON.stringify(list, null, 2)}\n`;
};

/** This function compares a file of the registry with its text, and writes it first when `UPDATE_SEMCONV_SAMPLES=1`. */
const pinned = (file: string, text: string): void => {
  const path = resolve(semconv, file);
  if (process.env["UPDATE_SEMCONV_SAMPLES"] === "1") writeFileSync(path, text);
  expect(readFileSync(path, "utf8").replaceAll("\r\n", "\n")).toBe(text);
};

const instrumentOf = (metric: MetricData): Row["instrument"] => {
  if (metric.dataPointType === DataPointType.GAUGE) return "gauge";
  if (metric.dataPointType === DataPointType.SUM) return metric.isMonotonic ? "counter" : "updowncounter";
  return "histogram";
};

/** The instruments of the pools and of the parts. The runner has them from 0.14, thus an older one gives undefined. */
type RunnerInstruments = (meter: Meter) => {
  job(pool: string, job: { waited: number; took: number; outcome: string; errorType?: string }): void;
  restart(restart: { group: string; part: string; cause: string }): void;
  stop(): void;
};
const runnerInstruments = (runner as { readonly runnerInstruments?: RunnerInstruments }).runnerInstruments;

/** This function records one of each kind of event of the runner, and gives the metrics of the collection. */
const collected = async (): Promise<MetricData[]> => {
  const capture = captureTelemetry();
  try {
    const meter = capture.meterProvider.getMeter("runner");
    const { record } = runner.loopMetrics(meter);
    const on = { loop: "feed", lane: 0, round: 1, planned: 0 };
    record({ ...on, kind: "start", start: 1 });
    record({ ...on, kind: "end", start: 1, end: 2, outcome: "pass", timedOut: false, blocked: false, error: undefined });
    record({ ...on, kind: "end", start: 1, end: 2, outcome: "fail", timedOut: true, blocked: false, error: undefined });
    record({ kind: "skip", loop: "feed", lane: 0, count: 1 } as Parameters<typeof record>[0]);
    record({ kind: "defer", loop: "feed", lane: 0 } as Parameters<typeof record>[0]);
    const parts = runnerInstruments?.(meter);
    parts?.job("pages", { waited: 1, took: 1, outcome: "done" });
    parts?.job("pages", { waited: 1, took: 1, outcome: "failed", errorType: "RangeError" });
    parts?.restart({ group: "demo", part: "db", cause: "exit" });
    const { resourceMetrics } = await capture.metricReader.collect();
    parts?.stop();
    return resourceMetrics.scopeMetrics.flatMap((scope) => scope.metrics);
  } finally {
    await capture.shutdown();
  }
};

describe("the registry of the service runner", () => {
  it("is the model and the samples of the list", () => {
    pinned("model/service.yaml", model());
    pinned("samples/service.json", samples());
  });

  it("has each attribute of its own metrics", () => {
    const own = OWN.flatMap(({ each, some = [] }) => [...each, ...some]).filter((name) => name !== "error.type");
    expect(new Set(own)).toEqual(new Set(Object.keys(ATTRIBUTES)));
  });

  it("has each metric that the installed runner sends, with its instrument, its unit and its attributes", async () => {
    const sent = (await collected()).filter((metric) => metric.dataPoints.length > 0);
    expect(sent.map((metric) => metric.descriptor.name)).toEqual(expect.arrayContaining(["loop.rounds", "loop.failures", "loop.skipped", "loop.deferred", "loop.lateness", "loop.round.duration", "loop.inflight"]));
    if (runnerInstruments !== undefined) expect(sent.map((metric) => metric.descriptor.name)).toEqual(expect.arrayContaining(["pool.wait.duration", "pool.job.duration", "service.part.restarts"]));
    for (const metric of sent) {
      const { name, unit } = metric.descriptor;
      const row = OWN.find((each) => each.name === name);
      expect({ name, unit, instrument: instrumentOf(metric) }).toEqual({ name: row?.name, unit: row?.unit, instrument: row?.instrument });
      const known = [...(row?.each ?? []), ...(row?.some ?? [])];
      for (const point of metric.dataPoints) {
        expect(Object.keys(point.attributes), name).toEqual(expect.arrayContaining([...(row?.each ?? [])]));
        expect(Object.keys(point.attributes).filter((attribute) => !known.includes(attribute)), name).toEqual([]);
      }
    }
  });
});
