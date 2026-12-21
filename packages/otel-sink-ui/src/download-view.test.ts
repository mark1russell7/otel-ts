// @vitest-environment happy-dom
/**
 * The UI test of the downloads: each view with rows saves them as CSV and as JSON, and a download sends no query.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App, type AppProps } from "./app.tsx";
import type { SinkQuery, SinkRoute } from "./model.ts";
import { sampleQuery } from "./sample.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// happy-dom has no canvas. Grafana measures text on a canvas, so the test gives it a context that measures each character as 7 px.
HTMLCanvasElement.prototype.getContext = function getContext() {
  return new Proxy({ measureText: (value: string) => ({ width: value.length * 7 }) }, { get: (target, key) => (key in target ? target[key as "measureText"] : () => undefined) });
} as unknown as HTMLCanvasElement["getContext"];

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);

interface Saved {
  readonly name: string;
  readonly blob: Blob;
}

let root: Root | undefined;
let saved: Saved[] = [];
let routes: SinkRoute[] = [];

beforeEach(() => {
  const blobs = new Map<string, Blob>();
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    const url = `blob:${blobs.size}`;
    blobs.set(url, blob as Blob);
    return url;
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function click(this: HTMLAnchorElement) {
    saved.push({ name: this.download, blob: blobs.get(this.getAttribute("href") ?? "")! });
  });
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  saved = [];
  routes = [];
  vi.restoreAllMocks();
});

const mount = (props: Omit<AppProps, "query" | "now">): void => {
  const sample = sampleQuery(NOW);
  const query: SinkQuery = (route, params) => {
    routes.push(route);
    return sample(route, params);
  };
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(createElement(App, { ...props, query, now: () => NOW })));
};

const until = async <T>(find: () => T | null | undefined): Promise<T> => {
  for (let i = 0; i < 300; i++) {
    const found = find();
    if (found !== null && found !== undefined) return found;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error("the element did not come");
};

const button = (testId: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

/** This function downloads both files of the view. It gives the lines of the CSV file and the value of the JSON file. */
const download = async (file: string): Promise<{ readonly lines: string[]; readonly json: unknown }> => {
  const csv = await until(() => button("download-csv"));
  // The queries of the view end first, so a count of the queries after this wait sees only a query of a download.
  await act(() => new Promise((ok) => setTimeout(ok, 50)));
  const before = routes.length;
  await act(async () => csv.click());
  await act(async () => button("download-json")?.click());
  expect(routes.length).toBe(before);
  expect(saved.map((s) => s.name)).toEqual([expect.stringMatching(new RegExp(`^${file}-.*\\.csv$`)), expect.stringMatching(new RegExp(`^${file}-.*\\.json$`))]);
  const [text, json] = await Promise.all(saved.map((s) => s.blob.text()));
  return { lines: text!.replace(/^﻿/, "").trimEnd().split("\r\n"), json: JSON.parse(json!) };
};

const count = (selector: string): number => document.querySelectorAll(selector).length;

/** This function gives the count of all the rows of a list, from the `aria-setsize` of its first rendered row, or 0. */
const setSize = (selector: string): number => Number(document.querySelector(selector)?.getAttribute("aria-setsize") ?? 0);

describe("the downloads of the views", () => {
  it("saves the log records of the logs view", async () => {
    mount({ tab: "logs" });
    const { lines, json } = await download("logs");
    expect(lines[0]).toBe("time,service,severity,severityNumber,body,traceId,spanId,scope,attributes,resource");
    // The list renders only the rows near its scroll place: each row tells the count of all the rows.
    const records = setSize('[aria-label="Log records"] > li');
    expect(records).toBeGreaterThan(0);
    expect(json).toHaveLength(records);
  });

  it("saves the series of a PromQL query", async () => {
    mount({ promql: "max by (service) (nodejs_eventloop_delay_max)" });
    const { lines, json } = await download("series");
    const series = count("[data-series]");
    expect(series).toBeGreaterThan(0);
    expect(json).toHaveLength(series);
    expect(lines[0]).toContain("time,");
    expect(lines.length).toBeGreaterThan(1);
  });

  it("saves the traces of the search", async () => {
    mount({ tab: "traces" });
    const { lines, json } = await download("traces");
    const traces = setSize("li[data-trace]");
    expect(traces).toBeGreaterThan(0);
    expect(json).toHaveLength(traces);
    expect(lines).toHaveLength(traces + 1);
  });

  it("saves the matched spans of a TraceQL query", async () => {
    mount({ traceql: "{ status = error } | select(statusMessage)" });
    const { lines, json } = await download("traceql");
    expect(json).toHaveLength(count("li[data-trace]"));
    expect(lines).toHaveLength(count("li[data-set-span]") + 1);
  });

  it("saves the spans of one trace", async () => {
    mount({ tab: "traces" });
    const line = await until(() => document.querySelector<HTMLElement>("li[data-trace] > button"));
    await act(async () => line.click());
    await until(() => document.querySelector("[data-span]"));
    const { lines, json } = await download("trace");
    expect(lines).toHaveLength(count("[data-span]") + 1);
    expect((json as { spans: unknown[] }).spans).toHaveLength(count("[data-span]"));
  });

  it("saves the functions of the flame graph", async () => {
    mount({ tab: "profiles" });
    const { lines, json } = await download("profile");
    expect(lines[0]).toBe("depth,function,file,self,total,unit");
    expect(lines.length).toBeGreaterThan(1);
    expect(json).toHaveProperty("root");
  });

  it("saves the measures of the shape checks", async () => {
    mount({ saved: "shape" });
    const { lines, json } = await download("shape");
    expect(lines).toHaveLength(count("tr[data-measure]") + 1);
    expect((json as { verdicts: unknown[] }).verdicts).toHaveLength(count("tr[data-measure]"));
  });
});
