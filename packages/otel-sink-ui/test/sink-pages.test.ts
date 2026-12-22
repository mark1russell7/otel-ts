/**
 * The pages of the logs and of the trace search against a sink: the parameters and the decoders of the views read
 * each record of a store of 2,000 records through pages, with no gap and no repeat, and the total of each page.
 */
import { afterEach, describe, expect, it } from "vitest";
import { LOG_PAGE_SIZE, logParams, queryLogPage, queryLogqlPage, readLogPage, withCursor, type LogRow, type Page, type SinkParams, type SinkQuery, type SinkRoute } from "../src/model.ts";
import { readTracePage, TRACE_LIMIT, traceParams, type TraceRow } from "../src/traces.ts";
import { logPageWindowOf, logqlWindowOf, tracePageWindowOf } from "../../otel-sink/src/api.ts";
import { logql } from "../../otel-sink/src/logql.ts";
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
  if (route === "logql") return JSON.parse(JSON.stringify(logql(store.db, logqlWindowOf(url, NOW), NOW)));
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

  it("gives each of 2,000 log records once through the pages of a LogQL query", async () => {
    const store = openStore(":memory:");
    stores.push(store);
    store.insert({ logs: logRows(logExport()) });
    const query = sinkQueryOf(store);
    const { rows, totals } = await allPages((cursor) => queryLogqlPage(query, { range, query: '{service=~".+"}', limit: 300 }, cursor));
    // 4 records share each time and a page has 300, and the order of two records with the same time is the order of the rows.
    expect(rows.length).toBe(2000);
    expect(new Set(rows.map((row) => row.body)).size).toBe(2000);
    expect(totals).toEqual(Array.from({ length: 7 }, () => 2000));

    const some = await allPages((cursor) => queryLogqlPage(query, { range, query: '{service="web"} |= "web 1"', limit: 50 }, cursor));
    // "web 1", "web 10" to "web 19" and "web 100" to "web 199"
    expect(some.rows.length).toBe(111);
    expect(new Set(some.totals)).toEqual(new Set([111]));
  });

  it("gives one last page for a metric query, an empty query and a sink with no pages of LogQL", async () => {
    const store = openStore(":memory:");
    stores.push(store);
    store.insert({ logs: logRows(logExport()) });
    const query = sinkQueryOf(store);
    const metric = await queryLogqlPage(query, { range, query: 'sum(count_over_time({service="api"}[1h]))' }, undefined);
    expect([metric.rows, metric.next, metric.result?.kind]).toEqual([[], null, "series"]);
    expect(await queryLogqlPage(() => Promise.reject(new Error("no read")), { range, query: " " }, undefined)).toEqual({ rows: [], total: 0, next: null, result: null });
    const old: SinkQuery = async (route, params) => {
      const { pages: _pages, ...known } = params;
      return query(route, known);
    };
    const page = await queryLogqlPage(old, { range, query: '{service="api"}', limit: 500 }, undefined);
    expect([page.rows.length, page.total, page.next]).toEqual([500, undefined, null]);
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
  it("keeps each record at a page boundary that cuts a group of records with the same time", async () => {
    const store = openStore(":memory:");
    stores.push(store);
    // 7 records share each time and a page has 1,000, so the end of each page is inside a group (1,000 = 142 * 7 + 6).
    const count = 2500;
    const records = Array.from({ length: count }, (_, i) => ({ timeUnixNano: nanos(NOW - Math.floor(i / 7) * 1000), severityNumber: 9, body: { stringValue: `record ${i}` } }));
    const resource = { attributes: [{ key: "service.name", value: { stringValue: "api" } }] };
    store.insert({ logs: logRows({ resourceLogs: [{ resource, scopeLogs: [{ logRecords: records }] }] }) });
    const query = sinkQueryOf(store);
    const pages: Page<LogRow>[] = [];
    let cursor: string | undefined;
    do {
      const page = await queryLogPage(query, { range }, cursor);
      pages.push(page);
      cursor = page.next ?? undefined;
    } while (cursor !== undefined && pages.length < 10);
    expect(pages.map((page) => page.rows.length)).toEqual([LOG_PAGE_SIZE, LOG_PAGE_SIZE, count - 2 * LOG_PAGE_SIZE]);
    expect(pages.map((page) => page.total)).toEqual([count, count, count]);
    // The last record of a page has the time of the first record of the next page: the cursor cut a group.
    expect(pages[0]?.rows.at(-1)?.timeMs).toBe(pages[1]?.rows[0]?.timeMs);
    expect(pages[1]?.rows.at(-1)?.timeMs).toBe(pages[2]?.rows[0]?.timeMs);
    const bodies = pages.flatMap((page) => page.rows.map((row) => row.body));
    expect(bodies.length).toBe(count);
    expect(new Set(bodies).size).toBe(count);
    expect(pages.at(-1)?.next).toBeNull();
  });

  it("keeps each trace at a page boundary that cuts a group of traces with the same start", async () => {
    const store = openStore(":memory:");
    stores.push(store);
    // 3 traces start at the same time and a page has 100, so the end of each page is inside a group (100 = 33 * 3 + 1).
    const count = 250;
    const spans = Array.from({ length: count }, (_, i) => ({
      traceId: hex(i + 1, 32),
      spanId: hex(i + 1, 16),
      name: "GET /",
      kind: 2,
      startTimeUnixNano: nanos(NOW - Math.floor(i / 3) * 1000),
      endTimeUnixNano: nanos(NOW - Math.floor(i / 3) * 1000 + 5),
      attributes: [],
      status: { code: 0 },
    }));
    const resource = { attributes: [{ key: "service.name", value: { stringValue: "api" } }] };
    store.insert({ spans: spanRows({ resourceSpans: [{ resource, scopeSpans: [{ spans }] }] }) });
    const query = sinkQueryOf(store);
    const pages: Page<TraceRow>[] = [];
    let cursor: string | undefined;
    do {
      const page = readTracePage(await query("traces/page", withCursor(traceParams({ range, service: "" }), cursor)));
      pages.push(page);
      cursor = page.next ?? undefined;
    } while (cursor !== undefined && pages.length < 10);
    expect(pages.map((page) => page.rows.length)).toEqual([TRACE_LIMIT, TRACE_LIMIT, count - 2 * TRACE_LIMIT]);
    expect(pages.map((page) => page.total)).toEqual([count, count, count]);
    expect(pages[0]?.rows.at(-1)?.startMs).toBe(pages[1]?.rows[0]?.startMs);
    const ids = pages.flatMap((page) => page.rows.map((row) => row.traceId));
    expect(new Set(ids).size).toBe(count);
  });
});
