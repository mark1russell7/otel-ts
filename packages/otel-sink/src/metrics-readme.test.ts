/**
 * The metric table of the README against the readings of a sink where each part has data. The test compares the names,
 * the attributes and each value of a closed attribute. A person who makes a panel or an alert reads that table.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALERT_STATES } from "./alerting.ts";
import type { CoverageCheck } from "./coverage-check.ts";
import { logs, metrics, traces } from "./fixtures.test-util.ts";
import { createIntake } from "./intake.ts";
import { SINK_METRICS, sinkMetrics } from "./metrics.ts";
import { logRows, pointRows, spanRows } from "./otlp.ts";
import { DEFAULT_RETENTION } from "./retention.ts";
import { REQUEST_DURATION_METRIC } from "./served.ts";
import { openStore, type Store } from "./store.ts";
import { START_METRIC } from "./supervise.ts";

const T0 = Date.UTC(2026, 11, 1, 12);
const DAY = 24 * 60 * 60 * 1000;

/** The attributes with a closed set of values. The README names each value in the row of the metric. */
const CLOSED = new Set([
  "otel_sink.intake.outcome",
  "otel_sink.prune.reason",
  "otel_sink.checkpoint.note",
  "otel_sink.prune.hold.end",
  "otel_sink.alert.state",
  "otel_sink.alert.outcome",
  "otel_sink.alert.operation",
]);

/** One metric: its attributes, and the values of its closed attributes */
interface Metric {
  readonly attributes: string[];
  readonly values: string[];
}

const codes = (text: string): string[] => [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]!);

/** This function gives the rows of the metric table: each name with its attributes and its text. */
const tableRows = (): Map<string, { readonly attributes: string[]; readonly text: string }> => {
  const lines = readFileSync(new URL("../README.md", import.meta.url), "utf8").split("\n");
  const head = lines.indexOf("| Metric | Kind | Unit | Attributes | Value |");
  const end = lines.indexOf("", head);
  return new Map(
    lines.slice(head + 2, end).map((line) => {
      const [name, , , attributes, ...text] = line.slice(2, -2).split(" | ");
      return [codes(name!)[0]!, { attributes: codes(attributes!).sort(), text: text.join(" | ") }];
    }),
  );
};

/** This function gives each metric of a sink where each part has data. */
const readMetrics = async (): Promise<Map<string, Metric>> => {
  const events = [{ pattern: "alerts.*", maxAgeMs: 30 * DAY, maxBytes: 1024 * 1024 }];
  const store = openStore(":memory:", { rules: { ...DEFAULT_RETENTION, events, metrics: [{ pattern: "requests", maxAgeMs: 30 * DAY, maxBytes: 1024 * 1024 }] } });
  try {
    const old = T0 - DEFAULT_RETENTION.spans.maxAgeMs - DAY;
    store.insert({
      spans: spanRows(traces([{ trace: 1, span: 1, startMs: old, durationMs: 1 }])),
      logs: logRows(logs([{ timeMs: T0, severity: 9, body: "up", eventName: "alerts.uptime.flip" }])),
      points: pointRows(metrics(T0)),
    });
    store.prune(T0);
    store.db.prepare("INSERT INTO shape_runs (at_ms, service, measure, value) VALUES (?, 'api', 'spans', 1)").run(T0 - DAY);
    // A store in memory has no log on the disk, and a delete can take less than one step of the clock.
    const full: Store = { ...store, checkpointBehind: () => 1, pruneStats: () => ({ ...store.pruneStats(), rowCostMs: { ...store.pruneStats().rowCostMs, spans: 1, events: { "alerts.*": 1 } } }) };
    const alerts = {
      instances: Object.fromEntries(ALERT_STATES.map((state) => [state, 1])) as { readonly [state in (typeof ALERT_STATES)[number]]: number },
      evaluations: { ok: 1, error: 1, timeout: 1, skipped: 1 },
      notifications: { alert: 1, update: 1, cancel: 1, silenced: 1, failed: 1 },
    };
    const floor = { service: "api", signal: "spans", key: "enduser.id", share: 1 } as const;
    const coverage = { atMs: T0, sinceMs: T0 - DAY, readings: [{ floor, share: 1 }], breaks: [], overruns: [], budgets: [], limits: [], limitBreaks: [] } as unknown as CoverageCheck;
    const lags = [{ service: "api", signal: "spans", lastMs: 1, longestMs: 1 }] as const;
    const { readings, errors } = await sinkMetrics(() => full, () => T0, () => alerts, () => coverage, () => lags, createIntake().counts).readings(T0);
    expect(errors).toBe(0);
    const found = new Map<string, { attributes: Set<string>; values: Set<string> }>();
    for (const { series } of readings) {
      const name = series.split("{", 1)[0]!;
      const metric = found.get(name) ?? { attributes: new Set(), values: new Set() };
      found.set(name, metric);
      for (const [, key, value] of series.slice(name.length).matchAll(/([a-z_.]+)="([^"]*)"/g)) {
        metric.attributes.add(key!);
        if (CLOSED.has(key!)) metric.values.add(value!);
      }
    }
    return new Map([...found].map(([name, { attributes, values }]) => [name, { attributes: [...attributes].sort(), values: [...values] }]));
  } finally {
    store.close();
  }
};

describe("the metric table of the README", () => {
  it("has one row for each metric of the sink, with the attributes of its series", async () => {
    const read = await readMetrics();
    // The test itself has data for each metric, so no metric goes out of the comparison without a word.
    expect([...read.keys()].sort()).toEqual(Object.values(SINK_METRICS).sort());
    const rows = tableRows();
    // The duration of the requests goes to the meter provider of the program.
    rows.delete(REQUEST_DURATION_METRIC);
    // The starts of the sink go to the meter provider of its supervisor.
    expect(rows.get(START_METRIC)?.attributes).toEqual(["otel_sink.start.outcome"]);
    rows.delete(START_METRIC);
    const attributesOf = (all: ReadonlyMap<string, { readonly attributes: string[] }>): Record<string, string[]> => Object.fromEntries([...all].map(([name, { attributes }]) => [name, attributes]));
    expect(attributesOf(rows)).toEqual(attributesOf(read));
  });

  it("names each value of an attribute with a closed set of values", async () => {
    const rows = tableRows();
    const missing = [...(await readMetrics())].flatMap(([name, { values }]) => values.filter((value) => !codes(rows.get(name)?.text ?? "").includes(value)).map((value) => `${name}: ${value}`));
    expect(missing).toEqual([]);
  });
});
