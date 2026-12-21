/**
 * The events of the charts against a sink: the parameters of the views go through the window of the route
 * `chart-events` of the sink, and the decoder of the views reads its answer with each mark, region, link and note.
 */
import { describe, expect, it } from "vitest";
import { chartEventParams, NOTE_KIND, readChartEvents } from "../src/chart-events.ts";
import { addNote, annotations } from "../../otel-sink/src/annotations.ts";
import { annotationWindowOf } from "../../otel-sink/src/api.ts";
import { logRows, type LogsExport } from "../../otel-sink/src/otlp.ts";
import { openStore } from "../../otel-sink/src/store.ts";

const NOW = Date.UTC(2026, 11, 21, 12);
const MINUTE = 60_000;
const nanos = (ms: number): string => String(BigInt(ms) * 1_000_000n);
const text = (key: string, value: string) => ({ key, value: { stringValue: value } });

const events = (): LogsExport => ({
  resourceLogs: [
    {
      resource: { attributes: [text("service.name", "site")] },
      scopeLogs: [
        {
          logRecords: [
            { timeUnixNano: nanos(NOW - 50 * MINUTE), eventName: "deploy.site", body: { stringValue: "site deployed" }, attributes: [text("annotation.time_end", String(NOW - 48 * MINUTE)), text("annotation.url", "https://example.com/d/1")] },
            { timeUnixNano: nanos(NOW - 30 * MINUTE), eventName: "ci.run", body: { stringValue: "CI run" }, attributes: [text("cicd.pipeline.run.url.full", "https://ci.example.com/9")] },
            { timeUnixNano: nanos(NOW - 20 * MINUTE), body: { stringValue: "a plain log" } },
          ],
        },
      ],
    },
  ],
});

describe("the events of the charts against a sink", () => {
  it("reads the marks, the regions, the links and the notes of a range through the parameters of the views", () => {
    const store = openStore(":memory:");
    try {
      store.insert({ logs: logRows(events()) });
      const id = addNote(store.db, { timeMs: NOW - 10 * MINUTE, text: "load test", tags: ["test"] }, NOW);
      const ask = (params: Record<string, string | number>) => {
        const url = `/api/chart-events?${new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString()}`;
        return readChartEvents(annotations(store.db, annotationWindowOf(url, NOW)));
      };
      const range = { fromMs: NOW - 60 * MINUTE, toMs: NOW };
      const read = ask(chartEventParams({ range }));
      expect(read?.events.map((e) => [e.kind, e.timeMs, e.timeEndMs, e.url, e.id])).toEqual([
        [NOTE_KIND, NOW - 10 * MINUTE, null, null, id],
        ["ci.run", NOW - 30 * MINUTE, null, "https://ci.example.com/9", null],
        ["deploy.site", NOW - 50 * MINUTE, NOW - 48 * MINUTE, "https://example.com/d/1", null],
      ]);
      expect(read?.kinds.map((k) => k.kind).sort()).toEqual(["ci.run", "deploy.site", NOTE_KIND]);
      expect(ask(chartEventParams({ range, names: ["deploy.*"] }))?.events.map((e) => e.kind)).toEqual([NOTE_KIND, "deploy.site"]);
      expect(ask(chartEventParams({ range, service: "other" }))?.events.map((e) => e.kind)).toEqual([NOTE_KIND]);
    } finally {
      store.close();
    }
  });
});
