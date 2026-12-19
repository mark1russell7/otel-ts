/**
 * The label browser against a sink: the sink and the sample give the same keys, values and counts for the same log
 * records, and the selector text of the browser runs on the LogQL of the sink, also with special characters.
 */
import { afterEach, describe, expect, it } from "vitest";
import { labelNameOf, labelParams, labelSelector, readLabelRows, type LabelRow } from "../src/labels.ts";
import type { LogRow } from "../src/model.ts";
import { sampleLogs, sampleQuery } from "../src/sample.ts";
import { logql } from "../../otel-sink/src/logql.ts";
import { logRows, type LogsExport } from "../../otel-sink/src/otlp.ts";
import { names } from "../../otel-sink/src/query.ts";
import { openStore, type Store } from "../../otel-sink/src/store.ts";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const WINDOW = { sinceMs: NOW - 3_600_000, untilMs: NOW + 1, limit: 1000 };

const nanos = (ms: number): string => String(BigInt(Math.round(ms * 1e6)));

/** The log records as an OTLP export: one resource for each record, so each record has its own service */
const exportOf = (records: readonly Pick<LogRow, "timeMs" | "service" | "body" | "attributes">[]): LogsExport => ({
  resourceLogs: records.map((r) => ({
    resource: { attributes: [{ key: "service.name", value: { stringValue: r.service } }] },
    scopeLogs: [
      {
        logRecords: [
          {
            timeUnixNano: nanos(r.timeMs),
            severityNumber: 9,
            body: { stringValue: r.body },
            attributes: Object.entries(r.attributes).map(([key, value]) => ({ key, value: { stringValue: String(value) } })),
          },
        ],
      },
    ],
  })),
});

const stores: Store[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const storeOf = (records: Parameters<typeof exportOf>[0]): Store => {
  const store = openStore(":memory:");
  stores.push(store);
  store.insert({ logs: logRows(exportOf(records)) });
  return store;
};

const short = (rows: readonly LabelRow[]): (readonly [string, number])[] => rows.map((row) => [row.name, row.count] as const);

describe("the labels of a sink and of the sample, on the same log records", () => {
  const range = { fromMs: WINDOW.sinceMs, toMs: WINDOW.untilMs };
  const records = sampleLogs(NOW);

  it("gives the same keys, values and services with the same counts", async () => {
    const store = storeOf(records);
    const sample = sampleQuery(NOW);
    for (const label of [undefined, "code.function", "service"]) {
      const fromSink = names(store.db, { ...WINDOW, signal: "labels", ...(label === undefined ? {} : { label }) });
      expect(short(readLabelRows(fromSink))).toEqual(short(readLabelRows(await sample("names", labelParams(range, label)))));
    }
  });

  it("runs the selector of two picked values on the sink, and gives the same records as the sample", async () => {
    const store = storeOf(records);
    const selector = labelSelector([
      { label: "service", values: ["checkout", "gateway"] },
      { label: labelNameOf("code.function") ?? "", values: ["handler2"] },
    ]);
    const answer = logql(store.db, { ...WINDOW, query: selector }, NOW);
    const fromSample = (await sampleQuery(NOW)("logql", { query: selector, since: WINDOW.sinceMs, until: WINDOW.untilMs, limit: 1000 })) as { records: LogRow[] };
    const timesOf = (rows: readonly { timeMs: number }[]): number[] => rows.map((r) => r.timeMs).sort((a, b) => a - b);
    expect(answer.kind).toBe("logs");
    const sinkRecords = answer.kind === "logs" ? answer.records : [];
    expect(sinkRecords.length).toBeGreaterThan(0);
    expect(timesOf(sinkRecords)).toEqual(timesOf(fromSample.records));
  });
});

describe("the selector of values with special characters on the sink", () => {
  it("matches each picked value as a literal text, with one value and with two values", () => {
    const values = ['say "hi"', "a.b", "c|d(e)", "x\\y", "a?b+"];
    const decoys = ["aXb", "c", "d(e)", "say hi"];
    const store = storeOf([...values, ...decoys].map((route, i) => ({ timeMs: NOW - 1000 - i, service: "api", body: route, attributes: { "http.route": route } })));
    const label = labelNameOf("http.route") ?? "";
    const routesOf = (picked: readonly string[]): string[] => {
      const answer = logql(store.db, { ...WINDOW, query: labelSelector([{ label, values: picked }]) }, NOW);
      return (answer.kind === "logs" ? answer.records : []).map((r) => String(r.body)).sort();
    };
    for (const value of values) expect(routesOf([value])).toEqual([value]);
    expect(routesOf(["a.b", "c|d(e)"])).toEqual(["a.b", "c|d(e)"]);
    expect(routesOf(values)).toEqual([...values].sort());
  });
});
