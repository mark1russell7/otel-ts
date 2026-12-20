/**
 * The pages of the logs and of the trace search against a sink: the parameters and the decoders of the views read
 * each record of a store of 2,000 records through pages, with no gap and no repeat, and the total of each page.
 */
import { afterEach, describe, expect, it } from "vitest";
import { logParams, readLogPage, withCursor, type Page, type SinkParams, type SinkQuery, type SinkRoute } from "../src/model.ts";
import { readTracePage, traceParams } from "../src/traces.ts";
import { logPageWindowOf, tracePageWindowOf } from "../../otel-sink/src/api.ts";
import { logRows, spanRows, type LogsExport, type TracesExport } from "../../otel-sink/src/otlp.ts";
import { logPage, tracePage } from "../../otel-sink/src/pages.ts";
import { openStore, type Store } from "../../otel-sink/src/store.ts";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const range = { fromMs: NOW - 3_600_000, toMs: NOW + 1 };
const nanos = (ms: number): string => String(BigInt(ms) * 1_000_000n);
const hex = (n: number, width: number): string => n.toString(16).padStart(width, "0");

/** 2,000 log records of two services. Groups of 4 records have the same time. */
const logExport = (): LogsExport => ({
  resourceLogs: ["api", "web"].map((service, s) => ({
    resource: { attributes: [{ key: "service.name", value: { stringValue: service } }] },
    scopeLogs: [
      {
        logRecords: Array.from({ length: 1000 }, (_, i) => ({
          timeUnixNano: nanos(NOW - Math.floor((2 * i + s) / 4) * 1000),
          severityNumber: i % 2 === 0 ? 9 : 17,
          body: { stringValue: `${service} ${i}` },
        })),
      },
    ],
  })),
});

/** 2,000 spans of 700 traces. The spans of a trace are far apart in time. */
const traceExport = (): TracesExport => ({
  resourceSpans: [
    {
      resource: { attributes: [{ key: "service.name", value: { stringValue: "api" } }] },
      scopeSpans: [
        {
          spans: Array.from({ length: 2000 }, (_, i) => ({
            traceId: hex(1 + ((i * 3) % 700), 32),
            spanId: hex(i + 1, 16),
            name: "GET /",
            kind: 2,
            startTimeUnixNano: nanos(NOW - (i % 900) * 3000),
            endTimeUnixNano: nanos(NOW - (i % 900) * 3000 + 5),
            attributes: [],
            status: { code: 0 },
          })),
        },
      ],
    },
  ],
});

const stores: Store[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

/** The query of a view against a store: the target of the route goes through the parse of the sink, as over HTTP. */
const sinkQueryOf = (store: Store): SinkQuery => async (route: SinkRoute, params: SinkParams) => {
  const url = `/api/${route}?${new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)])).toString()}`;
  if (route === "logs/page") return JSON.parse(JSON.stringify(logPage(store.db, logPageWindowOf(url, NOW))));
  if (route === "traces/page") return JSON.parse(JSON.stringify(tracePage(store.db, tracePageWindowOf(url, NOW))));
  throw new Error(`no route ${route}`);
};

/** This function reads each page of a list, and gives the rows and the totals of the pages. */
const allPages = async <T>(read: (cursor: string | undefined) => Promise<Page<T>>): Promise<{ rows: T[]; totals: (number | undefined)[] }> => {
  const rows: T[] = [];
  const totals: (number | undefined)[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 100; i++) {
    const page = await read(cursor);
    rows.push(...page.rows);
    totals.push(page.total);
    if (page.next === null) return { rows, totals };
    cursor = page.next;
  }
  throw new Error("the pages did not end");
};

describe("the pages of a sink in the views", () => {
  it("gives each of 2,000 log records once through the pages of the logs view", async () => {
    const store = openStore(":memory:");
    stores.push(store);
    store.insert({ logs: logRows(logExport()) });
    const query = sinkQueryOf(store);
    const { rows, totals } = await allPages(async (cursor) => readLogPage(await query("logs/page", withCursor(logParams({ range }), cursor))));
    expect(rows.length).toBe(2000);
    expect(new Set(rows.map((row) => row.body)).size).toBe(2000);
    expect(new Set(totals)).toEqual(new Set([2000]));
    // The default page has 500 records, so 2,000 records are on 4 pages.
    expect(totals.length).toBe(4);

    const errors = await allPages(async (cursor) => readLogPage(await query("logs/page", withCursor(logParams({ range, severity: 17, service: "web" }), cursor))));
    expect(errors.rows.length).toBe(500);
    expect(errors.rows.every((row) => row.service === "web" && row.severity === 17)).toBe(true);
    expect(new Set(errors.totals)).toEqual(new Set([500]));
  });

  it("gives each of 700 traces once through the pages of the trace search", async () => {
    const store = openStore(":memory:");
    stores.push(store);
    store.insert({ spans: spanRows(traceExport()) });
    const query = sinkQueryOf(store);
    const { rows, totals } = await allPages(async (cursor) => readTracePage(await query("traces/page", withCursor(traceParams({ range, service: "" }), cursor))));
    expect(rows.length).toBe(700);
    expect(new Set(rows.map((row) => row.traceId)).size).toBe(700);
    expect(new Set(totals)).toEqual(new Set([700]));
  });
});
