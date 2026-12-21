// @vitest-environment happy-dom
/**
 * The test of a range of 50,000 log records: the logs view reads them in pages of 1,000 with the cursor of the sink,
 * shows the count of all of them, renders only the lines near the scroll place, and loads the next page near the end.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, afterAll, describe, expect, it } from "vitest";
import { App } from "./app.tsx";
import { LOG_PAGE_SIZE, queryLogPage, type SinkParams, type SinkQuery, type SinkRoute } from "./model.ts";
import { sampleQuery } from "./sample.ts";
import { FALLBACK_VIEWPORT, LOAD_MARGIN, OVERSCAN, ROW_ESTIMATE } from "./virtual.ts";
import { logPageWindowOf } from "../../otel-sink/src/api.ts";
import { logRows } from "../../otel-sink/src/otlp.ts";
import { logPage } from "../../otel-sink/src/pages.ts";
import { openStore, type Store } from "../../otel-sink/src/store.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// happy-dom has no canvas. Grafana measures text on a canvas, so the test gives it a context that measures each character as 7 px.
HTMLCanvasElement.prototype.getContext = function getContext() {
  return new Proxy({ measureText: (value: string) => ({ width: value.length * 7 }) }, { get: (target, key) => (key in target ? target[key as "measureText"] : () => undefined) });
} as unknown as HTMLCanvasElement["getContext"];

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
const COUNT = 50_000;
const nanos = (ms: number): string => String(BigInt(ms) * 1_000_000n);

/** The most lines that the list renders with the fallback viewport: the lines of the viewport, one more, and the overscan above and below */
const MOST_LINES = Math.ceil(FALLBACK_VIEWPORT / ROW_ESTIMATE) + 1 + 2 * OVERSCAN;

/** A store with 50,000 log records in the last 50 minutes, one each 60 ms. Ten records share each time, so the cursor needs the row id. */
let store: Store;
beforeAll(() => {
  store = openStore(":memory:");
  const resource = { attributes: [{ key: "service.name", value: { stringValue: "api" } }] };
  const logRecords = Array.from({ length: COUNT }, (_, i) => ({ timeUnixNano: nanos(NOW - 1000 - Math.floor(i / 10) * 600), severityNumber: 9, body: { stringValue: `record ${i}` } }));
  store.insert({ logs: logRows({ resourceLogs: [{ resource, scopeLogs: [{ logRecords }] }] }) });
});
afterAll(() => store.close());

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

/** The query of the page: the logs pages from the store, through the parse of the sink, and the other routes from the sample */
const queryOf = (calls: SinkParams[] = []): SinkQuery => {
  const sample = sampleQuery(NOW);
  return async (route: SinkRoute, params: SinkParams) => {
    const url = `/api/${route}?${new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)])).toString()}`;
    if (route === "logs/page") {
      calls.push(params);
      return JSON.parse(JSON.stringify(logPage(store.db, logPageWindowOf(url, NOW))));
    }
    return sample(route, params);
  };
};

const until = async <T>(find: () => T | null | undefined | false): Promise<T> => {
  for (let i = 0; i < 500; i++) {
    const found = find();
    if (found !== null && found !== undefined && found !== false) return found;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error(`the element did not come. The count is "${text("log-count")}".`);
};

const text = (testId: string): string => document.querySelector(`[data-testid="${testId}"]`)?.textContent ?? "";
const lines = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('ol[aria-label="Log records"] > li')];

describe("a range of 50,000 log records", () => {
  it("reads each record on one page only, in pages of 1,000, with the count of all the records on each page", async () => {
    const calls: SinkParams[] = [];
    const query = queryOf(calls);
    const range = { fromMs: NOW - 3_600_000, toMs: NOW };
    const seen = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await queryLogPage(query, { range }, cursor);
      expect(page.total).toBe(COUNT);
      expect(page.rows.length).toBe(LOG_PAGE_SIZE);
      for (const row of page.rows) seen.add(row.body);
      cursor = page.next ?? undefined;
      pages++;
    } while (cursor !== undefined && pages < 100);
    expect(pages).toBe(COUNT / LOG_PAGE_SIZE);
    expect(seen.size).toBe(COUNT);
    expect(calls.every((params) => params["limit"] === LOG_PAGE_SIZE)).toBe(true);
  });

  it("shows the count of all the records, renders only the lines near the scroll place, and loads the next page near the end", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => root?.render(createElement(App, { query: queryOf(), now: () => NOW, tab: "logs", range: "1h" })));
    await until(() => text("log-count") === "1,000 of 50,000 records");
    // The list has 1,000 records, but the page has only the lines of the viewport and the overscan.
    expect(lines().length).toBeGreaterThan(0);
    expect(lines().length).toBeLessThanOrEqual(MOST_LINES);
    expect(lines()[0]?.getAttribute("aria-setsize")).toBe("1000");
    expect(lines()[0]?.getAttribute("aria-posinset")).toBe("1");
    // The padding of the list gives the scroll bar the height of all the 1,000 lines.
    const list = document.querySelector<HTMLElement>('ol[aria-label="Log records"]');
    expect(Number.parseFloat(list?.style.paddingBottom ?? "0")).toBe((1000 - lines().length) * ROW_ESTIMATE);
    // A scroll to the end of the list loads the next page by its cursor, with no click.
    const box = await until(() => document.querySelector<HTMLElement>('[data-testid="virtual-list"]'));
    await act(async () => {
      box.scrollTop = (1000 - LOAD_MARGIN) * ROW_ESTIMATE;
      box.dispatchEvent(new Event("scroll"));
    });
    await until(() => text("log-count") === "2,000 of 50,000 records");
    expect(lines().length).toBeLessThanOrEqual(MOST_LINES);
    expect(lines().at(-1)?.getAttribute("aria-setsize")).toBe("2000");
  });

  it("loads no page at the end of the list in the order oldest first, because the older records go to the top", async () => {
    const calls: SinkParams[] = [];
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => root?.render(createElement(App, { query: queryOf(calls), now: () => NOW, tab: "logs", range: "1h" })));
    await until(() => text("log-count") === "1,000 of 50,000 records");
    const oldest = await until(() => [...document.querySelectorAll<HTMLElement>("button, label")].find((element) => element.textContent?.trim() === "Oldest first"));
    await act(async () => oldest.click());
    const box = await until(() => document.querySelector<HTMLElement>('[data-testid="virtual-list"]'));
    await act(async () => {
      box.scrollTop = 1000 * ROW_ESTIMATE;
      box.dispatchEvent(new Event("scroll"));
    });
    await act(() => new Promise((ok) => setTimeout(ok, 100)));
    expect(text("log-count")).toBe("1,000 of 50,000 records");
    expect(calls.length).toBe(1);
  });
});
