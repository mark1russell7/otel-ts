// @vitest-environment happy-dom
/**
 * The UI test of the pages: the logs view and the trace search over a sink store show the count of all the matches,
 * and "Load older" adds the next page until the list has each record.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "./app.tsx";
import type { SinkParams, SinkQuery, SinkRoute } from "./model.ts";
import { sampleQuery } from "./sample.ts";
import { logPageWindowOf, logqlWindowOf, tracePageWindowOf } from "../../otel-sink/src/api.ts";
import { logql } from "../../otel-sink/src/logql.ts";
import { logRows, spanRows } from "../../otel-sink/src/otlp.ts";
import { logPage, tracePage } from "../../otel-sink/src/pages.ts";
import { openStore, type Store } from "../../otel-sink/src/store.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// happy-dom has no canvas. Grafana measures text on a canvas, so the test gives it a context that measures each character as 7 px.
HTMLCanvasElement.prototype.getContext = function getContext() {
  return new Proxy({ measureText: (value: string) => ({ width: value.length * 7 }) }, { get: (target, key) => (key in target ? target[key as "measureText"] : () => undefined) });
} as unknown as HTMLCanvasElement["getContext"];

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
const nanos = (ms: number): string => String(BigInt(ms) * 1_000_000n);
const hex = (n: number, width: number): string => n.toString(16).padStart(width, "0");

let root: Root | undefined;
const stores: Store[] = [];
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  for (const store of stores.splice(0)) store.close();
});

/** A store with 1,200 log records and 250 traces of one span each, in the last 20 minutes */
const storeOf = (): Store => {
  const store = openStore(":memory:");
  stores.push(store);
  const resource = { attributes: [{ key: "service.name", value: { stringValue: "api" } }] };
  store.insert({
    logs: logRows({
      resourceLogs: [{ resource, scopeLogs: [{ logRecords: Array.from({ length: 1200 }, (_, i) => ({ timeUnixNano: nanos(NOW - (i + 1) * 1000), severityNumber: 9, body: { stringValue: `record ${i}` } })) }] }],
    }),
    spans: spanRows({
      resourceSpans: [
        {
          resource,
          scopeSpans: [
            {
              spans: Array.from({ length: 250 }, (_, i) => ({
                traceId: hex(i + 1, 32),
                spanId: hex(i + 1, 16),
                name: "GET /",
                kind: 2,
                startTimeUnixNano: nanos(NOW - (i + 1) * 4000),
                endTimeUnixNano: nanos(NOW - (i + 1) * 4000 + 3),
                attributes: [],
                status: { code: 0 },
              })),
            },
          ],
        },
      ],
    }),
  });
  return store;
};

/** The query of the page: the page routes from the store, through the parse of the sink, and the other routes from the sample */
const queryOf = (store: Store): SinkQuery => {
  const sample = sampleQuery(NOW);
  return async (route: SinkRoute, params: SinkParams) => {
    const url = `/api/${route}?${new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)])).toString()}`;
    if (route === "logs/page") return JSON.parse(JSON.stringify(logPage(store.db, logPageWindowOf(url, NOW))));
    if (route === "traces/page") return JSON.parse(JSON.stringify(tracePage(store.db, tracePageWindowOf(url, NOW))));
    if (route === "logql") return JSON.parse(JSON.stringify(logql(store.db, logqlWindowOf(url, NOW), NOW)));
    return sample(route, params);
  };
};

const until = async <T>(find: () => T | null | undefined): Promise<T> => {
  for (let i = 0; i < 300; i++) {
    const found = find();
    if (found !== null && found !== undefined && found !== false) return found;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error(`the element did not come. The counts are "${text("log-count")}" and "${text("trace-count")}".`);
};

const text = (testId: string): string => document.querySelector(`[data-testid="${testId}"]`)?.textContent ?? "";
const traceLines = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('ol[aria-label="Traces"] > li')];
const older = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-testid="load-older"]');

const mount = (tab: "logs" | "traces", logqlText?: string): void => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(createElement(App, { query: queryOf(storeOf()), now: () => NOW, tab, range: "1h", ...(logqlText === undefined ? {} : { logql: logqlText }) })));
};

/** This function clicks "Load older" and waits until the count text changes to `next`. */
const loadOlder = async (count: string, next: string): Promise<void> => {
  const button = await until(older);
  await act(async () => button.click());
  await until(() => text(count) === next);
};

describe("the pages of the views", () => {
  it("shows 1,000 of 1,200 records, and loads the older records with the button", async () => {
    mount("logs");
    await until(() => text("log-count") === "1,000 of 1,200 records");
    await loadOlder("log-count", "1,200 records");
    expect(older()).toBeNull();
  });

  it("shows 500 of 1,200 records of a LogQL query, and loads the older records with the button", async () => {
    mount("logs", '{service="api"} |= "record"');
    await until(() => text("log-count") === "500 of 1,200 records");
    await loadOlder("log-count", "1,000 of 1,200 records");
    await loadOlder("log-count", "1,200 records");
    expect(older()).toBeNull();
  });

  it("shows 100 of 250 traces, and loads the older traces page by page", async () => {
    mount("traces");
    await until(() => text("trace-count") === "100 of 250 traces");
    await loadOlder("trace-count", "200 of 250 traces");
    await loadOlder("trace-count", "250 traces");
    expect(older()).toBeNull();
    // The list has a place for each trace of the store, but it renders only the lines near the scroll place.
    const rendered = traceLines();
    expect(rendered.at(0)?.getAttribute("aria-posinset")).toBe("1");
    expect(rendered.at(0)?.getAttribute("aria-setsize")).toBe("250");
    expect(rendered.length).toBeGreaterThan(0);
    expect(rendered.length).toBeLessThan(250);
  });

  it("loads the next page of traces when the list scrolls near its end, with no click", async () => {
    mount("traces");
    await until(() => text("trace-count") === "100 of 250 traces");
    const box = await until(() => document.querySelector<HTMLElement>('[data-testid="virtual-list"]'));
    await act(async () => {
      box.scrollTop = 1_000_000;
      box.dispatchEvent(new Event("scroll"));
    });
    await until(() => text("trace-count") !== "100 of 250 traces" && !text("trace-count").startsWith("Loading"));
    // The list keeps loading while it stays near its end, and it stops after the last page.
    await until(() => text("trace-count") === "250 traces");
    expect(older()).toBeNull();
    expect(traceLines().at(-1)?.getAttribute("aria-setsize")).toBe("250");
  });
});
