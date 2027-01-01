/**
 * The registry of the telemetry of the worker of checkpoints, from `@mark1russell7/sqlite`: `semconv/model/sqlite.yaml` of
 * the repository. This test makes the file and its samples (`semconv/samples/sqlite.json`) from the lists below, and CI
 * checks the two with OpenTelemetry Weaver. `UPDATE_SEMCONV_SAMPLES=1` writes them.
 *
 * The lists are not free text. The test records each kind of request of the sink with the installed package, and compares
 * the metric and the attributes of the spans. A new unit or a new attribute thus fails until the registry has it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { CHECKPOINT_REQUEST_DURATION, checkpointTelemetry } from "@mark1russell7/sqlite/otel";
import { DataPointType } from "@opentelemetry/sdk-metrics";
import { describe, expect, it } from "vitest";

const semconv = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "semconv");

/** The attributes that the package defines for the requests of the sink, with an example of each. Their type is the type of the example. */
const ATTRIBUTES: Readonly<Record<string, { readonly brief: string; readonly example: string | number }>> = {
  "sqlite.checkpoint.files": { brief: "The files of a round of the worker of checkpoints.", example: 1 },
  "sqlite.checkpoint.copied": { brief: "The files of a round with a copy of their write-ahead log.", example: 1 },
  "sqlite.checkpoint.fault": { brief: "The files of a round with a fault.", example: 0 },
  "sqlite.checkpoint.outcome": { brief: "The outcome of one file of a round: copied or fault.", example: "copied" },
  "sqlite.checkpoint.log_pages": { brief: "The pages in the write-ahead log of the file.", example: 64 },
  "sqlite.checkpoint.checkpointed_pages": { brief: "The pages of the write-ahead log that the file has.", example: 64 },
  "sqlite.fault.action": { brief: "The action that the fault needs: retry, quarantine, operator or bug.", example: "retry" },
};
const METRIC = { unit: "s", brief: "The time of one request to the worker of checkpoints.", each: ["db.system.name", "db.operation.name"], some: ["error.type"] };

const model = (): string =>
  [
    "# The telemetry of the worker of checkpoints, from @mark1russell7/sqlite. packages/otel-sink/src/semconv-sqlite.test.ts",
    "# makes this file and compares it with the installed package. Do not edit it. UPDATE_SEMCONV_SAMPLES=1 writes it.",
    "groups:",
    "  - id: registry.sqlite",
    "    type: attribute_group",
    "    display_name: SQLite checkpoint attributes",
    "    brief: The attributes of the spans of the requests to the worker of checkpoints.",
    "    attributes:",
    ...Object.entries(ATTRIBUTES).flatMap(([name, { brief, example }]) => [
      `      - id: ${name}`,
      `        type: ${typeof example === "number" ? "int" : "string"}`,
      "        stability: development",
      `        brief: ${JSON.stringify(brief)}`,
      `        examples: [${JSON.stringify(example)}]`,
    ]),
    "",
    `  - id: metric.${CHECKPOINT_REQUEST_DURATION}`,
    "    type: metric",
    `    metric_name: ${CHECKPOINT_REQUEST_DURATION}`,
    "    stability: development",
    `    brief: ${JSON.stringify(METRIC.brief)}`,
    "    instrument: histogram",
    `    unit: ${JSON.stringify(METRIC.unit)}`,
    "    attributes:",
    ...METRIC.each.flatMap((name) => [`      - ref: ${name}`, "        requirement_level: required"]),
    ...METRIC.some.flatMap((name) => [`      - ref: ${name}`, "        requirement_level: recommended"]),
    "",
  ].join("\n");

/** One sample of the metric: a point of a pause, and a point of a round that failed. */
const samples = (): string => {
  const point = (attributes: Readonly<Record<string, string>>) => ({ attributes: Object.entries(attributes).map(([name, value]) => ({ name, value })), count: 1, sum: 0 });
  const data_points = [point({ "db.system.name": "sqlite", "db.operation.name": "pause" }), point({ "db.system.name": "sqlite", "db.operation.name": "round", "error.type": "io" })];
  return `${JSON.stringify([{ metric: { name: CHECKPOINT_REQUEST_DURATION, instrument: "histogram", unit: METRIC.unit, data_points } }], null, 2)}\n`;
};

/** This function compares a file of the registry with its text, and writes it first when `UPDATE_SEMCONV_SAMPLES=1`. */
const pinned = (file: string, text: string): void => {
  const path = resolve(semconv, file);
  if (process.env["UPDATE_SEMCONV_SAMPLES"] === "1") writeFileSync(path, text);
  expect(readFileSync(path, "utf8").replaceAll("\r\n", "\n")).toBe(text);
};

describe("the registry of the worker of checkpoints", () => {
  it("is the model and the samples of the lists", () => {
    pinned("model/sqlite.yaml", model());
    pinned("samples/sqlite.json", samples());
  });

  it("has the metric and the attributes that the installed package sends for a pause and a round", async () => {
    const capture = captureTelemetry();
    try {
      const telemetry = checkpointTelemetry({ tracer: capture.tracerProvider.getTracer("test"), meterProvider: capture.meterProvider, loggerProvider: capture.loggerProvider });
      const file = { path: "/data/a.db", file: "a.db", ms: 1, at: Date.now() };
      telemetry.request("pause").end([]);
      telemetry.request("round").end([{ ...file, kind: "copied", busy: false, log: 3, checkpointed: 3 }, { ...file, kind: "fault", message: "no read", errcode: 266 }]);

      const { resourceMetrics } = await capture.metricReader.collect();
      const metrics = resourceMetrics.scopeMetrics.flatMap((scope) => scope.metrics);
      expect(metrics.map(({ descriptor, dataPointType }) => [descriptor.name, descriptor.unit, descriptor.description, dataPointType])).toEqual([[CHECKPOINT_REQUEST_DURATION, METRIC.unit, METRIC.brief, DataPointType.HISTOGRAM]]);
      expect(metrics[0]?.dataPoints.map((point) => Object.keys(point.attributes))).toEqual([METRIC.each, [...METRIC.each, ...METRIC.some]]);

      const sent = new Set((await capture.spans()).flatMap((span) => Object.keys(span.attributes)).filter((name) => name.startsWith("sqlite.")));
      expect(sent).toEqual(new Set(Object.keys(ATTRIBUTES)));
    } finally {
      await capture.shutdown();
    }
  });
});
