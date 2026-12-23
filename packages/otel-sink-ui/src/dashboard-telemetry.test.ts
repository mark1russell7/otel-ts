// @vitest-environment happy-dom
/**
 * The UI test of the telemetry of the dashboards: the span of each draw of a panel with its query under it, the load
 * of the options of a variable, the call of the store, and one error record with its trace for each failure. The
 * capture of the SDK stands in for the SDK of the page.
 */
import { captureTelemetry, type OwnSdkTelemetryCapture } from "@mark1russell7/rigor-testkit/otel";
import { context, SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DashboardStore, StoreCall, StoreFailure } from "./dashboard-store.ts";
import { traceIdsOf, type DashboardQuery, type PanelFailure, type QueryCall, type VariableFailure } from "./dashboard.ts";
import { DashboardManagerPage, DashboardPage, type DashboardSource } from "./dashboards.tsx";
import { sampleQuery } from "./sample.ts";
import { stubLayout } from "../test/dom-stubs.ts";

vi.mock("./panels.tsx", async (load) => {
  const real = await load<typeof import("./panels.tsx")>();
  return {
    ...real,
    PanelDraw: (props: Parameters<typeof real.PanelDraw>[0]) => {
      if (props.panel.id.startsWith("broken")) throw new Error("the draw broke");
      return real.PanelDraw(props);
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
const PAGE_TRACE = "0af7651916cd43dd8448eb211c80319c";
const PAGE_SPAN = "b7ad6b7169203331";
const PAGE = `00-${PAGE_TRACE}-${PAGE_SPAN}-01`;
const UP = { lang: "promql", text: "max(nodejs_eventloop_utilization)" };
const at = (x: number) => ({ x, y: 0, w: 6, h: 4 });

let capture: OwnSdkTelemetryCapture;
let unregister: () => void;
let manager: AsyncLocalStorageContextManager;

beforeAll(() => stubLayout(1280));
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  manager = new AsyncLocalStorageContextManager().enable();
  context.setGlobalContextManager(manager);
  capture = captureTelemetry();
  unregister = capture.register();
});
afterEach(async () => {
  unregister();
  await capture.shutdown();
  manager.disable();
  context.disable();
});

const until = async <T>(find: () => T | null | undefined | false, what: string): Promise<T> => {
  for (let i = 0; i < 300; i++) {
    const found = find();
    if (found !== null && found !== undefined && found !== false) return found;
    await act(() => new Promise((ok) => setTimeout(ok, 10)));
  }
  throw new Error(`${what} did not come. The page is: ${document.body.textContent?.slice(0, 400)}`);
};

/** This function renders `page` with no strict mode, so each effect runs one time. It gives the function that removes it. */
const render = (page: ReactElement): (() => void) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root: Root = createRoot(container);
  act(() => root.render(page));
  return () => {
    act(() => root.unmount());
    container.remove();
  };
};

/** The query function of a page: it keeps each call, and it fails for the query text `down` */
const recorded = (): { readonly query: DashboardQuery; readonly calls: QueryCall[] } => {
  const calls: QueryCall[] = [];
  return {
    calls,
    query: async (route, params, call) => {
      calls.push(call);
      if (params["query"] === "down") throw new TypeError("no network");
      return sampleQuery(NOW)(route, params);
    },
  };
};

describe("the telemetry of a dashboard", () => {
  it("gives each draw of a panel a span, with its query under it in the trace that the sink gets", async () => {
    const { query, calls } = recorded();
    const dashboard = { title: "T", panels: [{ id: "good", type: "stat", title: "Good", gridPos: at(0), query: UP }] };
    const remove = render(createElement(DashboardPage, { query, dashboard, traceparent: () => PAGE, now: () => NOW }));
    try {
      await until(() => document.querySelector('[data-panel="good"] [data-stat]'), "the draw");
    } finally {
      remove();
    }
    const spans = await capture.spans();
    const draw = spans.filter((s) => s.name === "draw dashboard panel");
    expect(draw).toHaveLength(1);
    expect(draw[0]?.attributes).toEqual({ "otel_sink_ui.panel": "dashboard panel", "otel_sink_ui.dashboard.panel": "good", "otel_sink_ui.dashboard.panel_type": "stat" });
    // The page gives the parent, so the draw is in the trace of the page.
    expect(draw[0]?.spanContext().traceId).toBe(PAGE_TRACE);
    expect(draw[0]?.parentSpanContext?.spanId).toBe(PAGE_SPAN);
    const read = spans.filter((s) => s.name === "sink promql");
    expect(read).toHaveLength(1);
    expect(read[0]?.kind).toBe(SpanKind.CLIENT);
    expect(read[0]?.attributes).toMatchObject({ "db.system.name": "otel-sink", "db.operation.name": "promql", "db.query.text": UP.text });
    expect(read[0]?.parentSpanContext?.spanId).toBe(draw[0]?.spanContext().spanId);
    expect(calls.map((call) => traceIdsOf(call.traceparent))).toEqual([{ traceId: PAGE_TRACE, spanId: read[0]?.spanContext().spanId }]);
    expect((await capture.metricPoints()).map((p) => [p.name, p.attributes])).toEqual([["db.client.operation.duration", { "db.system.name": "otel-sink", "db.operation.name": "promql" }]]);
    expect(await capture.logRecords()).toEqual([]);
  });

  it("gives a failed read one error record, in the trace that the panel shows", async () => {
    const { query } = recorded();
    const failures: (PanelFailure | VariableFailure)[] = [];
    const dashboard = { title: "T", panels: [{ id: "bad", type: "stat", title: "Bad", gridPos: at(0), query: { lang: "promql", text: "down" } }] };
    const remove = render(createElement(DashboardPage, { query, dashboard, onFailure: (failure) => failures.push(failure), now: () => NOW }));
    try {
      await until(() => document.querySelector('[data-testid="panel-failure"]'), "the failure");
    } finally {
      remove();
    }
    const spans = await capture.spans();
    const read = spans.find((s) => s.name === "sink promql");
    expect(read?.status.code).toBe(SpanStatusCode.ERROR);
    expect(spans.find((s) => s.name === "draw dashboard panel")?.attributes["error.type"]).toBe("TypeError");
    const records = await capture.logRecords();
    expect(records).toHaveLength(1);
    expect(records[0]?.spanContext?.spanId).toBe(read?.spanContext().spanId);
    expect(failures).toEqual([expect.objectContaining({ kind: "panel-failure", traceId: read?.spanContext().traceId, spanId: read?.spanContext().spanId })]);
  });

  it("gives the read of a dashboard list panel a span of the store under its draw, and its failure one error record", async () => {
    const { query } = recorded();
    const calls: QueryCall[] = [];
    const failures: (PanelFailure | VariableFailure)[] = [];
    const dashboard = { title: "T", panels: [{ id: "list", type: "dashlist", title: "List", gridPos: at(0) }] };
    const dashboards: DashboardSource = {
      list: async (call) => {
        calls.push(call);
        return [];
      },
      folders: async (call) => {
        calls.push(call);
        throw new RangeError("the store is down");
      },
    };
    const remove = render(createElement(DashboardPage, { query, dashboard, dashboards, traceparent: () => PAGE, onFailure: (failure) => failures.push(failure), now: () => NOW }));
    try {
      await until(() => document.querySelector('[data-testid="panel-failure"]'), "the failure");
    } finally {
      remove();
    }
    const spans = await capture.spans();
    const [draw] = spans.filter((s) => s.name === "draw dashboard panel");
    const reads = spans.filter((s) => s.name === "dashboard-store dashboards");
    expect(reads).toHaveLength(1);
    const read = reads[0]?.spanContext();
    expect(draw?.spanContext().traceId).toBe(PAGE_TRACE);
    expect(reads[0]?.parentSpanContext?.spanId).toBe(draw?.spanContext().spanId);
    expect(reads[0]?.attributes).toMatchObject({ "db.system.name": "dashboard-store", "error.type": "RangeError" });
    // The two calls of the read have the trace of its span.
    expect(calls.map((call) => traceIdsOf(call.traceparent))).toEqual([read, read].map((ids) => ({ traceId: PAGE_TRACE, spanId: ids?.spanId })));
    expect(failures).toEqual([expect.objectContaining({ kind: "panel-failure", type: "dashlist", traceId: PAGE_TRACE, spanId: read?.spanId })]);
    expect((await capture.logRecords()).map((record) => record.spanContext?.spanId)).toEqual([read?.spanId]);
  });

  it("gives a draw that throws an error record on its draw, also for a panel with no query", async () => {
    // React writes each caught error to the console. The test expects the error, so it keeps the console quiet.
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { query } = recorded();
    const dashboard = {
      title: "T",
      panels: [
        { id: "broken", type: "stat", title: "Broken", gridPos: at(0), query: UP },
        { id: "broken-text", type: "text", title: "Text", gridPos: at(6), options: { content: "x" } },
      ],
    };
    const remove = render(createElement(DashboardPage, { query, dashboard, now: () => NOW }));
    try {
      await until(() => document.querySelectorAll('[data-stage="draw"]').length === 2, "the two failures");
    } finally {
      remove();
      quiet.mockRestore();
    }
    const records = await capture.logRecords();
    const by = (id: string) => records.filter((record) => record.attributes["otel_sink_ui.dashboard.panel"] === id);
    expect(records).toHaveLength(2);
    const spans = await capture.spans();
    for (const id of ["broken", "broken-text"]) {
      const [record] = by(id);
      const draw = spans.find((s) => s.spanContext().spanId === record?.spanContext?.spanId);
      expect(draw?.name).toBe("draw dashboard panel");
      expect(draw?.attributes).toMatchObject({ "otel_sink_ui.dashboard.panel": id, "error.type": "Error" });
      expect(draw?.status).toEqual({ code: SpanStatusCode.ERROR, message: "the draw broke" });
    }
  });

  it("gives the load of the options of a variable its span, and its failure one error record", async () => {
    const { query, calls } = recorded();
    const failures: (PanelFailure | VariableFailure)[] = [];
    const dashboard = { title: "T", templating: { list: [{ name: "service", type: "query", query: { lang: "promql", text: "down", label: "service" } }] }, panels: [] };
    const remove = render(createElement(DashboardPage, { query, dashboard, onFailure: (failure) => failures.push(failure), now: () => NOW }));
    try {
      await until(() => document.querySelector('[data-testid="variable-failure"]'), "the failure of the load");
    } finally {
      remove();
    }
    const spans = (await capture.spans()).filter((s) => s.attributes["otel_sink_ui.dashboard.variable"] === "service");
    expect(spans).toHaveLength(1);
    expect(spans[0]?.attributes["error.type"]).toBe("TypeError");
    expect(calls.map((call) => traceIdsOf(call.traceparent)?.spanId)).toEqual([spans[0]?.spanContext().spanId]);
    expect(failures).toEqual([expect.objectContaining({ kind: "variable-failure", traceId: spans[0]?.spanContext().traceId })]);
    expect(await capture.logRecords()).toHaveLength(1);
  });
});

describe("the telemetry of the manager of the dashboards", () => {
  it("gives each call of the store its span and its duration, and a failed call one error record in the trace that the page shows", async () => {
    const calls: StoreCall[] = [];
    const failures: StoreFailure[] = [];
    const store: DashboardStore = {
      list: async (call) => {
        calls.push(call);
        return [];
      },
      folders: async (call) => {
        calls.push(call);
        throw new RangeError("the store is down");
      },
      load: async () => {
        throw new Error("not used");
      },
      save: async () => {
        throw new Error("not used");
      },
    };
    const onFailure = (failure: StoreFailure | PanelFailure | VariableFailure): void => {
      if (failure.kind === "store-failure") failures.push(failure);
    };
    const remove = render(createElement(DashboardManagerPage, { store, query: recorded().query, onFailure, now: () => NOW }));
    try {
      await until(() => document.querySelector('[data-testid="store-failure"]'), "the failure of the store");
    } finally {
      remove();
    }
    const spans = (await capture.spans()).filter((s) => s.attributes["db.system.name"] === "dashboard-store");
    expect(spans.map((s) => s.name).toSorted()).toEqual(["dashboard-store folders", "dashboard-store list"]);
    const failed = spans.find((s) => s.name === "dashboard-store folders");
    expect(failed?.attributes["error.type"]).toBe("RangeError");
    expect(calls.map((call) => traceIdsOf(call.traceparent)?.spanId).toSorted()).toEqual(spans.map((s) => s.spanContext().spanId).toSorted());
    expect(failures).toEqual([expect.objectContaining({ operation: "folders", traceId: failed?.spanContext().traceId, spanId: failed?.spanContext().spanId })]);
    const records = await capture.logRecords();
    expect(records.map((r) => r.spanContext?.spanId)).toEqual([failed?.spanContext().spanId]);
    expect((await capture.metricPoints()).filter((p) => p.attributes["db.system.name"] === "dashboard-store")).toHaveLength(2);
  });
});
