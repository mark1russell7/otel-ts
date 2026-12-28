/**
 * The samples of the metrics of the sink for OpenTelemetry Weaver. CI checks `semconv/samples/otel-sink.json` of the
 * repository against the registry in `semconv/model` (`weaver registry live-check`). This test pins the file to the
 * code: it collects the metrics of a real store and compares their samples with the file. `UPDATE_SEMCONV_SAMPLES=1`
 * writes the file. Each value is 0 in the samples. The conventions check names, types, units and attributes, and the
 * size of a SQLite file is different in each version of SQLite.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { KeyValue, OtlpMetric } from "@mark1russell7/otel-ts/otlp";
import { weaverSamples } from "@mark1russell7/otel-ts/weaver";
import type { Attributes } from "@opentelemetry/api";
import { DataPointType } from "@opentelemetry/sdk-metrics";
import { describe, expect, it } from "vitest";
import { logs, metrics, traces } from "./fixtures.test-util.ts";
import type { AlertCounts } from "./alerting.ts";
import type { CoverageCheck } from "./coverage-check.ts";
import type { CoverageFloor } from "./coverage-floor.ts";
import { createIntake } from "./intake.ts";
import { sinkMetrics } from "./metrics.ts";
import { logRows, pointRows, spanRows } from "./otlp.ts";
import { DEFAULT_RETENTION, type RetentionRules } from "./retention.ts";
import { openStore } from "./store.ts";

const file = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "semconv", "samples", "otel-sink.json");
const T0 = Date.UTC(2026, 11, 1, 12);
const RULES: RetentionRules = { ...DEFAULT_RETENTION, events: [{ pattern: "alerts.*", maxAgeMs: 30 * 24 * 60 * 60 * 1000, maxBytes: 1024 * 1024 }] };

/** This function gives the OTLP pairs of attributes, in the order of their keys. */
const pairsOf = (attributes: Attributes): KeyValue[] =>
  Object.keys(attributes)
    .sort()
    .map((key) => ({ key, value: { stringValue: String(attributes[key]) } }));

describe("the samples of otel-sink for Weaver", () => {
  it("are the metrics of a store after a prune of rows of each signal and of an event rule, and the metrics of the alert rules, the coverage, the lag of the exports and the intake", async () => {
    const store = openStore(":memory:", { rules: RULES });
    try {
      store.insert({
        spans: spanRows(traces([{ trace: 1, span: 1, startMs: T0, durationMs: 1 }])),
        logs: logRows(logs([{ timeMs: T0, severity: 9, body: "a" }, { timeMs: T0, severity: 9, body: "up", eventName: "alerts.uptime.flip" }])),
        points: pointRows(metrics(T0)),
      });
      // A prune after the age of each row gives the measured cost of the delete of a row of each part.
      store.prune(T0 + 400 * 24 * 60 * 60 * 1000);
      const alerts: AlertCounts = {
        instances: { normal: 0, pending: 0, alerting: 0, recovering: 0, nodata: 0, error: 0 },
        evaluations: { ok: 0, error: 0, timeout: 0, skipped: 0 },
        notifications: { alert: 0, update: 0, cancel: 0, silenced: 0, failed: 0 },
      };
      const floor: CoverageFloor = { service: "api", signal: "spans", key: "enduser.id", share: 1 };
      const covered: CoverageCheck = { atMs: T0, sinceMs: T0, readings: [{ floor, records: 1, share: 0, holds: false }], breaks: [], overruns: [], budgets: [], limits: [], limitBreaks: [] };
      const { resourceMetrics, errors } = await sinkMetrics(() => store, Date.now, () => alerts, () => covered, () => [{ service: "api", signal: "spans", lastMs: 0, longestMs: 0 }], () => createIntake().counts()).reader.collect();
      expect(errors).toEqual([]);
      const otlp: OtlpMetric[] = resourceMetrics.scopeMetrics.flatMap((scope) =>
        scope.metrics.map((metric): OtlpMetric => {
          const dataPoints = metric.dataPoints.map((point) => ({ asDouble: 0, attributes: pairsOf(point.attributes) }));
          const base = { name: metric.descriptor.name, unit: metric.descriptor.unit };
          if (metric.dataPointType === DataPointType.GAUGE) return { ...base, gauge: { dataPoints } };
          if (metric.dataPointType === DataPointType.SUM) return { ...base, sum: { isMonotonic: metric.isMonotonic, dataPoints } };
          throw new Error(`the sink has no metric of the type ${metric.dataPointType}`);
        }),
      );
      const text = `${JSON.stringify(weaverSamples([{ resourceMetrics: [{ scopeMetrics: [{ metrics: otlp }] }] }]), null, 2)}\n`;
      if (process.env["UPDATE_SEMCONV_SAMPLES"] === "1") writeFileSync(file, text);
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(JSON.parse(text));
    } finally {
      store.close();
    }
  });
});
